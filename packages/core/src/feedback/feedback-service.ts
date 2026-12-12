/**
 * Feedback service — handles submission, local storage, and status tracking.
 *
 * API calls go through a Cloudflare Worker that creates GitHub Issues
 * via a GitHub App installation token. The Worker URL is configurable.
 */

import { getDB } from "../db/db-core";
import { appendStructuredLog, formatLogArg } from "./feedback-log-capture";
import type {
  DeviceInfo,
  FeedbackDetail,
  FeedbackRecord,
  FeedbackStatusItem,
  FeedbackSubmission,
  FeedbackSubmitResult,
} from "./feedback-types";

export {
  appendLog,
  appendStructuredLog,
  clearLogs,
  collectLogs,
  installFeedbackLogCapture,
  truncateUtf8Tail,
} from "./feedback-log-capture";

// Worker API base URL — will be configured when Worker is deployed
let _workerBaseUrl = "";

export function setFeedbackWorkerUrl(url: string): void {
  _workerBaseUrl = url.replace(/\/+$/, "");
}

/** Max submissions per device per day */
const MAX_DAILY_SUBMISSIONS = 3;

// ─── Rate Limiting (local) ─────────────────────────────────────────────────

function getTodayKey(): string {
  return new Date().toISOString().slice(0, 10); // "2026-05-07"
}

let _dailyCount = 0;
let _dailyKey = "";

function loadDailyCount(): number {
  const today = getTodayKey();
  if (_dailyKey !== today) {
    _dailyKey = today;
    _dailyCount = 0;
  }
  return _dailyCount;
}

export function getRemainingSubmissions(): number {
  return Math.max(0, MAX_DAILY_SUBMISSIONS - loadDailyCount());
}

function incrementDailyCount(): void {
  loadDailyCount();
  _dailyCount++;
}

// ─── Submit Feedback ───────────────────────────────────────────────────────

export async function submitFeedback(
  submission: FeedbackSubmission,
): Promise<FeedbackSubmitResult> {
  if (getRemainingSubmissions() <= 0) {
    throw new Error("今日反馈次数已用完，请明天再试");
  }

  let result: FeedbackSubmitResult;

  if (_workerBaseUrl) {
    appendStructuredLog("feedback.submit.start", {
      type: submission.type,
      includeLogs: submission.includeLogs,
      platform: submission.deviceInfo.platform,
    });

    // Real API call
    const body: Record<string, unknown> = {
      type: submission.type,
      title: submission.title,
      description: submission.description,
      deviceInfo: submission.deviceInfo,
    };
    if (submission.includeLogs && submission.logs) {
      body.logs = submission.logs;
    }

    try {
      const response = await fetch(`${_workerBaseUrl}/api/feedback`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });

      if (!response.ok) {
        const text = await response.text().catch(() => "");
        throw new Error(`提交失败: ${response.status} ${text}`);
      }

      result = (await response.json()) as FeedbackSubmitResult;
    } catch (error) {
      appendStructuredLog("feedback.submit.failed", { error: formatLogArg(error) }, "error");
      throw error;
    }

    appendStructuredLog("feedback.submit.success", { issueNumber: result.issueNumber });
  } else {
    // Mock mode — for development before Worker is deployed
    const mockNumber = Math.floor(Math.random() * 9000) + 1000;
    result = {
      issueNumber: mockNumber,
      issueUrl: `https://github.com/codedogQBY/ReadAny/issues/${mockNumber}`,
    };
  }

  // Save to local DB
  const id = `fb_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const record: FeedbackRecord = {
    id,
    issueNumber: result.issueNumber,
    issueUrl: result.issueUrl,
    title: submission.title,
    type: submission.type,
    status: "open",
    createdAt: Date.now(),
  };

  try {
    await saveFeedbackRecord(record);
  } catch (error) {
    appendStructuredLog("feedback.local_save.failed", { error: formatLogArg(error) }, "error");
    throw error;
  }
  incrementDailyCount();

  return result;
}

// ─── Local Storage ─────────────────────────────────────────────────────────

async function saveFeedbackRecord(record: FeedbackRecord): Promise<void> {
  const db = await getDB();
  await db.execute(
    `INSERT OR REPLACE INTO feedback (id, issue_number, issue_url, title, type, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      record.id,
      record.issueNumber,
      record.issueUrl,
      record.title,
      record.type,
      record.status,
      record.createdAt,
      record.updatedAt ?? null,
    ],
  );
}

export async function getFeedbackHistory(): Promise<FeedbackRecord[]> {
  const db = await getDB();
  const rows = await db.select<{
    id: string;
    issue_number: number;
    issue_url: string;
    title: string;
    type: string;
    status: string;
    created_at: number;
    updated_at: number | null;
    has_new_reply?: number | null;
    comment_count?: number | null;
  }>(
    `SELECT id, issue_number, issue_url, title, type, status, created_at, updated_at, has_new_reply, comment_count
     FROM feedback ORDER BY created_at DESC`,
  );
  return rows.map((row) => ({
    id: row.id,
    issueNumber: row.issue_number,
    issueUrl: row.issue_url,
    title: row.title,
    type: row.type as FeedbackRecord["type"],
    status: row.status as FeedbackRecord["status"],
    createdAt: row.created_at,
    updatedAt: row.updated_at ?? undefined,
    hasNewReply: Boolean(row.has_new_reply),
  }));
}

export async function markFeedbackReplySeen(issueNumber: number): Promise<void> {
  const db = await getDB();
  await db.execute("UPDATE feedback SET has_new_reply = 0, updated_at = ? WHERE issue_number = ?", [
    Date.now(),
    issueNumber,
  ]);
}

/**
 * Count feedback records with an unseen reply (has_new_reply = 1).
 * Used to drive the red-dot badge on Profile / Settings menus.
 */
export async function getUnreadFeedbackCount(): Promise<number> {
  const db = await getDB();
  const rows = await db.select<{ count: number }>(
    "SELECT COUNT(*) as count FROM feedback WHERE has_new_reply = 1",
  );
  return rows[0]?.count ?? 0;
}

/**
 * Refresh feedback status from the worker for all locally-known issues, then
 * return the resulting unread count. Safe to call on screen mount / app
 * foreground — silently no-ops if there's no feedback yet or no worker URL.
 */
export async function refreshAndCountUnreadFeedback(): Promise<number> {
  try {
    const db = await getDB();
    const rows = await db.select<{ issue_number: number }>(
      "SELECT issue_number FROM feedback ORDER BY created_at DESC LIMIT 50",
    );
    const issueNumbers = rows.map((r) => r.issue_number).filter((n) => Number.isFinite(n));
    if (issueNumbers.length > 0) {
      await refreshFeedbackStatus(issueNumbers);
    }
  } catch (error) {
    appendStructuredLog(
      "feedback.unread_refresh.failed",
      { error: formatLogArg(error) },
      "warn",
    );
  }
  return getUnreadFeedbackCount();
}

// ─── Status Refresh ────────────────────────────────────────────────────────

export async function refreshFeedbackStatus(issueNumbers: number[]): Promise<FeedbackStatusItem[]> {
  if (!_workerBaseUrl || issueNumbers.length === 0) return [];

  const params = issueNumbers.join(",");
  let response: Response;
  try {
    response = await fetch(`${_workerBaseUrl}/api/feedback/status?issues=${params}`);
  } catch (error) {
    appendStructuredLog("feedback.status_refresh.failed", { error: formatLogArg(error) }, "warn");
    return [];
  }

  if (!response.ok) {
    appendStructuredLog("feedback.status_refresh.failed", { status: response.status }, "warn");
    return [];
  }

  const items = (await response.json()) as FeedbackStatusItem[];
  appendStructuredLog("feedback.status_refresh.success", { count: items.length });

  // Update local DB
  const db = await getDB();
  const returnedNumbers = new Set(items.map((i) => i.number));

  for (const item of items) {
    const existingRows = await db.select<{
      comment_count?: number | null;
      has_new_reply?: number | null;
    }>("SELECT comment_count, has_new_reply FROM feedback WHERE issue_number = ?", [item.number]);
    const existing = existingRows[0];
    const previousCommentCount = existing?.comment_count ?? 0;
    const commentCount = item.commentCount ?? (item.hasNewComment ? 1 : 0);
    const hasNewReply = Boolean(existing?.has_new_reply) || commentCount > previousCommentCount;

    await db.execute(
      "UPDATE feedback SET status = ?, has_new_reply = ?, comment_count = ?, updated_at = ? WHERE issue_number = ?",
      [item.state, hasNewReply ? 1 : 0, commentCount, Date.now(), item.number],
    );
  }

  // Remove issues not returned by the API (likely deleted on GitHub)
  // Only delete records older than 5 minutes to avoid race condition with newly submitted feedback
  const safeDeleteThreshold = Date.now() - 5 * 60 * 1000;
  for (const num of issueNumbers) {
    if (!returnedNumbers.has(num)) {
      await db.execute("DELETE FROM feedback WHERE issue_number = ? AND created_at < ?", [
        num,
        safeDeleteThreshold,
      ]);
    }
  }

  return items;
}

// ─── Device Info Collection ────────────────────────────────────────────────

export function collectDeviceInfo(overrides?: Partial<DeviceInfo>): DeviceInfo {
  // Base info — platform-specific code will override these
  return {
    platform: "macos",
    osVersion: "unknown",
    appVersion: "unknown",
    locale: "unknown",
    ...overrides,
  };
}

// ─── Feedback Detail ──────────────────────────────────────────────────────

export async function getFeedbackDetail(issueNumber: number): Promise<FeedbackDetail | null> {
  if (!_workerBaseUrl || !issueNumber) return null;

  try {
    const response = await fetch(`${_workerBaseUrl}/api/feedback/detail?issue=${issueNumber}`);
    if (!response.ok) return null;
    return (await response.json()) as FeedbackDetail;
  } catch {
    return null;
  }
}
