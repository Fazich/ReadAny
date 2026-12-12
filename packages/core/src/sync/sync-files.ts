/**
 * Sync file operations — sync book files and covers between local and remote.
 *
 * Remote layout (new): /readany/data/books/{sanitized-title}-{book.id}/{sanitized-title}.{ext}
 * Local layout (unchanged): {appData}/books/{book.id}.{ext} + {appData}/covers/{book.id}.{ext}
 *
 * Legacy remote layout (still read for migration + orphan cleanup):
 *   /readany/data/file/{book.id}.{ext}
 *   /readany/data/cover/{book.id}.{ext}
 */

import { getDB } from "../db/database";
import { canonicalBookFilePath } from "./local-book-paths";
import { getSyncAdapter } from "./sync-adapter";
import type { ISyncBackend, RemoteFile } from "./sync-backend";
import {
  type BookRow,
  type BookInfo,
  type RemoteListings,
  type MigrationResult,
  loadRemoteListings,
  saveRemoteFileManifest,
  migrateBookRemoteState,
} from "./sync-file-manifest";
import {
  effectiveConcurrency,
  isAbsoluteOrProtocolPath,
  getExt,
  uploadFileToRemote,
  downloadRemoteFileToPath,
  type FileTask,
  isPositiveFiniteNumber,
  isNonEmptyString,
  hashFileSafe,
  runFileTasks,
} from "./sync-file-transfer";
import {
  buildBookFolderName,
  buildBookRemoteCover,
  buildBookRemoteDir,
  buildBookRemoteFile,
  parseBookFolderName,
  sanitizeBookTitleForFs,
} from "./sync-naming";
import { parallelLimit } from "./sync-transfer";
import {
  REMOTE_BOOKS_ROOT,
  REMOTE_COVERS,
  REMOTE_FILES,
  type SyncProgress,
} from "./sync-types";

export interface SyncFilesOptions {
  forceUploadAll?: boolean;
  forceDownloadAll?: boolean;
  downloadRemoteBooks?: boolean;
  disableUploads?: boolean;
  disableRemoteDeletes?: boolean;
  /** Concurrent transfers per phase (1-6). Default 2; keep low for weak gateways. */
  concurrency?: number;
}

/**
 * Sync book files and covers between local and remote.
 */
export async function syncFiles(
  backend: ISyncBackend,
  onProgress?: (progress: SyncProgress) => void,
  options: SyncFilesOptions = {},
): Promise<{
  filesUploaded: number;
  filesDownloaded: number;
  filesUploadFailed: number;
  filesDownloadFailed: number;
}> {
  const syncFilesStart = Date.now();
  console.log("[Sync] 📁 Starting file sync...");

  const concurrency = effectiveConcurrency(options);
  const uploadConcurrency = concurrency;
  const downloadConcurrency = concurrency;
  const migrationConcurrency = concurrency;
  const remoteCleanupConcurrency = concurrency;

  const adapter = getSyncAdapter();
  const db = await getDB();
  const { setBookSyncStatus } = await import("../db/database");
  const {
    forceUploadAll = false,
    forceDownloadAll = false,
    downloadRemoteBooks = false,
    disableUploads = false,
    disableRemoteDeletes = false,
  } = options;
  let filesUploaded = 0;
  let filesDownloaded = 0;
  let filesUploadFailed = 0;
  let filesDownloadFailed = 0;

  const books = await db.select<BookRow>(
    "SELECT id, file_path, format, file_hash, cover_url, title, sync_status FROM books WHERE deleted_at IS NULL",
    [],
  );

  const appDataDir = await adapter.getAppDataDir();
  const currentBookIds = new Set(books.map((b) => b.id));

  // --- Compute per-book info ---
  const bookInfos: BookInfo[] = books.map((book) => {
    const canonicalFilePath = canonicalBookFilePath(book.id, book.file_path, book.format);
    const fileExt = canonicalFilePath ? getExt(canonicalFilePath) || "epub" : "";
    const coverExt = book.cover_url ? getExt(book.cover_url) || "jpg" : "";
    const localFilePath = canonicalFilePath ? adapter.joinPath(appDataDir, canonicalFilePath) : "";
    const localCoverPath = book.cover_url
      ? isAbsoluteOrProtocolPath(book.cover_url)
        ? book.cover_url
        : adapter.joinPath(appDataDir, book.cover_url)
      : "";
    return {
      book,
      fileExt,
      coverExt,
      localFilePath,
      localCoverPath,
      remoteDir: buildBookRemoteDir(book),
      expectedFolderName: buildBookFolderName(book),
      remoteFilePath: fileExt ? buildBookRemoteFile(book, fileExt) : "",
      remoteCoverPath: coverExt ? buildBookRemoteCover(book, coverExt) : "",
      legacyRemoteFileName: fileExt ? `${book.id}.${fileExt}` : "",
      legacyRemoteCoverName: coverExt ? `${book.id}.${coverExt}` : "",
      hasFile: !!canonicalFilePath,
      hasCover: !!book.cover_url,
    };
  });

  // --- Check local file existence in parallel ---
  const allLocalPaths = bookInfos.flatMap((i) => [
    ...(i.hasFile ? [i.localFilePath] : []),
    ...(i.hasCover ? [i.localCoverPath] : []),
  ]);
  const localExistsResults = await Promise.all(allLocalPaths.map((p) => adapter.fileExists(p)));
  const localExistsMap = new Map<string, boolean>();
  allLocalPaths.forEach((p, i) => localExistsMap.set(p, localExistsResults[i]));
  const localSizeResults = await Promise.all(
    allLocalPaths.map((p) =>
      localExistsMap.get(p) ? adapter.getFileSize(p) : Promise.resolve(null),
    ),
  );
  const localSizeMap = new Map<string, number | null>();
  allLocalPaths.forEach((p, i) => localSizeMap.set(p, localSizeResults[i]));
  const localCoverPaths = bookInfos
    .filter((info) => info.hasCover && (localExistsMap.get(info.localCoverPath) ?? false))
    .map((info) => info.localCoverPath);
  const localCoverHashResults = await Promise.all(localCoverPaths.map((p) => hashFileSafe(p)));
  const localCoverHashMap = new Map<string, string>();
  localCoverPaths.forEach((p, i) => {
    const hash = localCoverHashResults[i];
    if (hash) localCoverHashMap.set(p, hash);
  });

  // --- List remote directories (tolerant of failures) ---
  const listings = await loadRemoteListings(backend, bookInfos, localExistsMap, {
    forceDownloadAll,
    downloadRemoteBooks,
  });

  // --- Phase 1: migrate per-book remote state (folder rename + legacy → new) ---
  console.log(
    `[Sync] Pre-migration: ${listings.bookDirByBookId.size} book dirs on remote, ` +
      `${listings.legacyFileNames.size} legacy files, ${listings.legacyCoverNames.size} legacy covers`,
  );

  const migrationResults = new Map<string, MigrationResult>();
  const remoteFileAtNew = new Map<string, boolean>();
  const remoteCoverAtNew = new Map<string, boolean>();
  const remoteFileSizeAtNew = new Map<string, number>();
  const remoteCoverSizeAtNew = new Map<string, number>();
  const remoteCoverHashAtNew = new Map<string, string>();
  const remoteCoverSourcePathAtNew = new Map<string, string>();
  const migrationTasks = bookInfos.map((info) => async () => {
    const result = await migrateBookRemoteState(backend, info, listings);
    migrationResults.set(info.book.id, result);
    remoteFileAtNew.set(info.book.id, result.fileAtNew);
    remoteCoverAtNew.set(info.book.id, result.coverAtNew);
    if (isPositiveFiniteNumber(result.fileSize)) {
      remoteFileSizeAtNew.set(info.book.id, result.fileSize);
    }
    if (isPositiveFiniteNumber(result.coverSize)) {
      remoteCoverSizeAtNew.set(info.book.id, result.coverSize);
    }
    if (result.coverHash) {
      remoteCoverHashAtNew.set(info.book.id, result.coverHash);
    }
    if (result.coverSourcePath) {
      remoteCoverSourcePathAtNew.set(info.book.id, result.coverSourcePath);
    }
  });
  if (migrationTasks.length > 0) {
    await parallelLimit(migrationTasks, migrationConcurrency);
  }

  // --- Phase 2: build upload/download task lists based on post-migration state ---
  const uploadTasks: FileTask[] = [];
  const downloadTasks: FileTask[] = [];

  for (const info of bookInfos) {
    const { book } = info;
    const migration = migrationResults.get(book.id) ?? { fileAtNew: false, coverAtNew: false };

    // --- Book file ---
    if (info.hasFile && info.fileExt) {
      const localExists = localExistsMap.get(info.localFilePath) ?? false;
      const remoteExists = migration.fileAtNew;

      if (localExists && book.sync_status && book.sync_status !== "local") {
        try {
          await setBookSyncStatus(book.id, "local");
        } catch (e) {
          console.warn(`[Sync] Failed to mark existing local book as local: ${e}`);
        }
      }

      if (!disableUploads && localExists && (forceUploadAll || !remoteExists)) {
        const task = buildUploadFileTask(backend, info);
        const sizeBytes = localSizeMap.get(info.localFilePath) ?? null;
        uploadTasks.push({
          label: task.label,
          sizeBytes,
          run: async (onProgress) => {
            const ok = await task.run(onProgress);
            if (ok) remoteFileAtNew.set(book.id, true);
            if (ok && isPositiveFiniteNumber(sizeBytes))
              remoteFileSizeAtNew.set(book.id, sizeBytes);
            return ok;
          },
        });
      }

      if (remoteExists && (forceDownloadAll || (downloadRemoteBooks && !localExists))) {
        downloadTasks.push({
          ...buildDownloadFileTask(backend, info, setBookSyncStatus),
          sizeBytes: migration.fileSize,
        });
      } else if (!localExists && remoteExists) {
        try {
          await setBookSyncStatus(book.id, "remote");
        } catch (e) {
          console.warn(`[Sync] Failed to mark book as remote: ${e}`);
        }
      } else if (!localExists && !remoteExists) {
        // File is missing locally AND remotely — metadata-only orphan. Don't
        // lie to peers by flipping to "remote"; that's the bug that causes
        // mobile to show a download button for a file that doesn't exist
        // anywhere, leading to 404s. Leave syncStatus alone so the row is
        // visible as broken rather than as "downloadable".
        console.warn(
          `[Sync] Book "${book.title}" (${book.id}) has no file locally or remotely — keeping syncStatus as-is. Likely the local file was removed externally before it could be uploaded.`,
        );
      }
    }

    // --- Cover ---
    if (info.hasCover && info.coverExt) {
      const localExists = localExistsMap.get(info.localCoverPath) ?? false;
      const localSize = localSizeMap.get(info.localCoverPath) ?? null;
      const localHash = localCoverHashMap.get(info.localCoverPath);
      const remoteExists = migration.coverAtNew;
      const remoteSize = migration.coverSize;
      const remoteHash = migration.coverHash;
      const remoteSourcePath = migration.coverSourcePath;
      const coverFileName = info.book.cover_url.split(/[\\/]/).pop() ?? "";
      const isCustomCover = coverFileName.startsWith(`${book.id}-custom-`);
      const coverSourceChanged = isCustomCover && remoteSourcePath !== info.book.cover_url;
      const coverHashChanged =
        isNonEmptyString(localHash) && isNonEmptyString(remoteHash) && localHash !== remoteHash;
      const coverChanged =
        remoteExists &&
        localExists &&
        (coverSourceChanged ||
          coverHashChanged ||
          (isPositiveFiniteNumber(localSize) &&
            isPositiveFiniteNumber(remoteSize) &&
            localSize !== remoteSize) ||
          (isCustomCover &&
            (!isPositiveFiniteNumber(localSize) ||
              !isPositiveFiniteNumber(remoteSize) ||
              !isNonEmptyString(remoteSourcePath))));
      if (isCustomCover) {
        console.log(
          "[Sync] Cover decision",
          JSON.stringify({
            bookId: book.id,
            coverUrl: info.book.cover_url,
            localExists,
            localSize,
            localHash: isNonEmptyString(localHash),
            remoteExists,
            remoteSize,
            remoteHash: isNonEmptyString(remoteHash),
            remoteSourcePath,
            coverSourceChanged,
            coverHashChanged,
            coverChanged,
          }),
        );
      }

      if (!disableUploads && localExists && (forceUploadAll || !remoteExists || coverChanged)) {
        const task = buildUploadCoverTask(backend, info);
        const sizeBytes = localSize;
        uploadTasks.push({
          label: task.label,
          sizeBytes,
          run: async (onProgress) => {
            const ok = await task.run(onProgress);
            if (ok) remoteCoverAtNew.set(book.id, true);
            if (ok && isPositiveFiniteNumber(sizeBytes)) {
              remoteCoverSizeAtNew.set(book.id, sizeBytes);
            }
            if (ok && localHash) {
              remoteCoverHashAtNew.set(book.id, localHash);
            }
            if (ok) {
              remoteCoverSourcePathAtNew.set(book.id, info.book.cover_url);
            }
            return ok;
          },
        });
      }

      if (remoteExists && (forceDownloadAll || !localExists || (disableUploads && coverChanged))) {
        downloadTasks.push({
          ...buildDownloadCoverTask(backend, info),
          sizeBytes: migration.coverSize,
        });
      }
    }
  }

  console.log(
    `[Sync] Task summary: ${bookInfos.length} books, ` +
      `upload: ${uploadTasks.length}, download: ${downloadTasks.length}`,
  );

  if (uploadTasks.length > 0) {
    console.log(
      `[Sync] 📤 Starting upload of ${uploadTasks.length} files (${uploadConcurrency} concurrent)...`,
    );
    const uploadStart = Date.now();
    const uploadResults = await runFileTasks(uploadTasks, "upload", uploadConcurrency, onProgress);
    filesUploaded = uploadResults.filter((r) => r).length;
    filesUploadFailed = uploadResults.length - filesUploaded;
    console.log(
      `[Sync] ✅ Upload completed: ${filesUploaded} succeeded, ${filesUploadFailed} failed in ${Date.now() - uploadStart}ms`,
    );
  }

  if (downloadTasks.length > 0) {
    console.log(
      `[Sync] 📥 Starting download of ${downloadTasks.length} files (${downloadConcurrency} concurrent)...`,
    );
    const downloadStart = Date.now();
    const downloadResults = await runFileTasks(
      downloadTasks,
      "download",
      downloadConcurrency,
      onProgress,
    );
    filesDownloaded = downloadResults.filter((r) => r).length;
    filesDownloadFailed = downloadResults.length - filesDownloaded;
    console.log(
      `[Sync] ✅ Download completed: ${filesDownloaded} succeeded, ${filesDownloadFailed} failed in ${Date.now() - downloadStart}ms`,
    );
  }

  // --- Phase 3: orphan cleanup ---
  if (!disableRemoteDeletes) {
    await cleanupRemoteOrphans(backend, listings, currentBookIds, remoteCleanupConcurrency);
  }
  await cleanupLocalOrphans(adapter, appDataDir, currentBookIds, books);

  await saveRemoteFileManifest(
    backend,
    bookInfos,
    remoteFileAtNew,
    remoteCoverAtNew,
    remoteFileSizeAtNew,
    remoteCoverSizeAtNew,
    remoteCoverHashAtNew,
    remoteCoverSourcePathAtNew,
    listings.manifest,
  );

  console.log(`[Sync] ✅ File sync completed in ${Date.now() - syncFilesStart}ms`);
  return { filesUploaded, filesDownloaded, filesUploadFailed, filesDownloadFailed };
}

function buildUploadFileTask(backend: ISyncBackend, info: BookInfo): FileTask {
  const bookTitle = info.book.title || "未知书籍";
  return {
    label: bookTitle,
    run: async (onProgress) => {
      const taskStart = Date.now();
      try {
        console.log(`[Sync] 📤 Uploading book: ${bookTitle} → ${info.remoteFilePath}`);
        const bytes = await uploadFileToRemote(
          backend,
          info.remoteFilePath,
          info.localFilePath,
          onProgress,
        );
        const size = bytes === null ? "" : ` (${(bytes / 1024 / 1024).toFixed(2)} MB)`;
        console.log(`[Sync] ✓ Uploaded "${bookTitle}"${size} in ${Date.now() - taskStart}ms`);
        return true;
      } catch (e) {
        console.log(`[Sync] ✗ Failed to upload "${bookTitle}": ${e}`);
        return false;
      }
    },
  };
}

function buildDownloadFileTask(
  backend: ISyncBackend,
  info: BookInfo,
  setBookSyncStatus: (id: string, status: "local" | "remote") => Promise<void>,
): FileTask {
  const bookTitle = info.book.title || "未知书籍";
  return {
    label: bookTitle,
    run: async (onProgress) => {
      const taskStart = Date.now();
      try {
        console.log(`[Sync] 📥 Downloading book: ${bookTitle} ← ${info.remoteFilePath}`);
        const bytes = await downloadRemoteFileToPath(
          backend,
          info.remoteFilePath,
          info.localFilePath,
          onProgress,
        );
        await setBookSyncStatus(info.book.id, "local");
        const size = bytes === null ? "" : ` (${(bytes / 1024 / 1024).toFixed(2)} MB)`;
        console.log(`[Sync] ✓ Downloaded "${bookTitle}"${size} in ${Date.now() - taskStart}ms`);
        return true;
      } catch (e) {
        console.log(`[Sync] ✗ Failed to download "${bookTitle}": ${e}`);
        return false;
      }
    },
  };
}

function buildUploadCoverTask(backend: ISyncBackend, info: BookInfo): FileTask {
  const bookTitle = info.book.title || "未知书籍";
  return {
    label: `${bookTitle} cover`,
    run: async (onProgress) => {
      const taskStart = Date.now();
      try {
        console.log(`[Sync] 📤 Uploading cover: ${bookTitle} → ${info.remoteCoverPath}`);
        const bytes = await uploadFileToRemote(
          backend,
          info.remoteCoverPath,
          info.localCoverPath,
          onProgress,
        );
        const size = bytes === null ? "" : ` (${(bytes / 1024).toFixed(2)} KB)`;
        console.log(`[Sync] ✓ Uploaded cover "${bookTitle}"${size} in ${Date.now() - taskStart}ms`);
        return true;
      } catch (e) {
        console.log(`[Sync] ✗ Failed to upload cover "${bookTitle}": ${e}`);
        return false;
      }
    },
  };
}

function buildDownloadCoverTask(backend: ISyncBackend, info: BookInfo): FileTask {
  const bookTitle = info.book.title || "未知书籍";
  return {
    label: `${bookTitle} cover`,
    run: async (onProgress) => {
      const taskStart = Date.now();
      try {
        console.log(`[Sync] 📥 Downloading cover: ${bookTitle} ← ${info.remoteCoverPath}`);
        const bytes = await downloadRemoteFileToPath(
          backend,
          info.remoteCoverPath,
          info.localCoverPath,
          onProgress,
        );
        const size = bytes === null ? "" : ` (${(bytes / 1024).toFixed(2)} KB)`;
        console.log(
          `[Sync] ✓ Downloaded cover "${bookTitle}"${size} in ${Date.now() - taskStart}ms`,
        );
        return true;
      } catch (e) {
        console.log(`[Sync] ✗ Failed to download cover "${bookTitle}": ${e}`);
        return false;
      }
    },
  };
}

async function cleanupRemoteOrphans(
  backend: ISyncBackend,
  listings: RemoteListings,
  currentBookIds: Set<string>,
  concurrency: number,
): Promise<void> {
  const tasks: (() => Promise<boolean>)[] = [];

  // New-layout orphans: per-book folder shaped like {title}-{uuid} whose uuid isn't in DB.
  for (const orphan of listings.orphanBookDirs) {
    if (currentBookIds.has(orphan.bookId)) continue; // shouldn't happen, but guard.
    const dir = `${REMOTE_BOOKS_ROOT}/${orphan.folderName}`;
    tasks.push(async () => {
      try {
        let children: RemoteFile[] = [];
        try {
          children = await backend.listDir(dir);
        } catch {}
        for (const c of children) {
          if (c.isDirectory) continue;
          try {
            await backend.delete(`${dir}/${c.name}`);
          } catch {}
        }
        try {
          await backend.delete(dir);
        } catch {}
        console.log(`[Sync] 🗑️ Deleted remote orphan book folder: ${orphan.folderName}`);
        return true;
      } catch (e) {
        console.warn(`[Sync] Failed to delete remote orphan folder ${orphan.folderName}:`, e);
        return false;
      }
    });
  }

  // Unknown-shape folders under REMOTE_BOOKS_ROOT — leave them alone (could be user-placed content).
  if (listings.unknownBookDirs.length > 0) {
    console.log(
      `[Sync] ⚠️ Skipped ${listings.unknownBookDirs.length} folders under books root with no valid uuid suffix.`,
    );
  }

  // Legacy orphans (file/cover dirs): files for books no longer in DB → delete.
  for (const fileName of listings.legacyFileNames) {
    const bookId = fileName.slice(0, fileName.lastIndexOf(".")) || "";
    if (!bookId || !currentBookIds.has(bookId)) {
      tasks.push(async () => {
        try {
          await backend.delete(`${REMOTE_FILES}/${fileName}`);
          console.log(`[Sync] 🗑️ Deleted legacy orphan file: ${fileName}`);
          return true;
        } catch (e) {
          console.warn(`[Sync] Failed to delete legacy orphan file ${fileName}:`, e);
          return false;
        }
      });
    }
  }

  for (const fileName of listings.legacyCoverNames) {
    const bookId = fileName.slice(0, fileName.lastIndexOf(".")) || "";
    if (!bookId || !currentBookIds.has(bookId)) {
      tasks.push(async () => {
        try {
          await backend.delete(`${REMOTE_COVERS}/${fileName}`);
          console.log(`[Sync] 🗑️ Deleted legacy orphan cover: ${fileName}`);
          return true;
        } catch (e) {
          console.warn(`[Sync] Failed to delete legacy orphan cover ${fileName}:`, e);
          return false;
        }
      });
    }
  }

  if (tasks.length > 0) {
    console.log(`[Sync] 🧹 Cleaning up ${tasks.length} remote orphans...`);
    await parallelLimit(tasks, concurrency);
  }
}

async function cleanupLocalOrphans(
  adapter: ReturnType<typeof getSyncAdapter>,
  appDataDir: string,
  currentBookIds: Set<string>,
  books: BookRow[],
): Promise<void> {
  const tasks: (() => Promise<boolean>)[] = [];
  const [localManagedBookFiles, localManagedCovers] = await Promise.all([
    adapter.listFiles(adapter.joinPath(appDataDir, "books")),
    adapter.listFiles(adapter.joinPath(appDataDir, "covers")),
  ]);

  const idFromLocalName = (name: string): string | null => {
    const dot = name.lastIndexOf(".");
    if (dot <= 0) return null;
    return name.slice(0, dot);
  };
  const currentCoverFileNames = new Set(
    books
      .map((book) => book.cover_url)
      .filter((coverUrl): coverUrl is string => Boolean(coverUrl))
      .filter((coverUrl) => !isAbsoluteOrProtocolPath(coverUrl))
      .map((coverUrl) => coverUrl.split(/[\\/]/).pop())
      .filter((fileName): fileName is string => Boolean(fileName)),
  );

  for (const fileName of localManagedBookFiles) {
    const bookId = idFromLocalName(fileName);
    if (bookId && !currentBookIds.has(bookId)) {
      const localPath = adapter.joinPath(appDataDir, "books", fileName);
      tasks.push(async () => {
        try {
          await adapter.deleteFile(localPath);
          console.log(`[Sync] 🗑️ Deleted local orphan book file: ${fileName}`);
          return true;
        } catch (e) {
          console.warn(`[Sync] Failed to delete local orphan ${fileName}:`, e);
          return false;
        }
      });
    }
  }

  for (const fileName of localManagedCovers) {
    const bookId = idFromLocalName(fileName);
    if (currentCoverFileNames.has(fileName)) continue;
    if (bookId && !currentBookIds.has(bookId)) {
      const localPath = adapter.joinPath(appDataDir, "covers", fileName);
      tasks.push(async () => {
        try {
          await adapter.deleteFile(localPath);
          console.log(`[Sync] 🗑️ Deleted local orphan cover: ${fileName}`);
          return true;
        } catch (e) {
          console.warn(`[Sync] Failed to delete local orphan cover ${fileName}:`, e);
          return false;
        }
      });
    }
  }

  if (tasks.length > 0) {
    console.log(`[Sync] 🧹 Cleaning up ${tasks.length} local orphans...`);
    await parallelLimit(tasks, 5);
  }
}

/**
 * Outcome of an on-demand download.
 *
 * - `"ok"`        — file downloaded and written locally.
 * - `"not-found"` — exhausted every candidate path on the remote; the file
 *                   isn't there. Most likely the desktop never uploaded it
 *                   (e.g. the local copy was missing at push time).
 * - `"error"`     — transient failure (network, permission, disk). Retrying
 *                   later may succeed.
 */
export type DownloadBookOutcome = "ok" | "not-found" | "error";

/**
 * Download a single book file on-demand.
 * Tries the new layout first; falls back to the legacy flat path so devices that have not yet
 * pushed (and therefore not yet migrated) can still serve the book.
 */
export async function downloadBookFile(
  backend: ISyncBackend,
  bookId: string,
  filePath: string,
  onProgress?: (progress: { downloaded: number; total: number }) => void,
): Promise<DownloadBookOutcome> {
  const adapter = getSyncAdapter();
  const { setBookSyncStatus, updateBook } = await import("../db/database");

  try {
    const localRelativePath = canonicalBookFilePath(bookId, filePath);
    const ext = getExt(localRelativePath) || "epub";

    // Resolve book title for new-path computation.
    const db = await getDB();
    const rows = await db.select<{ id: string; title: string }>(
      "SELECT id, title FROM books WHERE id = ?",
      [bookId],
    );
    const book = rows[0] ?? null;

    const newPath = book ? buildBookRemoteFile(book, ext) : "";
    const legacyPath = `${REMOTE_FILES}/${bookId}.${ext}`;

    onProgress?.({ downloaded: 0, total: 100 });

    // Track whether *every* failure we saw was a 404. If so, the remote
    // genuinely doesn't have the file. If at least one attempt failed with
    // some other error, it's an "error" outcome — the caller can retry.
    let sawNon404Error = false;
    const noteFailure = (e: unknown) => {
      const msg = (e as { message?: string })?.message ?? "";
      if (!/404|not found/i.test(msg)) sawNon404Error = true;
    };

    const appDataDir = await adapter.getAppDataDir();
    const localPath = adapter.joinPath(appDataDir, localRelativePath);
    const reportDownloadProgress = (loaded: number, total: number) => {
      if (total > 0) onProgress?.({ downloaded: loaded, total });
    };
    let downloaded = false;
    if (newPath) {
      try {
        await downloadRemoteFileToPath(backend, newPath, localPath, reportDownloadProgress);
        downloaded = true;
        console.log(`[Sync] Downloaded ${newPath} (new layout)`);
      } catch (e) {
        noteFailure(e);
        const msg = (e as { message?: string })?.message ?? "";
        if (!/404|not found/i.test(msg)) {
          console.warn(`[Sync] New-layout fetch failed (${msg}); trying legacy path`);
        }
      }
    }
    if (!downloaded) {
      try {
        await downloadRemoteFileToPath(backend, legacyPath, localPath, reportDownloadProgress);
        downloaded = true;
        console.log(`[Sync] Downloaded ${legacyPath} (legacy layout)`);
      } catch (e) {
        noteFailure(e);
        const msg = (e as { message?: string })?.message ?? "";
        if (!/404|not found/i.test(msg)) {
          console.warn(`[Sync] Legacy fetch failed (${msg}); trying title-based fallback`);
        }
      }
    }
    // Title-based fallback: same book imported separately on each device gets different UUIDs.
    // The DB sync brings both rows over, but the file is only on one id. Match by sanitized title.
    if (!downloaded && book?.title) {
      try {
        const sanitizedTitle = sanitizeBookTitleForFs(book.title);
        const entries = await backend.listDir(REMOTE_BOOKS_ROOT);
        const candidates = entries.filter(
          (e) =>
            e.isDirectory &&
            e.name.startsWith(`${sanitizedTitle}-`) &&
            parseBookFolderName(e.name) !== null,
        );
        for (const folder of candidates) {
          const folderPath = `${REMOTE_BOOKS_ROOT}/${folder.name}`;
          const guess = `${folderPath}/${sanitizedTitle}.${ext}`;
          try {
            await downloadRemoteFileToPath(backend, guess, localPath, reportDownloadProgress);
            downloaded = true;
            console.log(`[Sync] Downloaded via title match: ${guess}`);
            break;
          } catch {
            // Try scanning inside the folder for any file with matching extension
            try {
              const inside = await backend.listDir(folderPath);
              const hit = inside.find(
                (f) => !f.isDirectory && getExt(f.name).toLowerCase() === ext.toLowerCase(),
              );
              if (hit) {
                const hitPath = `${folderPath}/${hit.name}`;
                await downloadRemoteFileToPath(backend, hitPath, localPath, reportDownloadProgress);
                downloaded = true;
                console.log(`[Sync] Downloaded via folder scan: ${hitPath}`);
                break;
              }
            } catch {}
          }
        }
      } catch (e) {
        noteFailure(e);
        console.warn("[Sync] Title-based fallback failed:", e);
      }
    }
    if (!downloaded) {
      console.log(
        `[Sync] Book file not found on remote (new=${newPath}, legacy=${legacyPath}, title=${book?.title ?? "?"})`,
      );
      await setBookSyncStatus(bookId, "remote");
      return sawNon404Error ? "error" : "not-found";
    }

    const localSize = await adapter.getFileSize(localPath);
    if (localSize === 0) {
      console.warn(`[Sync] Downloaded empty book file for ${bookId}; keeping it remote`);
      await setBookSyncStatus(bookId, "remote");
      return "error";
    }

    onProgress?.({ downloaded: 100, total: 100 });
    await updateBook(bookId, { filePath: localRelativePath, syncStatus: "local" });
    console.log(`[Sync] ✓ Book ${bookId} downloaded and marked as local`);
    return "ok";
  } catch (e) {
    console.error(`[Sync] Failed to download book ${bookId}:`, e);
    await setBookSyncStatus(bookId, "remote");
    return "error";
  }
}
