import { getPlatformService } from "../services/platform";

// ─── File-based Log System ────────────────────────────────────────────────

const CONSOLE_LEVELS = ["debug", "info", "log", "warn", "error"] as const;
const LOG_DIR = "logs";
const LOG_FLUSH_INTERVAL_MS = 3000; // Flush to file every 3 seconds
const LOG_MAX_DAYS = 7; // Keep 7 days of logs
/**
 * Tail-truncate the collected logs to this UTF-8 byte budget before
 * submission. Sits below the worker's MAX_BODY_BYTES with room for the
 * description (≤12_000 chars) + device info + JSON envelope, so a payload
 * with maxed-out description never trips the worker's 413.
 */
const MAX_LOG_BYTES = 60_000;

/** In-memory write buffer — flushed to file periodically */
let _pendingLines: string[] = [];
let _flushTimer: ReturnType<typeof setInterval> | null = null;
let _logCaptureCleanup: (() => void) | null = null;
let _logDirReady = false;
let _logDirPath = "";

function getTodayDateStr(): string {
  return new Date().toISOString().slice(0, 10); // "2026-05-08"
}

async function ensureLogDir(): Promise<string> {
  if (_logDirReady) return _logDirPath;
  const platform = getPlatformService();
  const dataDir = await platform.getAppDataDir();
  _logDirPath = await platform.joinPath(dataDir, LOG_DIR);
  try {
    await platform.mkdir(_logDirPath);
  } catch {
    // Already exists
  }
  _logDirReady = true;
  return _logDirPath;
}

async function getLogFilePath(dateStr?: string): Promise<string> {
  const platform = getPlatformService();
  const dir = await ensureLogDir();
  const filename = `app-${dateStr || getTodayDateStr()}.log`;
  return platform.joinPath(dir, filename);
}

/** Flush pending log lines to file */
async function flushLogs(): Promise<void> {
  if (_pendingLines.length === 0) return;
  const lines = _pendingLines.join("");
  _pendingLines = [];

  try {
    const filePath = await getLogFilePath();
    const platform = getPlatformService();
    // Read existing content and append
    let existing = "";
    try {
      if (await platform.exists(filePath)) {
        existing = await platform.readTextFile(filePath);
      }
    } catch {
      // File may not exist yet
    }
    await platform.writeTextFile(filePath, existing + lines);
  } catch {
    // Non-fatal: if file write fails, logs are lost
  }
}

/** Delete log files older than LOG_MAX_DAYS */
async function cleanOldLogs(): Promise<void> {
  try {
    const platform = getPlatformService();
    const dir = await ensureLogDir();
    const now = Date.now();

    // Try to delete old files by iterating possible old dates (7-30 days ago)
    for (let i = LOG_MAX_DAYS; i < 30; i++) {
      const d = new Date(now - i * 24 * 60 * 60 * 1000);
      const dateStr = d.toISOString().slice(0, 10);
      const oldFile = await platform.joinPath(dir, `app-${dateStr}.log`);
      try {
        if (await platform.exists(oldFile)) {
          await platform.deleteFile(oldFile);
        }
      } catch {
        // Ignore
      }
    }
  } catch {
    // Non-fatal
  }
}

function getEventTarget(): Pick<Window, "addEventListener" | "removeEventListener"> | null {
  if (typeof window === "undefined") return null;
  if (typeof window.addEventListener !== "function") return null;
  if (typeof window.removeEventListener !== "function") return null;
  return window;
}

export function formatLogArg(arg: unknown): string {
  if (arg instanceof Error) {
    return `${arg.name}: ${arg.message}${arg.stack ? `\n${arg.stack}` : ""}`;
  }
  if (typeof arg === "string") return arg;
  if (typeof arg === "number" || typeof arg === "boolean" || arg == null) return String(arg);

  try {
    return JSON.stringify(arg);
  } catch {
    return Object.prototype.toString.call(arg);
  }
}

function formatErrorEvent(event: ErrorEvent): string {
  if (event.error instanceof Error) {
    return formatLogArg(event.error);
  }
  return `${event.message || "Unhandled error"}${event.filename ? ` at ${event.filename}` : ""}${
    event.lineno ? `:${event.lineno}` : ""
  }`;
}

/** Format date as local time string: YYYY-MM-DD HH:mm:ss.SSS */
function formatLocalTime(date: Date): string {
  const pad = (n: number, len = 2) => String(n).padStart(len, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`;
}

/** Append a single log line to the write buffer */
export function appendLog(entry: string): void {
  const line = `[${formatLocalTime(new Date())}] ${entry}\n`;
  _pendingLines.push(line);
}

/** Capture a structured app event into the feedback log buffer. */
export function appendStructuredLog(
  event: string,
  data?: Record<string, unknown>,
  level: "info" | "warn" | "error" = "info",
): void {
  const payload = data ? ` ${formatLogArg(data)}` : "";
  appendLog(`[${level}] [event:${event}]${payload}`);
}

/**
 * Sanitize a single log line to redact sensitive information before
 * the log is submitted as feedback or exposed externally.
 *
 * Handles:
 * - Base64-encoded credentials (Basic auth pattern)
 * - "encodedPreview" fields
 * - URLs containing userinfo (user:pass@host)
 * - Explicit password/secret/token values in JSON-like structures
 */
function sanitizeLogLine(line: string): string {
  // Redact Base64-encoded Basic auth credentials (e.g. "YWRtaW46cGFzc3dvcmQ=")
  // Match base64 strings that look like "user:pass" encoded (contains colon when decoded)
  line = line.replace(
    /("encodedPreview"\s*:\s*)"[A-Za-z0-9+/=]+"/g,
    '$1"[REDACTED]"',
  );

  // Redact full URLs (https://host.example.com/path) — keep only the path portion
  line = line.replace(
    /https?:\/\/[^/\s"]+(\/?[^\s"]*)/g,
    (_, path) => `https://[REDACTED_HOST]${path || "/"}`,
  );

  // Redact "password":"value" or "secret":"value" patterns in JSON
  line = line.replace(
    /("(?:password|secret|token|apiKey|api_key|secretAccessKey|accessToken|refreshToken)")\s*:\s*"[^"]*"/gi,
    '$1:"[REDACTED]"',
  );

  // Redact standalone base64 strings that are clearly credentials (contain ":" when decoded, typically short)
  // Pattern: sequences of base64 chars that match user:pass encoding
  line = line.replace(
    /\b[A-Za-z0-9+/]{8,}={0,2}\b/g,
    (match) => {
      try {
        const decoded = Buffer.from(match, "base64").toString("utf8");
        // If it looks like credentials (contains ":" and both parts are printable)
        if (decoded.includes(":") && /^[\x20-\x7e]+$/.test(decoded)) {
          return "[REDACTED_CREDENTIAL]";
        }
      } catch {
        // Not valid base64, leave as-is
      }
      return match;
    },
  );

  return line;
}

/**
 * Tail-truncate a string to at most `maxBytes` UTF-8 bytes. Diagnostic logs
 * are most useful at the END — we drop the older lines when oversize. Skips
 * leading UTF-8 continuation bytes so the cut lands on a code-point boundary.
 */
export function truncateUtf8Tail(text: string, maxBytes: number): string {
  const bytes = new TextEncoder().encode(text);
  if (bytes.byteLength <= maxBytes) return text;
  let offset = bytes.byteLength - maxBytes;
  while (offset < bytes.byteLength && (bytes[offset] & 0xc0) === 0x80) offset++;
  const dropped = offset;
  return `[truncated: dropped ${dropped} bytes of older logs]\n${new TextDecoder().decode(bytes.slice(offset))}`;
}

/** Collect logs for feedback submission. Reads today's + yesterday's log files. */
export async function collectLogs(options?: { sinceMs?: number }): Promise<string> {
  // First flush any pending lines
  await flushLogs();

  const platform = getPlatformService();
  const sinceMs = options?.sinceMs ?? 60 * 60 * 1000; // Default last 1 hour
  const sinceTime = formatLocalTime(new Date(Date.now() - sinceMs));
  const parts: string[] = [];

  // Read today's log
  try {
    const todayPath = await getLogFilePath(getTodayDateStr());
    if (await platform.exists(todayPath)) {
      parts.push(await platform.readTextFile(todayPath));
    }
  } catch {
    // Ignore
  }

  // If sinceMs spans more than today, also read yesterday
  const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  if (yesterday !== getTodayDateStr()) {
    try {
      const yesterdayPath = await getLogFilePath(yesterday);
      if (await platform.exists(yesterdayPath)) {
        const content = await platform.readTextFile(yesterdayPath);
        parts.unshift(content);
      }
    } catch {
      // Ignore
    }
  }

  const allLogs = parts.join("");

  // Filter lines by timestamp (only return lines since the cutoff)
  const lines = allLogs.split("\n").filter((line) => {
    const match = line.match(/^\[(\d{4}-\d{2}-\d{2} [\d:.]+)\]/);
    if (!match) return false;
    return match[1] >= sinceTime;
  });

  // Sanitize sensitive data before exposing logs externally, then tail-truncate
  // to stay under the worker's MAX_BODY_BYTES (most recent lines are most relevant).
  const sanitized = lines.map(sanitizeLogLine).join("\n");
  return truncateUtf8Tail(sanitized, MAX_LOG_BYTES);
}

/** Clear all log files */
export async function clearLogs(): Promise<void> {
  _pendingLines = [];
  try {
    const platform = getPlatformService();
    await ensureLogDir();
    // Delete current day's log
    const todayPath = await getLogFilePath(getTodayDateStr());
    if (await platform.exists(todayPath)) {
      await platform.deleteFile(todayPath);
    }
  } catch {
    // Ignore
  }
}

/** Install console/error capture into the file-based log system. Safe to call more than once. */
export function installFeedbackLogCapture(): () => void {
  if (_logCaptureCleanup) return _logCaptureCleanup;

  const originalConsole = new Map<(typeof CONSOLE_LEVELS)[number], (...args: unknown[]) => void>();

  for (const level of CONSOLE_LEVELS) {
    const original = console[level]?.bind(console);
    if (!original) continue;

    originalConsole.set(level, original);
    console[level] = ((...args: unknown[]) => {
      original(...args);
      appendLog(`[${level}] ${args.map(formatLogArg).join(" ")}`);
    }) as (typeof console)[typeof level];
  }

  const onError = (event: ErrorEvent) => {
    appendLog(`[error] ${formatErrorEvent(event)}`);
  };
  const onUnhandledRejection = (event: PromiseRejectionEvent) => {
    appendLog(`[unhandledrejection] ${formatLogArg(event.reason)}`);
  };

  const eventTarget = getEventTarget();
  if (eventTarget) {
    eventTarget.addEventListener("error", onError);
    eventTarget.addEventListener("unhandledrejection", onUnhandledRejection);
  }

  // Start periodic flush timer
  _flushTimer = setInterval(() => {
    flushLogs().catch(() => {});
  }, LOG_FLUSH_INTERVAL_MS);

  // Clean old logs on startup (fire-and-forget)
  cleanOldLogs().catch(() => {});

  _logCaptureCleanup = () => {
    for (const [level, original] of originalConsole.entries()) {
      console[level] = original as (typeof console)[typeof level];
    }
    if (eventTarget) {
      eventTarget.removeEventListener("error", onError);
      eventTarget.removeEventListener("unhandledrejection", onUnhandledRejection);
    }
    if (_flushTimer) {
      clearInterval(_flushTimer);
      _flushTimer = null;
    }
    // Final flush
    flushLogs().catch(() => {});
    _logCaptureCleanup = null;
  };

  return _logCaptureCleanup;
}
