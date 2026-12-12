import { CLI_VERSION } from "./version.js";
import type { InstallMode } from "./install.js";

export type ParsedCommand = {
  name: string;
  args: string[];
  json: boolean;
  profile?: string;
  mode?: InstallMode;
  options: Record<string, string | boolean>;
};

export type McpConfigClient = "generic" | "claude" | "cursor" | "codex" | "opencode";
export type AgentSetupClient = McpConfigClient | "all";

export function parseCommand(argv: string[]): ParsedCommand {
  const args = [...argv];
  let json = false;
  let profile: string | undefined;
  let mode: InstallMode | undefined;
  const options: Record<string, string | boolean> = {};
  const positional: string[] = [];

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];

    if (arg === "--json") {
      json = true;
      continue;
    }

    if (arg === "--profile") {
      const next = args[index + 1];
      if (next && !next.startsWith("--")) {
        profile = next;
        index += 1;
      } else {
        profile = "";
      }
      continue;
    }

    if (arg === "--user") {
      mode = "user";
      continue;
    }

    if (arg === "--global") {
      mode = "global";
      continue;
    }

    if (arg === "--version" || arg === "--help") {
      positional.push(arg);
      continue;
    }

    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const next = args[index + 1];
      if (next && !next.startsWith("--")) {
        options[key] = next;
        index += 1;
      } else {
        options[key] = true;
      }
      continue;
    }

    positional.push(arg);
  }

  return {
    name: positional[0] ?? "help",
    args: positional.slice(1),
    json,
    profile,
    mode,
    options,
  };
}

export class InvalidCommandOptionError extends Error {
  readonly code = "invalid_option";
}

type NumberOptionBounds = {
  min?: number;
  max?: number;
};

export function getLimit(command: ParsedCommand, fallback: number, max: number): number {
  return getNumberOption(command, "limit", fallback, { max });
}

export function getNumberOption(
  command: ParsedCommand,
  name: string,
  fallback: number,
  bounds: NumberOptionBounds = {},
): number {
  const raw = command.options[name];
  if (typeof raw !== "string") return fallback;
  if (!/^\d+$/.test(raw)) {
    throw new InvalidCommandOptionError(`--${name} must be a positive integer`);
  }
  const parsed = Number.parseInt(raw, 10);
  const min = bounds.min ?? 1;
  if (!Number.isFinite(parsed) || parsed < min) {
    throw new InvalidCommandOptionError(`--${name} must be greater than or equal to ${min}`);
  }
  if (bounds.max !== undefined && parsed > bounds.max) {
    throw new InvalidCommandOptionError(`--${name} must be less than or equal to ${bounds.max}`);
  }
  return parsed;
}

export function getStringOption(command: ParsedCommand, name: string): string | undefined {
  const value = command.options[name];
  return typeof value === "string" && value.trim() ? value : undefined;
}

export function getRequiredStringOption(command: ParsedCommand, name: string): string | undefined {
  const value = command.options[name];
  if (value === undefined) return undefined;
  if (typeof value === "string" && value.trim()) return value;
  throw new InvalidCommandOptionError(`--${name} requires a value`);
}

export function getBooleanOption(command: ParsedCommand, name: string, fallback: boolean): boolean {
  const value = command.options[name];
  if (typeof value === "boolean") return value;
  if (typeof value !== "string") return fallback;
  if (value === "true" || value === "1") return true;
  if (value === "false" || value === "0") return false;
  return fallback;
}

export function isNotesExportFormat(value: string): value is "markdown" | "json" | "obsidian" | "notion" {
  return value === "markdown" || value === "json" || value === "obsidian" || value === "notion";
}

export function isKnowledgeExportFormat(value: string): value is "markdown" | "json" | "obsidian" {
  return value === "markdown" || value === "json" || value === "obsidian";
}

export function isEpubChapterReadFormat(value: string): value is "text" | "xhtml" {
  return value === "text" || value === "xhtml";
}

export function parseEpubChapterPatchPlan(value: unknown): unknown[] {
  const patches = Array.isArray(value)
    ? value
    : value && typeof value === "object" && Array.isArray((value as { patches?: unknown }).patches)
      ? (value as { patches: unknown[] }).patches
      : undefined;

  if (!patches) {
    throw new Error("epub chapters patch file must contain a patches array");
  }

  return patches;
}

export function parseEpubMetadataPatch(value: unknown): {
  title?: string;
  creator?: string;
  language?: string;
  publisher?: string;
  description?: string;
  modified?: string;
  subjects?: string[];
} {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  const record = value as Record<string, unknown>;
  const metadata = record.metadata;
  if (metadata && typeof metadata === "object" && !Array.isArray(metadata)) {
    return metadata as ReturnType<typeof parseEpubMetadataPatch>;
  }
  return record as ReturnType<typeof parseEpubMetadataPatch>;
}

export function parseMcpConfigClient(value: string | undefined): McpConfigClient {
  if (!value) return "generic";
  if (
    value === "generic" ||
    value === "claude" ||
    value === "cursor" ||
    value === "codex" ||
    value === "opencode"
  ) {
    return value;
  }
  throw new Error(`Unknown MCP config client: ${value}`);
}

export function parseAgentSetupClient(value: string | undefined): AgentSetupClient {
  if (value === "all") return "all";
  return parseMcpConfigClient(value);
}

export function createHelpText(): string {
  return `ReadAny CLI ${CLI_VERSION}

Usage:
  readany --version
  readany agent setup [--user|--global] [--json] [--client generic|claude|cursor|codex|opencode|all] [--profile readonly|editor|publisher] [--user-bin-dir <dir>] [--global-bin-dir <dir>]
  readany agent uninstall [--user|--global] [--json] [--user-bin-dir <dir>] [--global-bin-dir <dir>] [--remove-path-shims]
  readany install [--user|--global] [--json] [--user-bin-dir <dir>] [--global-bin-dir <dir>]
  readany repair [--user|--global] [--json] [--user-bin-dir <dir>] [--global-bin-dir <dir>]
  readany uninstall [--user|--global] [--json] [--user-bin-dir <dir>] [--global-bin-dir <dir>] [--remove-path-shims]
  readany doctor [--json] [--profile readonly]
  readany skill install
  readany skill update
  readany skill uninstall
  readany skill status [--json]
  readany tools list [--json]
  readany books list [--json] [--limit 50]
  readany books search <query> [--json]
  readany book get <book-id> [--json]
  readany chapters list <book-id> [--json]
  readany chapter get <book-id> <chapter-id> [--json] [--chunk-start 1] [--chunk-count 5] [--limit 12000]
  readany context get [--json] [--limit 12000] [--include-selection true|false] [--include-surrounding-text true|false] [--include-highlights true|false]
  readany bookmarks list <book-id> [--json]
  readany skills list [--json]
  readany epub inspect <book-id> [--json] [--profile editor]
  readany epub draft create <book-id> [--json] [--profile editor]
  readany epub draft discard <draft-id> [--json] [--profile editor] [--reason "..."]
  readany epub chapter read <draft-id> <chapter-id> [--json] [--profile editor] [--limit 12000] [--format text|xhtml]
  readany epub chapter patch <draft-id> <chapter-id> --xhtml <file> [--json] [--profile editor]
  readany epub chapters patch <draft-id> --patch <file> [--json] [--profile editor]
  readany epub metadata patch <draft-id> --patch <file> [--json] [--profile editor]
  readany epub toc rebuild <draft-id> [--json] [--profile editor]
  readany epub history <draft-id> [--json] [--profile editor]
  readany epub diff <draft-id> [--json] [--profile editor]
  readany epub undo <draft-id> <operation-id> [--json] [--profile editor]
  readany epub validate <draft-id> [--json] [--profile publisher]
  readany epub export <draft-id> --output <path> [--json] [--profile publisher] [--overwrite]
  readany notes search <query> [--json] [--book <book-id>]
  readany notes export <book-id> --output <path> [--json] [--profile publisher] [--format markdown] [--overwrite]
  readany highlights search <query> [--json] [--book <book-id>]
  readany knowledge search <query> [--json] [--book <book-id>] [--limit 20] [--content-limit 240]
  readany knowledge export --output <path> [--json] [--profile publisher] [--format markdown|json|obsidian] [--limit 1000] [--overwrite]
  readany rag search <query> --book <book-id> [--json] [--mode bm25|hybrid|vector] [--limit 5]
  readany mcp serve --profile readonly
  readany mcp config [--json] [--profile readonly|editor|publisher] [--client generic|claude|cursor|codex|opencode]
`;
}
