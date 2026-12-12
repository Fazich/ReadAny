import { z } from "zod";
import type { ToolDefinition, ToolParameter } from "../tools/tool-types";

export const DEFAULT_TOOL_TIMEOUT_MS = 45_000;
const TOOL_TIMEOUT_MS_BY_NAME: Record<string, number> = {
  getSelection: 5_000,
  getCurrentChapter: 5_000,
  getReadingProgress: 5_000,
  getSurroundingContext: 8_000,
  getRecentHighlights: 8_000,
  getAnnotations: 8_000,
  addCitation: 20_000,
  ragSearch: 30_000,
  ragToc: 20_000,
  ragContext: 30_000,
  summarize: 35_000,
  extractEntities: 35_000,
  analyzeArguments: 35_000,
  findQuotes: 35_000,
  compareSections: 35_000,
  fallbackSearch: 60_000,
  fallbackToc: 45_000,
  fallbackChapterContext: 60_000,
  classifyBooks: 60_000,
  tagBooks: 30_000,
  manageBookTags: 30_000,
  updateBookMetadata: 30_000,
  manageBookGroups: 30_000,
  mindmap: 10_000,
};

const OUTPUT_LIMIT_FINISH_REASONS = new Set([
  "length",
  "max_tokens",
  "max_completion_tokens",
  "token_limit",
]);

/**
 * Providers expose the stop reason in slightly different places. Only treat
 * explicit output-limit reasons as truncation: guessing from punctuation would
 * turn legitimate short answers into false failures.
 */
export function isOutputLimitTermination(output: unknown): boolean {
  if (!output || typeof output !== "object") return false;
  const record = output as Record<string, unknown>;
  const metadata = [record.response_metadata, record.additional_kwargs];

  return metadata.some((value) => {
    if (!value || typeof value !== "object") return false;
    const reason =
      (value as Record<string, unknown>).finish_reason ??
      (value as Record<string, unknown>).finishReason;
    return typeof reason === "string" && OUTPUT_LIMIT_FINISH_REASONS.has(reason.toLowerCase());
  });
}

// --- Build Zod schema from ToolDefinition.parameters ---

export function buildZodSchema(
  parameters: Record<string, ToolParameter>,
): z.ZodObject<Record<string, z.ZodTypeAny>> {
  const shape: Record<string, z.ZodTypeAny> = {};

  for (const [key, param] of Object.entries(parameters)) {
    let fieldSchema: z.ZodTypeAny;

    switch (param.type) {
      case "number":
        fieldSchema = z.union([z.number(), z.string()]).describe(param.description);
        break;
      case "boolean":
        fieldSchema = z.union([z.boolean(), z.string()]).describe(param.description);
        break;
      default:
        fieldSchema = /json/i.test(param.description)
          ? z
              .union([z.string(), z.record(z.string(), z.unknown()), z.array(z.unknown())])
              .describe(param.description)
          : z.string().describe(param.description);
        break;
    }

    if (!param.required) {
      fieldSchema = fieldSchema.optional();
    }

    shape[key] = fieldSchema;
  }

  return z.object(shape);
}

export function normalizeToolInput(
  parameters: Record<string, ToolParameter>,
  input: Record<string, unknown>,
): Record<string, unknown> {
  const normalized = { ...input };
  for (const [key, param] of Object.entries(parameters)) {
    const value = normalized[key];
    if (param.type === "number" && typeof value === "string" && value.trim()) {
      const numberValue = Number(value);
      if (Number.isFinite(numberValue)) normalized[key] = numberValue;
    } else if (param.type === "boolean" && typeof value === "string") {
      const booleanValue = value.trim().toLowerCase();
      if (booleanValue === "true") normalized[key] = true;
      else if (booleanValue === "false") normalized[key] = false;
    } else if (
      param.type === "string" &&
      /json/i.test(param.description) &&
      (Array.isArray(value) || (value !== null && typeof value === "object"))
    ) {
      normalized[key] = JSON.stringify(value);
    }
  }
  return normalized;
}

export function countToolParameters(tools: ToolDefinition[]): number {
  return tools.reduce((sum, tool) => sum + Object.keys(tool.parameters ?? {}).length, 0);
}

// --- Tool Executor (error-safe wrapper) ---

function withToolTimeout<T>(promise: Promise<T>, timeoutMs: number, toolName: string): Promise<T> {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => {
      reject(new Error(`Tool "${toolName}" timed out after ${Math.round(timeoutMs / 1000)}s`));
    }, timeoutMs);
  });

  return Promise.race([promise, timeout]).finally(() => {
    if (timeoutId) clearTimeout(timeoutId);
  });
}

export function getToolTimeoutMs(tool: ToolDefinition, defaultTimeoutMs: number): number {
  return tool.timeoutMs ?? TOOL_TIMEOUT_MS_BY_NAME[tool.name] ?? defaultTimeoutMs;
}

function compactToolLogValue(value: unknown, maxLength = 240): unknown {
  if (typeof value === "string") {
    if (value.length <= maxLength) return value;
    return `${value.slice(0, maxLength)}...(${value.length} chars)`;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 8).map((item) => compactToolLogValue(item, 120));
  }
  if (!value || typeof value !== "object") return value;

  const result: Record<string, unknown> = {};
  for (const [key, childValue] of Object.entries(value as Record<string, unknown>).slice(0, 12)) {
    result[key] = compactToolLogValue(childValue, 120);
  }
  return result;
}

export async function executeTool(
  tool: ToolDefinition,
  args: Record<string, unknown>,
  timeoutMs: number,
): Promise<unknown> {
  const startedAt = Date.now();
  console.log(
    "[ReadingAgent][tool-start]",
    JSON.stringify({
      name: tool.name,
      timeoutMs,
      args: compactToolLogValue(args),
    }),
  );
  try {
    const result = await withToolTimeout(Promise.resolve(tool.execute(args)), timeoutMs, tool.name);
    console.log(
      "[ReadingAgent][tool-end]",
      JSON.stringify({
        name: tool.name,
        durationMs: Date.now() - startedAt,
        ok: true,
        result: compactToolLogValue(result),
      }),
    );
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const payload = {
      name: tool.name,
      durationMs: Date.now() - startedAt,
      ok: false,
      error: message,
    };
    if (/timed out/i.test(message)) {
      console.warn("[ReadingAgent][tool-timeout]", JSON.stringify(payload));
    } else {
      console.warn("[ReadingAgent][tool-error]", JSON.stringify(payload));
    }
    return {
      error: message,
    };
  }
}

function collectTextValues(value: unknown): string[] {
  if (typeof value === "string") return value ? [value] : [];
  if (!value || typeof value !== "object") return [];

  if (Array.isArray(value)) {
    return value.flatMap((item) => collectTextValues(item));
  }

  const record = value as Record<string, unknown>;
  const values: string[] = [];
  for (const key of ["text", "content", "summary", "value"]) {
    values.push(...collectTextValues(record[key]));
  }
  return values;
}

export function extractGeminiThoughtSummariesFromRaw(rawResponse: unknown): string[] {
  if (!rawResponse || typeof rawResponse !== "object") return [];

  const summaries: string[] = [];
  const visit = (value: unknown, keyHint = "") => {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) {
      for (const item of value) visit(item, keyHint);
      return;
    }

    const record = value as Record<string, unknown>;
    const type = typeof record.type === "string" ? record.type.toLowerCase() : "";
    const key = keyHint.toLowerCase();
    const isThoughtSummary =
      type === "thought_summary" ||
      type === "thinking_summary" ||
      key === "thought_summary" ||
      key === "thinking_summary";

    if (isThoughtSummary) {
      summaries.push(
        ...collectTextValues(record.text ?? record.content ?? record.summary ?? value),
      );
    }

    for (const [childKey, childValue] of Object.entries(record)) {
      const normalizedKey = childKey.toLowerCase();
      if (normalizedKey === "thought_signature" || normalizedKey === "signature") continue;
      if (normalizedKey === "thought_summary" || normalizedKey === "thinking_summary") {
        summaries.push(...collectTextValues(childValue));
        continue;
      }
      visit(childValue, childKey);
    }
  };

  visit(rawResponse);
  return summaries.filter((summary) => summary.trim().length > 0);
}
