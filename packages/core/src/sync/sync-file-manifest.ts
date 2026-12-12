import type { ISyncBackend, RemoteFile } from "./sync-backend";
import { getExt, isPositiveFiniteNumber } from "./sync-file-transfer";
import type { SyncFilesOptions } from "./sync-files";
import {
  buildBookRemoteCover,
  buildBookRemoteFile,
  isCoverFileName,
  parseBookFolderName,
  sanitizeBookTitleForFs,
} from "./sync-naming";
import {
  REMOTE_BOOKS_ROOT,
  REMOTE_COVERS,
  REMOTE_FILES,
  REMOTE_FILE_MANIFEST,
} from "./sync-types";

export type BookRow = {
  id: string;
  file_path: string;
  format: string;
  file_hash: string;
  cover_url: string;
  title: string;
  sync_status: string;
};

export type BookInfo = {
  book: BookRow;
  fileExt: string;
  coverExt: string;
  localFilePath: string;
  localCoverPath: string;
  remoteDir: string;
  expectedFolderName: string;
  remoteFilePath: string; // {books root}/{folder}/{title}.{file ext}
  remoteCoverPath: string; // {books root}/{folder}/{title}.{cover ext}
  legacyRemoteFileName: string; // {id}.{file ext}, lives in REMOTE_FILES
  legacyRemoteCoverName: string; // {id}.{cover ext}, lives in REMOTE_COVERS
  hasFile: boolean;
  hasCover: boolean;
};

export type RemoteListings = {
  source: "manifest" | "scan";
  manifest: RemoteFileManifest | null;
  bookDirByBookId: Map<string, string>; // book.id -> existing folder name on remote
  filePathByBookId: Map<string, string>;
  coverPathByBookId: Map<string, string>;
  fileSizeByBookId: Map<string, number>;
  coverSizeByBookId: Map<string, number>;
  legacyFileNames: Set<string>; // names inside REMOTE_FILES
  legacyCoverNames: Set<string>; // names inside REMOTE_COVERS
  legacyFileSizeByName: Map<string, number>;
  legacyCoverSizeByName: Map<string, number>;
  coverHashByBookId: Map<string, string>;
  coverSourcePathByBookId: Map<string, string>;
  /** Folders under REMOTE_BOOKS_ROOT shaped like {title}-{uuid} whose uuid is not in the DB. */
  orphanBookDirs: { folderName: string; bookId: string }[];
  /** Folders under REMOTE_BOOKS_ROOT with no valid uuid suffix and not matched to any book. */
  unknownBookDirs: { folderName: string }[];
};

export type MigrationResult = {
  fileAtNew: boolean;
  coverAtNew: boolean;
  fileSize?: number;
  coverSize?: number;
  coverHash?: string;
  coverSourcePath?: string;
};

type RemoteFileManifestEntry = {
  folderName: string;
  filePath?: string;
  coverPath?: string;
  fileSize?: number;
  coverSize?: number;
  coverHash?: string;
  coverSourcePath?: string;
  updatedAt?: number;
};

type RemoteFileManifest = {
  version: 1;
  generatedAt: number;
  books: Record<string, RemoteFileManifestEntry>;
};

export async function loadRemoteListings(
  backend: ISyncBackend,
  bookInfos: BookInfo[],
  localExistsMap: Map<string, boolean>,
  options: Pick<SyncFilesOptions, "forceDownloadAll" | "downloadRemoteBooks">,
): Promise<RemoteListings> {
  const currentBookIds = new Set(bookInfos.map((i) => i.book.id));
  const manifest = await loadRemoteFileManifest(backend);
  if (manifest && canUseRemoteFileManifest(manifest, bookInfos, localExistsMap, options)) {
    console.log(
      `[Sync] Using remote file manifest with ${Object.keys(manifest.books).length} entries`,
    );
    return buildListingsFromManifest(manifest, currentBookIds);
  }

  const settled = await Promise.allSettled([
    backend.listDir(REMOTE_BOOKS_ROOT),
    backend.listDir(REMOTE_FILES),
    backend.listDir(REMOTE_COVERS),
  ]);

  const bookDirs: RemoteFile[] = settled[0].status === "fulfilled" ? settled[0].value : [];
  const legacyFiles: RemoteFile[] = settled[1].status === "fulfilled" ? settled[1].value : [];
  const legacyCovers: RemoteFile[] = settled[2].status === "fulfilled" ? settled[2].value : [];

  for (let i = 0; i < settled.length; i++) {
    if (settled[i].status === "rejected") {
      const dirs = [REMOTE_BOOKS_ROOT, REMOTE_FILES, REMOTE_COVERS];
      console.warn(
        `[Sync] Failed to list remote dir ${dirs[i]}, assuming empty:`,
        (settled[i] as PromiseRejectedResult).reason,
      );
    }
  }

  const allDirNames = bookDirs.filter((e) => e.isDirectory).map((e) => e.name);

  // Match folders to known book ids by `endsWith(-{id})`. This works for any id format,
  // including non-UUID ids that may appear during development or in tests.
  const bookDirByBookId = new Map<string, string>();
  const matched = new Set<string>();
  for (const id of currentBookIds) {
    const suffix = `-${id}`;
    const match = allDirNames.find((name) => name.endsWith(suffix) && !matched.has(name));
    if (match) {
      bookDirByBookId.set(id, match);
      matched.add(match);
    }
  }
  const fileSizeByBookId = new Map<string, number>();
  const coverSizeByBookId = new Map<string, number>();
  const coverHashByBookId = new Map<string, string>();
  const coverSourcePathByBookId = new Map<string, string>();

  const orphanBookDirs: { folderName: string; bookId: string }[] = [];
  const unknownBookDirs: { folderName: string }[] = [];
  for (const name of allDirNames) {
    if (matched.has(name)) continue;
    const parsedId = parseBookFolderName(name);
    if (parsedId) {
      orphanBookDirs.push({ folderName: name, bookId: parsedId });
    } else {
      unknownBookDirs.push({ folderName: name });
    }
  }

  return {
    source: "scan",
    manifest,
    bookDirByBookId,
    filePathByBookId: new Map(),
    coverPathByBookId: new Map(),
    fileSizeByBookId,
    coverSizeByBookId,
    legacyFileNames: new Set(legacyFiles.filter((f) => !f.isDirectory).map((f) => f.name)),
    legacyCoverNames: new Set(legacyCovers.filter((f) => !f.isDirectory).map((f) => f.name)),
    legacyFileSizeByName: new Map(
      legacyFiles
        .filter((f) => !f.isDirectory && isPositiveFiniteNumber(f.size))
        .map((f) => [f.name, f.size]),
    ),
    legacyCoverSizeByName: new Map(
      legacyCovers
        .filter((f) => !f.isDirectory && isPositiveFiniteNumber(f.size))
        .map((f) => [f.name, f.size]),
    ),
    coverHashByBookId,
    coverSourcePathByBookId,
    orphanBookDirs,
    unknownBookDirs,
  };
}

async function loadRemoteFileManifest(backend: ISyncBackend): Promise<RemoteFileManifest | null> {
  try {
    const manifest = await backend.getJSON<RemoteFileManifest>(REMOTE_FILE_MANIFEST);
    if (
      !manifest ||
      manifest.version !== 1 ||
      !manifest.books ||
      typeof manifest.books !== "object"
    ) {
      return null;
    }
    return manifest;
  } catch (e) {
    console.warn("[Sync] Failed to load remote file manifest; falling back to directory scan:", e);
    return null;
  }
}

function canUseRemoteFileManifest(
  manifest: RemoteFileManifest,
  bookInfos: BookInfo[],
  localExistsMap: Map<string, boolean>,
  options: Pick<SyncFilesOptions, "forceDownloadAll" | "downloadRemoteBooks">,
): boolean {
  for (const info of bookInfos) {
    const entry = manifest.books[info.book.id];
    const localFileExists = localExistsMap.get(info.localFilePath) ?? false;
    const localCoverExists = localExistsMap.get(info.localCoverPath) ?? false;
    const needsRemoteBook =
      info.hasFile &&
      (options.forceDownloadAll || (options.downloadRemoteBooks && !localFileExists));
    const needsRemoteCover = info.hasCover && (options.forceDownloadAll || !localCoverExists);

    if (!entry && (needsRemoteBook || needsRemoteCover)) return false;
    if (entry && needsRemoteBook && !entry.filePath) return false;
    if (entry && needsRemoteCover && !entry.coverPath) return false;
  }
  return true;
}

function buildListingsFromManifest(
  manifest: RemoteFileManifest,
  currentBookIds: Set<string>,
): RemoteListings {
  const bookDirByBookId = new Map<string, string>();
  const filePathByBookId = new Map<string, string>();
  const coverPathByBookId = new Map<string, string>();
  const fileSizeByBookId = new Map<string, number>();
  const coverSizeByBookId = new Map<string, number>();
  const coverHashByBookId = new Map<string, string>();
  const coverSourcePathByBookId = new Map<string, string>();

  for (const [bookId, entry] of Object.entries(manifest.books)) {
    if (!currentBookIds.has(bookId)) continue;
    bookDirByBookId.set(bookId, entry.folderName);
    if (entry.filePath) filePathByBookId.set(bookId, entry.filePath);
    if (entry.coverPath) coverPathByBookId.set(bookId, entry.coverPath);
    if (isPositiveFiniteNumber(entry.fileSize)) fileSizeByBookId.set(bookId, entry.fileSize);
    if (isPositiveFiniteNumber(entry.coverSize)) coverSizeByBookId.set(bookId, entry.coverSize);
    if (entry.coverHash) coverHashByBookId.set(bookId, entry.coverHash);
    if (entry.coverSourcePath) coverSourcePathByBookId.set(bookId, entry.coverSourcePath);
  }

  return {
    source: "manifest",
    manifest,
    bookDirByBookId,
    filePathByBookId,
    coverPathByBookId,
    fileSizeByBookId,
    coverSizeByBookId,
    legacyFileNames: new Set(),
    legacyCoverNames: new Set(),
    legacyFileSizeByName: new Map(),
    legacyCoverSizeByName: new Map(),
    coverHashByBookId,
    coverSourcePathByBookId,
    orphanBookDirs: [],
    unknownBookDirs: [],
  };
}

export async function saveRemoteFileManifest(
  backend: ISyncBackend,
  bookInfos: BookInfo[],
  remoteFileAtNew: Map<string, boolean>,
  remoteCoverAtNew: Map<string, boolean>,
  remoteFileSizeAtNew: Map<string, number>,
  remoteCoverSizeAtNew: Map<string, number>,
  remoteCoverHashAtNew: Map<string, string>,
  remoteCoverSourcePathAtNew: Map<string, string>,
  previousManifest: RemoteFileManifest | null,
): Promise<void> {
  const books: RemoteFileManifest["books"] = {};
  for (const info of bookInfos) {
    const hasRemoteFile = remoteFileAtNew.get(info.book.id) ?? false;
    const hasRemoteCover = remoteCoverAtNew.get(info.book.id) ?? false;
    if (!hasRemoteFile && !hasRemoteCover) continue;
    books[info.book.id] = {
      folderName: info.expectedFolderName,
      ...(hasRemoteFile ? { filePath: info.remoteFilePath } : {}),
      ...(hasRemoteCover ? { coverPath: info.remoteCoverPath } : {}),
      ...(hasRemoteFile && remoteFileSizeAtNew.has(info.book.id)
        ? { fileSize: remoteFileSizeAtNew.get(info.book.id) }
        : {}),
      ...(hasRemoteCover && remoteCoverSizeAtNew.has(info.book.id)
        ? { coverSize: remoteCoverSizeAtNew.get(info.book.id) }
        : {}),
      ...(hasRemoteCover && remoteCoverHashAtNew.has(info.book.id)
        ? { coverHash: remoteCoverHashAtNew.get(info.book.id) }
        : {}),
      ...(hasRemoteCover && remoteCoverSourcePathAtNew.has(info.book.id)
        ? { coverSourcePath: remoteCoverSourcePathAtNew.get(info.book.id) }
        : {}),
      updatedAt: Date.now(),
    };
  }

  if (manifestBooksEqual(previousManifest?.books ?? {}, books)) {
    return;
  }

  if (!previousManifest && Object.keys(books).length === 0) {
    return;
  }

  try {
    await backend.putJSON<RemoteFileManifest>(REMOTE_FILE_MANIFEST, {
      version: 1,
      generatedAt: Date.now(),
      books,
    });
  } catch (e) {
    console.warn("[Sync] Failed to save remote file manifest:", e);
  }
}

function manifestBooksEqual(
  previous: RemoteFileManifest["books"],
  next: RemoteFileManifest["books"],
): boolean {
  const previousIds = Object.keys(previous).sort();
  const nextIds = Object.keys(next).sort();
  if (previousIds.length !== nextIds.length) return false;

  for (let i = 0; i < previousIds.length; i++) {
    const id = previousIds[i];
    if (id !== nextIds[i]) return false;

    const previousEntry = previous[id];
    const nextEntry = next[id];
    if (
      previousEntry.folderName !== nextEntry.folderName ||
      previousEntry.filePath !== nextEntry.filePath ||
      previousEntry.coverPath !== nextEntry.coverPath ||
      previousEntry.fileSize !== nextEntry.fileSize ||
      previousEntry.coverSize !== nextEntry.coverSize ||
      previousEntry.coverHash !== nextEntry.coverHash ||
      previousEntry.coverSourcePath !== nextEntry.coverSourcePath
    ) {
      return false;
    }
  }

  return true;
}

/**
 * Bring the remote state for one book up to the current layout:
 *   - If a folder exists under a stale name (title changed) → rename folder contents.
 *   - If only legacy `/file/{id}.ext` / `/cover/{id}.ext` exist → move them into the per-book folder.
 *   - Otherwise inspect the existing folder to confirm what is already at the expected new path.
 *
 * Returns whether file/cover are now present at their *new* canonical paths.
 */
export async function migrateBookRemoteState(
  backend: ISyncBackend,
  info: BookInfo,
  listings: RemoteListings,
): Promise<MigrationResult> {
  const { book } = info;
  const existingFolderName = listings.bookDirByBookId.get(book.id);
  let fileAtNew = false;
  let coverAtNew = false;
  let fileSize = listings.fileSizeByBookId.get(book.id);
  let coverSize = listings.coverSizeByBookId.get(book.id);
  const coverHash = listings.coverHashByBookId.get(book.id);
  const coverSourcePath = listings.coverSourcePathByBookId.get(book.id);

  if (existingFolderName) {
    if (existingFolderName !== info.expectedFolderName) {
      // Title changed (or sanitized form changed): rename folder by moving every child.
      const oldDir = `${REMOTE_BOOKS_ROOT}/${existingFolderName}`;
      let oldFiles: RemoteFile[] = [];
      try {
        oldFiles = await backend.listDir(oldDir);
      } catch (e) {
        console.warn(`[Sync] Failed to list old book folder ${oldDir}:`, e);
      }
      for (const f of oldFiles) {
        if (f.isDirectory) continue;
        const ext = getExt(f.name);
        if (!ext) continue;
        const cover = isCoverFileName(f.name);
        const target = cover ? buildBookRemoteCover(book, ext) : buildBookRemoteFile(book, ext);
        try {
          await backend.move(`${oldDir}/${f.name}`, target);
          if (cover) {
            coverAtNew = true;
            if (isPositiveFiniteNumber(f.size)) coverSize = f.size;
          } else {
            fileAtNew = true;
            if (isPositiveFiniteNumber(f.size)) fileSize = f.size;
          }
        } catch (e) {
          console.warn(`[Sync] Folder-rename MOVE failed for ${book.id} (${f.name}):`, e);
          if (await backend.exists(target)) {
            try {
              await backend.delete(`${oldDir}/${f.name}`);
            } catch {}
            if (cover) {
              coverAtNew = true;
              if (isPositiveFiniteNumber(f.size)) coverSize = f.size;
            } else {
              fileAtNew = true;
              if (isPositiveFiniteNumber(f.size)) fileSize = f.size;
            }
          }
        }
      }
      try {
        await backend.delete(oldDir);
      } catch {}
      // Update in-memory map so orphan cleanup downstream doesn't see this as unknown.
      listings.bookDirByBookId.delete(book.id);
      listings.bookDirByBookId.set(book.id, info.expectedFolderName);
    } else {
      if (listings.source === "manifest") {
        fileAtNew = listings.filePathByBookId.get(book.id) === info.remoteFilePath;
        coverAtNew = listings.coverPathByBookId.get(book.id) === info.remoteCoverPath;
        return { fileAtNew, coverAtNew, fileSize, coverSize, coverHash, coverSourcePath };
      }

      // Folder name matches. Peek inside to verify which files are present.
      const dir = `${REMOTE_BOOKS_ROOT}/${existingFolderName}`;
      let current: RemoteFile[] = [];
      try {
        current = await backend.listDir(dir);
      } catch (e) {
        console.warn(`[Sync] Failed to list book folder ${dir}:`, e);
      }
      const sanitized = sanitizeBookTitleForFs(book.title);
      const expectedFileName = info.fileExt ? `${sanitized}.${info.fileExt}` : "";
      const expectedCoverName = info.coverExt ? `${sanitized}.${info.coverExt}` : "";
      for (const f of current) {
        if (f.isDirectory) continue;
        if (expectedFileName && f.name === expectedFileName) {
          fileAtNew = true;
          if (isPositiveFiniteNumber(f.size)) fileSize = f.size;
        }
        if (expectedCoverName && f.name === expectedCoverName) {
          coverAtNew = true;
          if (isPositiveFiniteNumber(f.size)) coverSize = f.size;
        }
      }
    }
  }

  // Migrate legacy file → new path if needed.
  if (!fileAtNew && info.fileExt && listings.legacyFileNames.has(info.legacyRemoteFileName)) {
    const legacy = `${REMOTE_FILES}/${info.legacyRemoteFileName}`;
    try {
      await backend.move(legacy, info.remoteFilePath);
      fileAtNew = true;
      fileSize = listings.legacyFileSizeByName.get(info.legacyRemoteFileName) ?? fileSize;
      console.log(`[Sync] 🔁 Migrated legacy file → ${info.remoteFilePath}`);
    } catch (e) {
      console.warn(`[Sync] Legacy file MOVE failed for ${book.id}:`, e);
      if (await backend.exists(info.remoteFilePath)) {
        try {
          await backend.delete(legacy);
          fileAtNew = true;
          fileSize = listings.legacyFileSizeByName.get(info.legacyRemoteFileName) ?? fileSize;
          console.log(`[Sync] 🧹 Deleted redundant legacy file ${info.legacyRemoteFileName}`);
        } catch {}
      }
    }
  }

  if (!coverAtNew && info.coverExt && listings.legacyCoverNames.has(info.legacyRemoteCoverName)) {
    const legacy = `${REMOTE_COVERS}/${info.legacyRemoteCoverName}`;
    try {
      await backend.move(legacy, info.remoteCoverPath);
      coverAtNew = true;
      coverSize = listings.legacyCoverSizeByName.get(info.legacyRemoteCoverName) ?? coverSize;
      console.log(`[Sync] 🔁 Migrated legacy cover → ${info.remoteCoverPath}`);
    } catch (e) {
      console.warn(`[Sync] Legacy cover MOVE failed for ${book.id}:`, e);
      if (await backend.exists(info.remoteCoverPath)) {
        try {
          await backend.delete(legacy);
          coverAtNew = true;
          coverSize = listings.legacyCoverSizeByName.get(info.legacyRemoteCoverName) ?? coverSize;
          console.log(`[Sync] 🧹 Deleted redundant legacy cover ${info.legacyRemoteCoverName}`);
        } catch {}
      }
    }
  }

  return { fileAtNew, coverAtNew, fileSize, coverSize, coverHash, coverSourcePath };
}
