import { getSyncAdapter } from "./sync-adapter";
import { DEFAULT_SYNC_CONFIG, type ISyncBackend } from "./sync-backend";
import type { SyncFilesOptions } from "./sync-files";
import { parallelLimit } from "./sync-transfer";
import type { SyncProgress } from "./sync-types";

/**
 * Chunk progress from concurrent transfers arrives far more often than the UI
 * needs to repaint. Emitting every chunk floods the renderer main thread with
 * store updates + React re-renders and freezes the whole app while transfers
 * run, so per-task chunk progress is throttled to this interval (task start
 * and completion still always emit).
 */
const PROGRESS_EMIT_MIN_INTERVAL_MS = 300;

/**
 * Per-phase parallelism for remote file ops. Tuned conservatively to avoid
 * triggering 401-throttle responses on consumer WebDAV providers (Jianguoyun,
 * some NAS) that reject under burst load. See issue #195. Pair with the
 * WebDavClient retry-on-transient-401 in webdav-client.ts.
 */
export function effectiveConcurrency(options: SyncFilesOptions): number {
  const value = Math.round(options.concurrency ?? DEFAULT_SYNC_CONFIG.concurrency);
  return Math.max(1, Math.min(6, Number.isFinite(value) ? value : 2));
}

export function isAbsoluteOrProtocolPath(path: string): boolean {
  return (
    path.startsWith("/") ||
    /^[A-Za-z]:[\\/]/.test(path) ||
    path.startsWith("\\\\") ||
    /^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(path)
  );
}

function getDirName(path: string): string {
  const separatorIndex = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return separatorIndex > 0 ? path.substring(0, separatorIndex) : "";
}

export function getExt(name: string): string {
  const idx = name.lastIndexOf(".");
  return idx >= 0 ? name.slice(idx + 1) : "";
}

function isDirectFileTransferUnsupported(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /does not support direct file|Platform does not support direct file/i.test(message);
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(2)} KB`;
  return `${bytes} B`;
}

async function makeTempTransferPath(finalPath: string): Promise<string> {
  const adapter = getSyncAdapter();
  const tempDir = await adapter.getTempDir();
  await adapter.ensureDir(tempDir);
  const ext = getExt(finalPath) || "tmp";
  return adapter.joinPath(
    tempDir,
    `readany-transfer-${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`,
  );
}

export async function uploadFileToRemote(
  backend: ISyncBackend,
  remotePath: string,
  localPath: string,
  onProgress?: (loaded: number, total: number) => void,
): Promise<number | null> {
  const adapter = getSyncAdapter();
  if (backend.putFile) {
    try {
      await backend.putFile(remotePath, localPath, onProgress);
      return null;
    } catch (e) {
      if (!isDirectFileTransferUnsupported(e)) throw e;
      console.warn(
        `[Sync] Direct upload unsupported for ${remotePath}; falling back to buffered upload`,
      );
    }
  }

  if (adapter.maxBufferedTransferBytes != null) {
    const fileSize = await adapter.getFileSize(localPath);
    if (fileSize != null && fileSize > adapter.maxBufferedTransferBytes) {
      throw new Error(
        `Buffered upload would exceed platform memory limit for ${remotePath}: ${formatBytes(fileSize)} > ${formatBytes(adapter.maxBufferedTransferBytes)}`,
      );
    }
  }

  const data = await adapter.readFileBytes(localPath);
  onProgress?.(0, data.length);
  await backend.put(remotePath, data);
  onProgress?.(data.length, data.length);
  return data.length;
}

export async function downloadRemoteFileToPath(
  backend: ISyncBackend,
  remotePath: string,
  localPath: string,
  onProgress?: (loaded: number, total: number) => void,
): Promise<number | null> {
  const adapter = getSyncAdapter();

  if (backend.getFileToPath) {
    const tempPath = await makeTempTransferPath(localPath);
    try {
      await backend.getFileToPath(remotePath, tempPath, onProgress);
      const dir = getDirName(localPath);
      if (dir) await adapter.ensureDir(dir);
      await adapter.copyFile(tempPath, localPath);
      return null;
    } catch (e) {
      if (!isDirectFileTransferUnsupported(e)) throw e;
      console.warn(
        `[Sync] Direct download unsupported for ${remotePath}; falling back to buffered download`,
      );
    } finally {
      try {
        await adapter.deleteFile(tempPath);
      } catch {}
    }
  }

  const data = backend.getWithProgress
    ? await backend.getWithProgress(remotePath, onProgress)
    : await backend.get(remotePath);
  const dir = getDirName(localPath);
  if (dir) await adapter.ensureDir(dir);
  await adapter.writeFileBytes(localPath, data);
  onProgress?.(data.length, data.length);
  return data.length;
}

export type FileTask = {
  label: string;
  sizeBytes?: number | null;
  run: (onProgress?: (loaded: number, total: number) => void) => Promise<boolean>;
};

export function isPositiveFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

export function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

export async function hashFileSafe(filePath: string): Promise<string | null> {
  const adapter = getSyncAdapter();
  try {
    const hash = await adapter.hashFile(filePath);
    return hash || null;
  } catch (e) {
    console.warn(`[Sync] Failed to hash file ${filePath}:`, e);
    return null;
  }
}

export async function runFileTasks(
  tasks: FileTask[],
  operation: "upload" | "download",
  concurrency: number,
  onProgress?: (progress: SyncProgress) => void,
): Promise<boolean[]> {
  let completed = 0;
  const total = tasks.length;
  const operationLabel = operation === "upload" ? "Uploading" : "Downloading";
  const taskLoadedBytes = new Map<number, number>();
  const taskTotalBytes = new Map<number, number>();
  for (let i = 0; i < tasks.length; i++) {
    const size = tasks[i].sizeBytes;
    if (isPositiveFiniteNumber(size)) {
      taskTotalBytes.set(i, size);
      taskLoadedBytes.set(i, 0);
    }
  }

  const getTotalTransferBytes = () => {
    if (taskTotalBytes.size !== tasks.length) return undefined;
    const totalBytes = Array.from(taskTotalBytes.values()).reduce((sum, bytes) => sum + bytes, 0);
    return totalBytes > 0 ? totalBytes : undefined;
  };

  const getTotalCurrentBytes = () =>
    Array.from(taskLoadedBytes.values()).reduce((sum, bytes) => sum + bytes, 0);

  const tasksWithProgress = tasks.map((task, index) => async () => {
    const fileNumber = index + 1;
    const emitProgress = (currentBytes?: number, totalBytes?: number) => {
      if (isPositiveFiniteNumber(totalBytes)) {
        taskTotalBytes.set(index, totalBytes);
      }
      if (currentBytes !== undefined) {
        const knownTotal = taskTotalBytes.get(index);
        const boundedBytes = knownTotal
          ? Math.max(0, Math.min(currentBytes, knownTotal))
          : Math.max(0, currentBytes);
        taskLoadedBytes.set(index, boundedBytes);
      }
      const totalTransferBytes = getTotalTransferBytes();
      onProgress?.({
        phase: "files",
        operation,
        currentFile: task.label,
        completedFiles: completed,
        totalFiles: total,
        ...(currentBytes !== undefined ? { currentBytes } : {}),
        ...(totalBytes !== undefined ? { totalBytes } : {}),
        ...(taskLoadedBytes.size > 0 ? { totalCurrentBytes: getTotalCurrentBytes() } : {}),
        ...(totalTransferBytes !== undefined ? { totalTransferBytes } : {}),
        message: `${operationLabel} file ${fileNumber}/${total}...`,
      });
    };

    let lastChunkEmitAt = 0;

    emitProgress();
    const result = await task.run((loaded, taskTotal) => {
      if (taskTotal <= 0) return;
      const now = Date.now();
      if (now - lastChunkEmitAt < PROGRESS_EMIT_MIN_INTERVAL_MS) return;
      lastChunkEmitAt = now;
      emitProgress(loaded, taskTotal);
    });
    completed++;
    const finalTotal =
      taskTotalBytes.get(index) ??
      (isPositiveFiniteNumber(task.sizeBytes) ? task.sizeBytes : undefined);
    if (result && finalTotal) {
      taskTotalBytes.set(index, finalTotal);
      taskLoadedBytes.set(index, finalTotal);
    }
    const totalTransferBytes = getTotalTransferBytes();
    onProgress?.({
      phase: "files",
      operation,
      currentFile: task.label,
      completedFiles: completed,
      totalFiles: total,
      ...(finalTotal !== undefined ? { currentBytes: finalTotal, totalBytes: finalTotal } : {}),
      ...(taskLoadedBytes.size > 0 ? { totalCurrentBytes: getTotalCurrentBytes() } : {}),
      ...(totalTransferBytes !== undefined ? { totalTransferBytes } : {}),
      message: `${operationLabel} file ${Math.min(completed + 1, total)}/${total}...`,
    });
    return result;
  });

  return parallelLimit(tasksWithProgress, concurrency);
}
