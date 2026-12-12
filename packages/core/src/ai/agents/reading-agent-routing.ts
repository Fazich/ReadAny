import type { ToolDefinition } from "../tools/tool-types";

export const CHAPTER_REFERENCE_RE =
  /(?:第\s*)?[零〇一二两三四五六七八九十百千万\d]{1,8}\s*(?:章|卷|节|回|讲|篇|话)|这一章|这一节|chapter\s*\d+/iu;

const DEFAULT_RECURSION_LIMIT = 24;
export const CHAPTER_TASK_RECURSION_LIMIT = 24;

export const CHAPTER_LOOKUP_STOP_TOOL_NAMES = new Set([
  "resolveChapterReference",
  "ragSearch",
  "ragToc",
  "ragContext",
  "summarize",
  "extractEntities",
  "analyzeArguments",
  "findQuotes",
  "compareSections",
  "fallbackSearch",
  "fallbackToc",
  "fallbackChapterContext",
  "getCurrentChapter",
  "getSurroundingContext",
]);

const GENERAL_CHAT_ONLY_RE =
  /^(?:你好|您好|hi|hello|hey|thanks|thank you|谢谢|感謝|早上好|中午好|晚上好|在吗|在嗎)[！!？?\s]*$/iu;
const LIBRARY_REQUEST_RE =
  /(?:书库|書庫|library|分组|分組|标签|標籤|tag|阅读统计|閱讀統計|reading\s*stats|技能|skill|思维导图|思維導圖|mindmap)/iu;
const CURRENT_SELECTION_RE =
  /(?:这段|這段|这句|這句|这部分|這部分|选中|選中|所选|所選|划线|劃線|框选|框選|這一段|这一段|這一句|这一句)/u;
const CURRENT_PAGE_CONTEXT_RE =
  /(?:这里|這裡|当前页|當前頁|这一页|這一頁|这页|這頁|当前位置|當前位置|目前看到|我看到这里|我看到這裡)/u;
const CURRENT_CHAPTER_CONTEXT_RE =
  /(?:这一章|這一章|这章|這章|当前章节|當前章節|当前章|當前章|現在這章|现在这章|本章)/u;
const IMMEDIATE_CONTEXT_RE =
  /(?:什么意思|什麼意思|看不懂|沒看懂|没看懂|解释一下|解釋一下|怎么理解|怎麼理解)/u;
const BOOK_CONTENT_RE =
  /(?:这本书|這本書|本书|本書|人物|角色|主角|配角|剧情|劇情|情节|情節|主题|主題|关系|關係|第一次|首次|结局|結局|梗概|总结|總結|摘要|分析|搜索|搜尋|查一下|搜一下|讲了什么|講了什麼|讲什么|講什麼)/u;

const GENERAL_TOOL_NAMES = new Set([
  "listBooks",
  "searchAllHighlights",
  "searchAllNotes",
  "getReadingStats",
  "getSkills",
  "mindmap",
  "classifyBooks",
  "tagBooks",
  "manageBookTags",
  "updateBookMetadata",
  "manageBookGroups",
]);

const CATEGORY_TOOL_ORDER: Record<ReadingQuestionCategory, string[]> = {
  general_chat: [],
  library_request: [
    "listBooks",
    "searchAllHighlights",
    "searchAllNotes",
    "getReadingStats",
    "getSkills",
    "mindmap",
    "classifyBooks",
    "tagBooks",
    "manageBookTags",
    "updateBookMetadata",
    "manageBookGroups",
  ],
  current_selection: [
    "getSelection",
    "getSurroundingContext",
    "getCurrentChapter",
    "ragSearch",
    "ragContext",
    "fallbackSearch",
    "fallbackChapterContext",
    "addCitation",
  ],
  current_page_context: [
    "getSurroundingContext",
    "getCurrentChapter",
    "getReadingProgress",
    "ragSearch",
    "ragContext",
    "fallbackSearch",
    "fallbackChapterContext",
    "addCitation",
  ],
  current_chapter_context: [
    "getCurrentChapter",
    "getSurroundingContext",
    "getReadingProgress",
    "resolveChapterReference",
    "ragSearch",
    "ragContext",
    "summarize",
    "findQuotes",
    "fallbackChapterContext",
    "fallbackSearch",
    "addCitation",
  ],
  specific_chapter_request: [
    "resolveChapterReference",
    "ragSearch",
    "ragToc",
    "ragContext",
    "summarize",
    "findQuotes",
    "extractEntities",
    "analyzeArguments",
    "fallbackToc",
    "fallbackSearch",
    "fallbackChapterContext",
    "addCitation",
  ],
  book_wide_search: [
    "ragSearch",
    "resolveChapterReference",
    "ragToc",
    "ragContext",
    "summarize",
    "findQuotes",
    "extractEntities",
    "analyzeArguments",
    "compareSections",
    "fallbackSearch",
    "fallbackToc",
    "fallbackChapterContext",
    "getCurrentChapter",
    "getSurroundingContext",
    "getReadingProgress",
    "getRecentHighlights",
    "getAnnotations",
    "addCitation",
  ],
};

type ReadingQuestionCategory =
  | "general_chat"
  | "library_request"
  | "current_selection"
  | "current_page_context"
  | "current_chapter_context"
  | "specific_chapter_request"
  | "book_wide_search";

function normalizeSearchFingerprint(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/请问|幫我|帮我|看看|查一下|搜一下|告诉我|告訴我|想知道|麻烦|麻煩|請|请|一下/gu, " ")
    .replace(/[，。、“”"'`!！?？,:：;；()\[\]{}]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function stableSerialize(value: unknown): string {
  if (value === null || value === undefined) return String(value);
  if (typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => stableSerialize(item)).join(",")}]`;

  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableSerialize(item)}`).join(",")}}`;
}

export function buildToolCacheKey(toolName: string, args: Record<string, unknown>): string {
  return `${toolName}:${stableSerialize(args)}`;
}

export function buildSearchToolCacheKey(
  toolName: string,
  args: Record<string, unknown>,
): string | undefined {
  const rawQuery = typeof args.query === "string" ? args.query : "";
  const normalized = normalizeSearchFingerprint(rawQuery);
  if (!normalized) return undefined;
  return `${toolName}:${normalized}`;
}

export function detectQuestionCategory(options: {
  userInput: string;
  hasBookContext: boolean;
  selectionActive: boolean;
}): ReadingQuestionCategory {
  const text = options.userInput.normalize("NFKC").trim();
  if (!text) return options.hasBookContext ? "book_wide_search" : "general_chat";
  if (GENERAL_CHAT_ONLY_RE.test(text)) return "general_chat";
  if (LIBRARY_REQUEST_RE.test(text) || !options.hasBookContext) return "library_request";
  const hasExplicitCurrentSelectionCue = CURRENT_SELECTION_RE.test(text);
  const hasExplicitCurrentPageCue = CURRENT_PAGE_CONTEXT_RE.test(text);
  const hasExplicitCurrentChapterCue = CURRENT_CHAPTER_CONTEXT_RE.test(text);
  const asksForImmediateExplanation = IMMEDIATE_CONTEXT_RE.test(text);

  if (options.selectionActive && hasExplicitCurrentSelectionCue) {
    return "current_selection";
  }
  if (hasExplicitCurrentPageCue || (asksForImmediateExplanation && hasExplicitCurrentPageCue)) {
    return "current_page_context";
  }
  if (CHAPTER_REFERENCE_RE.test(text)) return "specific_chapter_request";
  if (hasExplicitCurrentChapterCue) return "current_chapter_context";
  if (BOOK_CONTENT_RE.test(text)) return "book_wide_search";
  return "book_wide_search";
}

function getFocusedToolNames(
  category: ReadingQuestionCategory,
  isVectorized: boolean,
): Set<string> | null {
  switch (category) {
    case "general_chat":
      return new Set();
    case "library_request":
      return GENERAL_TOOL_NAMES;
    case "current_selection":
      return new Set(
        isVectorized
          ? [
              "getSelection",
              "getSurroundingContext",
              "getCurrentChapter",
              "ragSearch",
              "ragContext",
              "addCitation",
            ]
          : [
              "getSelection",
              "getSurroundingContext",
              "getCurrentChapter",
              "fallbackSearch",
              "fallbackChapterContext",
              "addCitation",
            ],
      );
    case "current_page_context":
      return new Set(
        isVectorized
          ? [
              "getCurrentChapter",
              "getSurroundingContext",
              "getReadingProgress",
              "ragSearch",
              "ragContext",
              "addCitation",
            ]
          : [
              "getCurrentChapter",
              "getSurroundingContext",
              "getReadingProgress",
              "fallbackSearch",
              "fallbackChapterContext",
              "addCitation",
            ],
      );
    case "current_chapter_context":
      return new Set(
        isVectorized
          ? [
              "getCurrentChapter",
              "getSurroundingContext",
              "getReadingProgress",
              "resolveChapterReference",
              "ragSearch",
              "ragContext",
              "summarize",
              "findQuotes",
              "addCitation",
            ]
          : [
              "getCurrentChapter",
              "getSurroundingContext",
              "getReadingProgress",
              "fallbackChapterContext",
              "addCitation",
            ],
      );
    case "specific_chapter_request":
      return new Set(
        isVectorized
          ? [
              "resolveChapterReference",
              "ragSearch",
              "ragToc",
              "ragContext",
              "summarize",
              "findQuotes",
              "extractEntities",
              "analyzeArguments",
              "addCitation",
            ]
          : ["resolveChapterReference", "fallbackChapterContext", "fallbackToc", "addCitation"],
      );
    case "book_wide_search":
      return null;
  }
}

function sortToolsForCategory(
  tools: ToolDefinition[],
  category: ReadingQuestionCategory,
): ToolDefinition[] {
  const order = CATEGORY_TOOL_ORDER[category];
  if (order.length === 0) return tools;

  const priority = new Map(order.map((name, index) => [name, index]));
  return [...tools].sort((a, b) => {
    const aPriority = priority.get(a.name) ?? Number.MAX_SAFE_INTEGER;
    const bPriority = priority.get(b.name) ?? Number.MAX_SAFE_INTEGER;
    if (aPriority !== bPriority) return aPriority - bPriority;
    return 0;
  });
}

export function filterToolsForQuestion(options: {
  tools: ToolDefinition[];
  category: ReadingQuestionCategory;
  isVectorized: boolean;
}): ToolDefinition[] {
  const focusedNames = getFocusedToolNames(options.category, options.isVectorized);
  if (focusedNames === null) {
    return sortToolsForCategory(
      options.tools.filter((tool) => !GENERAL_TOOL_NAMES.has(tool.name)),
      options.category,
    );
  }

  const filtered = options.tools.filter((tool) => focusedNames.has(tool.name));
  return sortToolsForCategory(filtered, options.category);
}

export function buildRouteHint(
  category: ReadingQuestionCategory,
  selectionActive: boolean,
  isVectorized: boolean,
): string | undefined {
  switch (category) {
    case "current_selection":
      return selectionActive
        ? "The user already has an active selection. Start with the selected text and surrounding context; if that is not enough, use content retrieval instead of guessing."
        : undefined;
    case "current_page_context":
      return isVectorized
        ? "This question is about the user's current page or current reading location. Start with current-context tools; use ragSearch/ragContext when visible text is insufficient."
        : "This question is about the user's current page or current reading location. Start with current-context tools; use fallback content tools when visible text is insufficient.";
    case "current_chapter_context":
      return isVectorized
        ? "This question is about the chapter the user is currently reading. Get the current chapter first, then prefer indexed chapter/content retrieval."
        : "This question is about the chapter the user is currently reading. Get the current chapter first, then use fallback chapter content.";
    case "specific_chapter_request":
      return isVectorized
        ? "This question targets a specific chapter reference. Resolve the chapter reference first; if resolution is weak or the user asks for content, use ragSearch/ragToc/ragContext instead of guessing."
        : "This question targets a specific chapter reference. Resolve the chapter reference first; if resolution is weak, use fallbackToc/fallbackSearch or ask for clarification.";
    case "book_wide_search":
      return isVectorized
        ? "This is a book-content question and the book is indexed. Prefer ragSearch first for retrieval; use current-context tools only when the question is explicitly about the current page."
        : "This is a book-content question and the book is not indexed. Prefer fallbackSearch/fallbackToc for retrieval.";
    case "library_request":
      return "This is a library-management or cross-book request. Stay within library tools.";
    default:
      return undefined;
  }
}

export function getRecursionLimitForCategory(category: ReadingQuestionCategory): number {
  switch (category) {
    case "current_selection":
    case "current_page_context":
      return 18;
    case "current_chapter_context":
      return 20;
    case "specific_chapter_request":
      return CHAPTER_TASK_RECURSION_LIMIT;
    case "library_request":
      return 20;
    case "book_wide_search":
      return DEFAULT_RECURSION_LIMIT;
    default:
      return DEFAULT_RECURSION_LIMIT;
  }
}

export function simplifyChapterLookupQuery(query: string, fallback: string): string {
  const source = (query || fallback).normalize("NFKC");
  const sanitizedSource = source.replace(/(?:这|那|哪)\s*一\s*(?:章|卷|节|回|讲|篇|话)/gu, " ");
  const chapterNumber = sanitizedSource.match(
    /(?:第\s*)?([零〇一二两三四五六七八九十百千万\d]{1,8})\s*(?:章|卷|节|回|讲|篇|话)/u,
  );
  if (chapterNumber?.[1]) {
    return `第${chapterNumber[1].replace(/\s+/g, "")}章`;
  }

  const simplified = source
    .replace(
      /请问|帮我|看看|查一下|搜一下|告诉我|想知道|讲讲|说说|内容|讲了什么|讲什么|说了什么|这一章|那一章|这一节|那一节|是哪一章/gu,
      " ",
    )
    .replace(/[，。、“”"'`!！?？,:：;；()\[\]{}]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!simplified) return source.trim();

  const segments = simplified
    .split(/\s+/)
    .map((segment) => segment.trim())
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);

  return segments[0] || simplified;
}

export function buildSecondAttemptChapterLookupQuery(query: string, fallback: string): string {
  const source = (query || fallback).normalize("NFKC");
  return source
    .replace(
      /请问|帮我|看看|查一下|搜一下|告诉我|想知道|讲讲|说说|内容|讲了什么|讲什么|说了什么|这一章|那一章|这一节|那一节|是哪一章/gu,
      " ",
    )
    .replace(/[，。、“”"'`!！?？,:：;；()\[\]{}]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function buildChapterReferenceLimitResult(
  lastResult: unknown,
  attemptedQueries: string[],
): Record<string, unknown> {
  const base =
    lastResult && typeof lastResult === "object" ? (lastResult as Record<string, unknown>) : {};
  return {
    ...base,
    matched: false,
    chapterIndex: undefined,
    chapterTitle: undefined,
    detectedChapterNumber: undefined,
    attemptLimitReached: true,
    attemptedQueries,
    notice: "未能可靠定位章节，请补充更准确的章节名",
    reason:
      "Chapter lookup attempt limit reached. Stop chapter search in this turn and ask the user for a more accurate chapter title.",
  };
}

export function buildRepeatedToolCallResult(
  lastResult: unknown,
  toolName: string,
  reason: "duplicate" | "limit",
): Record<string, unknown> {
  const base =
    lastResult && typeof lastResult === "object" && !Array.isArray(lastResult)
      ? (lastResult as Record<string, unknown>)
      : lastResult === undefined
        ? {}
        : { previousResult: lastResult };
  return {
    ...base,
    ...(toolName === "addCitation" ? { type: "notice" } : {}),
    repeatedToolCall: true,
    toolName,
    stopToolCalls: true,
    reason:
      reason === "duplicate"
        ? "This tool call repeats information already returned in this turn."
        : "Tool execution limit reached for this turn.",
    instruction:
      "Stop calling tools now. Use the tool results already available in the conversation to answer the user directly. If the available results are insufficient, ask one concise clarification question.",
  };
}
