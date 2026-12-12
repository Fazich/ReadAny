import { afterEach, describe, expect, it, vi } from "vitest";
import {
  deserializeEmbedding,
  initDatabase,
  parseJSON,
  resetDBCache,
  resetLocalDBCache,
  serializeEmbedding,
} from "../db-core";

describe("parseJSON", () => {
  it("parses valid JSON string", () => {
    expect(parseJSON('["a","b"]', [])).toEqual(["a", "b"]);
  });

  it("returns fallback for null input", () => {
    expect(parseJSON(null, [])).toEqual([]);
  });

  it("returns fallback for undefined input", () => {
    expect(parseJSON(undefined, "default")).toBe("default");
  });

  it("returns fallback for empty string", () => {
    expect(parseJSON("", { key: "val" })).toEqual({ key: "val" });
  });

  it("returns fallback for invalid JSON", () => {
    expect(parseJSON("{broken", 42)).toBe(42);
  });

  it("parses nested objects", () => {
    const input = '{"a":{"b":1},"c":[2,3]}';
    expect(parseJSON(input, null)).toEqual({ a: { b: 1 }, c: [2, 3] });
  });
});

describe("serializeEmbedding / deserializeEmbedding", () => {
  it("round-trips a float32 array", () => {
    const original = [0.1, 0.2, 0.3, -0.5, 1.0];
    const serialized = serializeEmbedding(original);
    expect(serialized).toBeInstanceOf(Uint8Array);
    expect(serialized!.byteLength).toBe(original.length * 4);

    const deserialized = deserializeEmbedding(serialized);
    expect(deserialized).toBeDefined();
    expect(deserialized!.length).toBe(original.length);
    for (let i = 0; i < original.length; i++) {
      expect(deserialized![i]).toBeCloseTo(original[i], 5);
    }
  });

  it("returns null for undefined embedding", () => {
    expect(serializeEmbedding(undefined)).toBeNull();
  });

  it("returns null for empty embedding", () => {
    expect(serializeEmbedding([])).toBeNull();
  });

  it("returns undefined for null data", () => {
    expect(deserializeEmbedding(null)).toBeUndefined();
  });

  it("returns undefined for undefined data", () => {
    expect(deserializeEmbedding(undefined)).toBeUndefined();
  });

  it("returns undefined for empty Uint8Array", () => {
    expect(deserializeEmbedding(new Uint8Array(0))).toBeUndefined();
  });

  it("handles single-element embedding", () => {
    const original = [3.14];
    const serialized = serializeEmbedding(original);
    const deserialized = deserializeEmbedding(serialized);
    expect(deserialized!.length).toBe(1);
    expect(deserialized![0]).toBeCloseTo(3.14, 5);
  });

  it("handles large embedding", () => {
    const original = Array.from({ length: 384 }, (_, i) => Math.sin(i * 0.01));
    const serialized = serializeEmbedding(original);
    const deserialized = deserializeEmbedding(serialized);
    expect(deserialized!.length).toBe(384);
    for (let i = 0; i < 10; i++) {
      expect(deserialized![i]).toBeCloseTo(original[i], 5);
    }
  });
});

const execute = vi.fn<(sql: string) => Promise<void>>();
vi.mock("../../services/platform", () => ({
  getPlatformService: () => ({ isDesktop: false, loadDatabase: async () => ({ execute }) }),
}));

describe("initDatabase migrations", () => {
  afterEach(() => {
    resetDBCache();
    resetLocalDBCache();
    execute.mockReset();
  });

  it("continues in order after an existing column and runs dependent backfills", async () => {
    execute.mockImplementation(async (sql) => {
      if (sql === "ALTER TABLE books ADD COLUMN sync_version INTEGER DEFAULT 0") {
        throw new Error("duplicate column");
      }
    });
    await initDatabase();
    const statements = execute.mock.calls.map(([sql]) => sql.trim());
    const start = statements.findIndex(
      (sql) => sql.startsWith("CREATE TABLE IF NOT EXISTS sync_metadata"),
    );
    expect(statements.slice(start + 1, start + 5)).toEqual([
      "ALTER TABLE books ADD COLUMN sync_version INTEGER DEFAULT 0",
      "ALTER TABLE books ADD COLUMN last_modified_by TEXT",
      "ALTER TABLE highlights ADD COLUMN sync_version INTEGER DEFAULT 0",
      "ALTER TABLE highlights ADD COLUMN last_modified_by TEXT",
    ]);
    expect(statements).toContain(
      "UPDATE book_tags SET id = book_id || '-' || tag_id WHERE id IS NULL",
    );
    expect(statements).toContain(
      "UPDATE reading_sessions SET updated_at = started_at WHERE updated_at = 0",
    );
  });

  it("propagates table creation failures", async () => {
    execute.mockImplementation(async (sql) => {
      if (sql.includes("CREATE TABLE IF NOT EXISTS sync_tombstones")) throw new Error("disk full");
    });
    await expect(initDatabase()).rejects.toThrow("disk full");
    expect(execute).not.toHaveBeenCalledWith(
      expect.stringContaining("CREATE TABLE IF NOT EXISTS sync_metadata"),
    );
  });

  it("skips each backfill when its ALTER fails and still finishes migration", async () => {
    execute.mockImplementation(async (sql) => {
      if (
        sql === "ALTER TABLE book_tags ADD COLUMN id TEXT" ||
        sql.startsWith("ALTER TABLE reading_sessions ADD COLUMN updated_at ")
      ) {
        throw new Error("duplicate column");
      }
    });
    await initDatabase();
    expect(execute).toHaveBeenCalledWith("ALTER TABLE book_tags ADD COLUMN id TEXT");
    expect(execute).toHaveBeenCalledWith(
      expect.stringContaining("ALTER TABLE reading_sessions ADD COLUMN updated_at"),
    );
    expect(execute).not.toHaveBeenCalledWith(expect.stringContaining("UPDATE book_tags SET id"));
    expect(execute).not.toHaveBeenCalledWith(
      expect.stringContaining("UPDATE reading_sessions SET updated_at"),
    );
    expect(execute).toHaveBeenCalledWith(
      expect.stringContaining("CREATE TABLE IF NOT EXISTS feedback"),
    );
  });
});
