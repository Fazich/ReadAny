import { CLI_VERSION } from "./version.js";
import { getCliPaths } from "./paths.js";
import { parseAccessProfile, profileHasScope } from "./profiles.js";
import { failure, success, type CommandResult } from "./result.js";
import { runDoctor } from "./doctor.js";
import { installCli, uninstallCli } from "./install.js";
import { getSkillStatus, installSkill, uninstallSkill, updateSkill } from "./skill.js";
import { isRagSearchMode } from "./rag-config.js";
import { listTools } from "./tool-registry.js";
import {
  InvalidCommandOptionError,
  parseCommand,
  getLimit,
  getNumberOption,
  getStringOption,
  getRequiredStringOption,
  getBooleanOption,
  isNotesExportFormat,
  isKnowledgeExportFormat,
  isEpubChapterReadFormat,
  parseEpubChapterPatchPlan,
  parseEpubMetadataPatch,
  createHelpText,
} from "./command-args.js";
import {
  createMcpConfig,
  getInstallOptions,
  setupAgent,
  uninstallAgent,
} from "./agent-setup.js";

export { createHelpText, parseCommand, type ParsedCommand } from "./command-args.js";
export { createMcpConfig } from "./agent-setup.js";

async function getDataApi() {
  return import("./data.js");
}

async function executeCommand(argv: string[], env = process.env): Promise<CommandResult> {
  const command = parseCommand(argv);
  const paths = getCliPaths(env);

  try {
    if (command.profile !== undefined && !command.profile.trim()) {
      return failure("invalid_option", "--profile requires a value");
    }

    if (command.name === "--version" || command.name === "version") {
      return success(CLI_VERSION);
    }

    if (command.name === "help" || command.name === "--help" || command.name === "-h") {
      return success(createHelpText());
    }

    if (command.name === "doctor") {
      const profile = parseAccessProfile(command.profile);
      return success(await runDoctor(paths, profile));
    }

    if (command.name === "agent") {
      const subcommand = command.args[0] ?? "setup";

      if (subcommand === "setup" || subcommand === "install") {
        return success(await setupAgent(command, paths, env));
      }

      if (subcommand === "uninstall") {
        return success(await uninstallAgent(command, paths, env));
      }

      return failure("unknown_agent_command", `Unknown agent command: ${subcommand}`);
    }

    if (command.name === "skill") {
      const subcommand = command.args[0] ?? "status";

      if (subcommand === "install") {
        return success(await installSkill(paths.skillFile));
      }

      if (subcommand === "update") {
        return success(await updateSkill(paths.skillFile));
      }

      if (subcommand === "uninstall") {
        return success(await uninstallSkill(paths.skillFile));
      }

      if (subcommand === "status") {
        return success(await getSkillStatus(paths.skillFile));
      }

      return failure("unknown_skill_command", `Unknown skill command: ${subcommand}`);
    }

    if (command.name === "tools") {
      const subcommand = command.args[0] ?? "list";
      if (subcommand === "list") {
        return success({ tools: listTools() });
      }

      return failure("unknown_tools_command", `Unknown tools command: ${subcommand}`);
    }

    if (command.name === "mcp") {
      const subcommand = command.args[0];
      if (subcommand === "config") {
        return success(
          createMcpConfig(command.profile, getRequiredStringOption(command, "client")),
        );
      }
      if (subcommand === "serve") {
        return failure("mcp_serve_requires_stdio", "mcp serve must be run from the CLI entrypoint");
      }

      return failure("unknown_mcp_command", `Unknown MCP command: ${subcommand ?? ""}`.trim());
    }

    if (command.name === "install") {
      return success(await installCli(getInstallOptions(command, paths.binPath, env)));
    }

    if (command.name === "repair") {
      return success({
        repaired: true,
        ...(await installCli(getInstallOptions(command, paths.binPath, env))),
      });
    }

    if (command.name === "uninstall") {
      return success(await uninstallCli(getInstallOptions(command, paths.binPath, env)));
    }

    if (command.name === "books") {
      const data = await getDataApi();
      const subcommand = command.args[0] ?? "list";
      if (subcommand === "list") {
        return success({ books: await data.listBooks(getLimit(command, 50, 200), env) });
      }
      if (subcommand === "search") {
        const query = command.args.slice(1).join(" ");
        if (!query) {
          return failure("missing_query", "books search requires a query");
        }
        return success({ books: await data.searchBooks(query, getLimit(command, 20, 200), env) });
      }
      return failure("unknown_books_command", `Unknown books command: ${subcommand}`);
    }

    if (command.name === "book") {
      const data = await getDataApi();
      const subcommand = command.args[0] ?? "get";
      if (subcommand === "get") {
        const bookId = command.args[1];
        if (!bookId) return failure("missing_book_id", "book get requires a book id");
        return success({ book: await data.getBookById(bookId, env) });
      }
      return failure("unknown_book_command", `Unknown book command: ${subcommand}`);
    }

    if (command.name === "chapters") {
      const data = await getDataApi();
      const subcommand = command.args[0] ?? "list";
      if (subcommand === "list") {
        const bookId = command.args[1];
        if (!bookId) return failure("missing_book_id", "chapters list requires a book id");
        return success({ chapters: await data.listIndexedChapters({ bookId, env }) });
      }
      return failure("unknown_chapters_command", `Unknown chapters command: ${subcommand}`);
    }

    if (command.name === "chapter") {
      const data = await getDataApi();
      const subcommand = command.args[0] ?? "get";
      if (subcommand === "get") {
        const bookId = command.args[1];
        const chapterId = command.args[2];
        if (!bookId) return failure("missing_book_id", "chapter get requires a book id");
        if (!chapterId) return failure("missing_chapter_id", "chapter get requires a chapter id");
        const chapter = await data.getIndexedChapter({
          bookId,
          chapterId,
          chunkStart: getNumberOption(command, "chunk-start", 1),
          chunkCount: getNumberOption(command, "chunk-count", 0, { max: 200 }) || undefined,
          contentLimit: getLimit(command, 12000, 50000),
          env,
        });
        if (!chapter) {
          return failure("chapter_not_found", `Chapter ${chapterId} was not found in ${bookId}`);
        }
        return success({ chapter });
      }
      return failure("unknown_chapter_command", `Unknown chapter command: ${subcommand}`);
    }

    if (command.name === "notes") {
      const data = await getDataApi();
      const subcommand = command.args[0] ?? "search";
      if (subcommand === "search") {
        const query = command.args.slice(1).join(" ");
        if (!query) {
          return failure("missing_query", "notes search requires a query");
        }
        return success({
          notes: await data.listNotes({
            query,
            bookId: getStringOption(command, "book"),
            limit: getLimit(command, 50, 200),
            env,
          }),
        });
      }
      if (subcommand === "export") {
        const profile = parseAccessProfile(command.profile);
        if (!profileHasScope(profile, "epub.export")) {
          return failure("permission_denied", "notes export requires publisher profile or higher");
        }
        const bookId = command.args[1];
        const outputPath = getStringOption(command, "output");
        if (!bookId) return failure("missing_book_id", "notes export requires a book id");
        if (!outputPath)
          return failure("missing_output_path", "notes export requires --output <path>");
        const format = getStringOption(command, "format") ?? "markdown";
        if (!isNotesExportFormat(format)) {
          return failure(
            "unsupported_notes_export_format",
            "notes export format must be markdown, json, obsidian, or notion",
          );
        }
        return success({
          export: await data.exportBookNotesWorkspace({
            bookId,
            outputPath,
            format,
            overwrite: command.options.overwrite === true,
            includeNotes: command.options["no-notes"] === true ? false : undefined,
            includeHighlights: command.options["no-highlights"] === true ? false : undefined,
            groupByChapter: command.options.flat === true ? false : undefined,
            env,
          }),
        });
      }
      return failure("unknown_notes_command", `Unknown notes command: ${subcommand}`);
    }

    if (command.name === "highlights") {
      const data = await getDataApi();
      const subcommand = command.args[0] ?? "search";
      if (subcommand === "search") {
        const query = command.args.slice(1).join(" ");
        if (!query) {
          return failure("missing_query", "highlights search requires a query");
        }
        return success({
          highlights: await data.listHighlights({
            query,
            bookId: getStringOption(command, "book"),
            limit: getLimit(command, 50, 200),
            env,
          }),
        });
      }
      return failure("unknown_highlights_command", `Unknown highlights command: ${subcommand}`);
    }

    if (command.name === "knowledge") {
      const data = await getDataApi();
      const subcommand = command.args[0] ?? "search";
      if (subcommand === "search") {
        const query = command.args.slice(1).join(" ");
        if (!query) {
          return failure("missing_query", "knowledge search requires a query");
        }
        return success({
          knowledge: await data.searchKnowledgeWorkspace({
            query,
            bookId: getStringOption(command, "book"),
            limit: getLimit(command, 20, 100),
            contentLimit: getNumberOption(command, "content-limit", 240, { min: 40, max: 1000 }),
            scanLimit: getNumberOption(command, "scan-limit", 1000, { max: 10000 }),
            includeBooks: command.options["no-books"] === true ? false : undefined,
            includeNotes: command.options["no-notes"] === true ? false : undefined,
            includeHighlights: command.options["no-highlights"] === true ? false : undefined,
            env,
          }),
        });
      }
      if (subcommand === "export") {
        const profile = parseAccessProfile(command.profile);
        if (!profileHasScope(profile, "epub.export")) {
          return failure(
            "permission_denied",
            "knowledge export requires publisher profile or higher",
          );
        }
        const outputPath = getStringOption(command, "output");
        if (!outputPath) {
          return failure("missing_output_path", "knowledge export requires --output <path>");
        }
        const format = getStringOption(command, "format") ?? "markdown";
        if (!isKnowledgeExportFormat(format)) {
          return failure(
            "unsupported_knowledge_export_format",
            "knowledge export format must be markdown, json, or obsidian",
          );
        }
        return success({
          export: await data.exportKnowledgeWorkspace({
            outputPath,
            format,
            overwrite: command.options.overwrite === true,
            includeBooks: command.options["no-books"] === true ? false : undefined,
            includeNotes: command.options["no-notes"] === true ? false : undefined,
            includeHighlights: command.options["no-highlights"] === true ? false : undefined,
            limit: getLimit(command, 1000, 10000),
            env,
          }),
        });
      }
      return failure("unknown_knowledge_command", `Unknown knowledge command: ${subcommand}`);
    }

    if (command.name === "rag") {
      const data = await getDataApi();
      const subcommand = command.args[0] ?? "search";
      if (subcommand === "search") {
        const query = command.args.slice(1).join(" ");
        if (!query) return failure("missing_query", "rag search requires a query");
        const bookId = getStringOption(command, "book");
        if (!bookId) return failure("missing_book_id", "rag search requires --book <book-id>");
        const mode = getStringOption(command, "mode") ?? "bm25";
        if (!isRagSearchMode(mode)) {
          return failure("unsupported_rag_mode", "--mode must be bm25, hybrid, or vector");
        }
        return success({
          results: await data.searchRag({
            query,
            bookId,
            mode,
            limit: getLimit(command, 5, 50),
            env,
          }),
        });
      }
      return failure("unknown_rag_command", `Unknown rag command: ${subcommand}`);
    }

    if (command.name === "context") {
      const data = await getDataApi();
      const subcommand = command.args[0] ?? "get";
      if (subcommand === "get") {
        return success({
          readerContext: await data.getReaderContextSnapshot({
            includeSelection: getBooleanOption(command, "include-selection", true),
            includeSurroundingText: getBooleanOption(command, "include-surrounding-text", true),
            includeHighlights: getBooleanOption(command, "include-highlights", true),
            contentLimit: getNumberOption(command, "limit", 12000, { max: 50000 }),
            env,
          }),
        });
      }
      return failure("unknown_context_command", `Unknown context command: ${subcommand}`);
    }

    if (command.name === "epub") {
      const data = await getDataApi();
      const subcommand = command.args[0];
      if (subcommand === "inspect") {
        const profile = parseAccessProfile(command.profile);
        if (!profileHasScope(profile, "epub.inspect")) {
          return failure("permission_denied", "epub inspect requires editor profile or higher");
        }
        const bookId = command.args[1];
        if (!bookId) return failure("missing_book_id", "epub inspect requires a book id");
        const inspect = await data.inspectEpubBook(bookId, env);
        if (!inspect) return failure("book_not_found", `Book ${bookId} was not found`);
        return success({ epub: inspect });
      }
      if (subcommand === "draft") {
        const draftCommand = command.args[1];
        if (draftCommand === "create") {
          const profile = parseAccessProfile(command.profile);
          if (!profileHasScope(profile, "epub.draft")) {
            return failure(
              "permission_denied",
              "epub draft create requires editor profile or higher",
            );
          }
          const bookId = command.args[2];
          if (!bookId) return failure("missing_book_id", "epub draft create requires a book id");
          const draft = await data.createEpubDraftForBook(bookId, env);
          if (!draft) return failure("book_not_found", `Book ${bookId} was not found`);
          return success({ draft });
        }
        if (draftCommand === "discard") {
          const profile = parseAccessProfile(command.profile);
          if (!profileHasScope(profile, "epub.draft")) {
            return failure(
              "permission_denied",
              "epub draft discard requires editor profile or higher",
            );
          }
          const draftId = command.args[2];
          if (!draftId)
            return failure("missing_draft_id", "epub draft discard requires a draft id");
          const discarded = await data.discardEpubDraftWorkspace({
            draftId,
            reason: getStringOption(command, "reason"),
            env,
          });
          return success({ discarded });
        }
        return failure(
          "unknown_epub_draft_command",
          `Unknown epub draft command: ${draftCommand ?? ""}`.trim(),
        );
      }
      if (subcommand === "chapter") {
        const chapterCommand = command.args[1];
        if (chapterCommand === "read") {
          const profile = parseAccessProfile(command.profile);
          if (!profileHasScope(profile, "epub.draft")) {
            return failure(
              "permission_denied",
              "epub chapter read requires editor profile or higher",
            );
          }
          const draftId = command.args[2];
          const chapterId = command.args[3];
          if (!draftId) return failure("missing_draft_id", "epub chapter read requires a draft id");
          if (!chapterId) {
            return failure("missing_chapter_id", "epub chapter read requires a chapter id");
          }
          const format = getStringOption(command, "format") ?? "text";
          if (!isEpubChapterReadFormat(format)) {
            return failure("invalid_format", "epub chapter read format must be text or xhtml");
          }
          const chapter = await data.readEpubChapter({
            draftId,
            chapterId,
            contentLimit: getLimit(command, 12000, 50000),
            contentFormat: format,
            env,
          });
          if (!chapter) return failure("chapter_not_found", `Chapter ${chapterId} was not found`);
          return success({ chapter });
        }
        if (chapterCommand === "patch") {
          const profile = parseAccessProfile(command.profile);
          if (!profileHasScope(profile, "epub.draft")) {
            return failure(
              "permission_denied",
              "epub chapter patch requires editor profile or higher",
            );
          }
          const draftId = command.args[2];
          const chapterId = command.args[3];
          const xhtmlPath = getStringOption(command, "xhtml");
          if (!draftId)
            return failure("missing_draft_id", "epub chapter patch requires a draft id");
          if (!chapterId) {
            return failure("missing_chapter_id", "epub chapter patch requires a chapter id");
          }
          if (!xhtmlPath) {
            return failure("missing_xhtml_file", "epub chapter patch requires --xhtml <file>");
          }
          const { readFile } = await import("node:fs/promises");
          const xhtml = await readFile(xhtmlPath, "utf8");
          const patch = await data.patchEpubChapter({
            draftId,
            chapterId,
            xhtml,
            env,
          });
          return success({ patch });
        }
        return failure(
          "unknown_epub_chapter_command",
          `Unknown epub chapter command: ${chapterCommand ?? ""}`.trim(),
        );
      }
      if (subcommand === "chapters") {
        const chaptersCommand = command.args[1];
        if (chaptersCommand === "patch") {
          const profile = parseAccessProfile(command.profile);
          if (!profileHasScope(profile, "epub.draft")) {
            return failure(
              "permission_denied",
              "epub chapters patch requires editor profile or higher",
            );
          }
          const draftId = command.args[2];
          const patchPath = getStringOption(command, "patch");
          if (!draftId)
            return failure("missing_draft_id", "epub chapters patch requires a draft id");
          if (!patchPath) {
            return failure("missing_patch_file", "epub chapters patch requires --patch <file>");
          }
          const { readFile } = await import("node:fs/promises");
          const patches = parseEpubChapterPatchPlan(JSON.parse(await readFile(patchPath, "utf8")));
          const batch = await data.patchEpubChapters({
            draftId,
            patches,
            env,
          });
          return success({ batch });
        }
        return failure(
          "unknown_epub_chapters_command",
          `Unknown epub chapters command: ${chaptersCommand ?? ""}`.trim(),
        );
      }
      if (subcommand === "metadata") {
        const metadataCommand = command.args[1];
        if (metadataCommand === "patch") {
          const profile = parseAccessProfile(command.profile);
          if (!profileHasScope(profile, "epub.draft")) {
            return failure(
              "permission_denied",
              "epub metadata patch requires editor profile or higher",
            );
          }
          const draftId = command.args[2];
          const patchPath = getStringOption(command, "patch");
          if (!draftId)
            return failure("missing_draft_id", "epub metadata patch requires a draft id");
          if (!patchPath) {
            return failure("missing_patch_file", "epub metadata patch requires --patch <file>");
          }
          const { readFile } = await import("node:fs/promises");
          const patch = parseEpubMetadataPatch(JSON.parse(await readFile(patchPath, "utf8")));
          const result = await data.patchEpubMetadata({
            draftId,
            patch,
            env,
          });
          return success({ metadata: result });
        }
        return failure(
          "unknown_epub_metadata_command",
          `Unknown epub metadata command: ${metadataCommand ?? ""}`.trim(),
        );
      }
      if (subcommand === "toc") {
        const tocCommand = command.args[1];
        if (tocCommand === "rebuild") {
          const profile = parseAccessProfile(command.profile);
          if (!profileHasScope(profile, "epub.draft")) {
            return failure(
              "permission_denied",
              "epub toc rebuild requires editor profile or higher",
            );
          }
          const draftId = command.args[2];
          if (!draftId) return failure("missing_draft_id", "epub toc rebuild requires a draft id");
          const toc = await data.rebuildEpubTocWorkspace(draftId, env);
          return success({ toc });
        }
        return failure(
          "unknown_epub_toc_command",
          `Unknown epub toc command: ${tocCommand ?? ""}`.trim(),
        );
      }
      if (subcommand === "history") {
        const profile = parseAccessProfile(command.profile);
        if (!profileHasScope(profile, "epub.draft")) {
          return failure("permission_denied", "epub history requires editor profile or higher");
        }
        const draftId = command.args[1];
        if (!draftId) return failure("missing_draft_id", "epub history requires a draft id");
        const history = await data.getEpubDraftHistory(draftId, env);
        return success({ history });
      }
      if (subcommand === "diff") {
        const profile = parseAccessProfile(command.profile);
        if (!profileHasScope(profile, "epub.draft")) {
          return failure("permission_denied", "epub diff requires editor profile or higher");
        }
        const draftId = command.args[1];
        if (!draftId) return failure("missing_draft_id", "epub diff requires a draft id");
        const diff = await data.diffEpubDraftWorkspace(draftId, env);
        return success({ diff });
      }
      if (subcommand === "undo") {
        const profile = parseAccessProfile(command.profile);
        if (!profileHasScope(profile, "epub.draft")) {
          return failure("permission_denied", "epub undo requires editor profile or higher");
        }
        const draftId = command.args[1];
        const operationId = command.args[2];
        if (!draftId) return failure("missing_draft_id", "epub undo requires a draft id");
        if (!operationId) {
          return failure("missing_operation_id", "epub undo requires an operation id");
        }
        const undo = await data.undoEpubDraftWorkspace({
          draftId,
          operationId,
          env,
        });
        return success({ undo });
      }
      if (subcommand === "validate") {
        const profile = parseAccessProfile(command.profile);
        if (!profileHasScope(profile, "epub.export")) {
          return failure("permission_denied", "epub validate requires publisher profile or higher");
        }
        const draftId = command.args[1];
        if (!draftId) return failure("missing_draft_id", "epub validate requires a draft id");
        const validation = await data.validateEpubDraftWorkspace(draftId, env);
        return success({ validation });
      }
      if (subcommand === "export") {
        const profile = parseAccessProfile(command.profile);
        if (!profileHasScope(profile, "epub.export")) {
          return failure("permission_denied", "epub export requires publisher profile or higher");
        }
        const draftId = command.args[1];
        const outputPath = getStringOption(command, "output");
        if (!draftId) return failure("missing_draft_id", "epub export requires a draft id");
        if (!outputPath)
          return failure("missing_output_path", "epub export requires --output <path>");
        const exported = await data.exportEpubDraftWorkspace({
          draftId,
          outputPath,
          overwrite: command.options.overwrite === true,
          env,
        });
        return success({ export: exported });
      }
      return failure("unknown_epub_command", `Unknown epub command: ${subcommand ?? ""}`.trim());
    }

    if (command.name === "bookmarks") {
      const data = await getDataApi();
      const subcommand = command.args[0] ?? "list";
      if (subcommand === "list") {
        const bookId = command.args[1];
        if (!bookId) return failure("missing_book_id", "bookmarks list requires a book id");
        return success({ bookmarks: await data.listBookmarks(bookId, env) });
      }
      return failure("unknown_bookmarks_command", `Unknown bookmarks command: ${subcommand}`);
    }

    if (command.name === "skills") {
      const data = await getDataApi();
      const subcommand = command.args[0] ?? "list";
      if (subcommand === "list") {
        return success({ skills: await data.listSkills(env) });
      }
      return failure("unknown_skills_command", `Unknown skills command: ${subcommand}`);
    }

    return failure("unknown_command", `Unknown command: ${command.name}`);
  } catch (error) {
    if (error instanceof InvalidCommandOptionError) {
      return failure(error.code, error.message);
    }
    return failure("command_failed", error instanceof Error ? error.message : String(error));
  }
}

export async function runCommand(argv: string[], env = process.env): Promise<CommandResult> {
  return executeCommand(argv, env);
}
