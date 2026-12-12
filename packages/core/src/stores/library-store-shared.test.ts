import { beforeEach, expect, it, vi } from "vitest";
import { createStore } from "zustand/vanilla";
import * as db from "../db/database";
import type { Book, BookGroup } from "../types";
import {
  INITIAL_SHARED_LIBRARY_STATE,
  type LibraryPersistAdapter,
  type SharedLibraryActions,
  type SharedLibraryState,
  createSharedLibraryActions,
  keepActiveGroupId,
} from "./library-store-shared";

vi.mock("../db/database", () => ({
  initDatabase: vi.fn(),
  getBooks: vi.fn(),
  getGroups: vi.fn(),
  insertGroup: vi.fn(),
  updateGroup: vi.fn(async () => {}),
  deleteGroup: vi.fn(async () => {}),
  updateBook: vi.fn(async () => {}),
}));

beforeEach(() => vi.clearAllMocks());

const group: BookGroup = { id: "g", name: "A", sortOrder: 0, createdAt: 1, updatedAt: 1 };

function book(id: string, tags: string[] = []): Book {
  return {
    id,
    tags,
    filePath: id,
    format: "epub",
    meta: { title: id, author: "" },
    addedAt: 1,
    updatedAt: 1,
    progress: 0,
    isVectorized: false,
    vectorizeProgress: 0,
    syncStatus: "local",
  };
}

function library(overrides: Partial<LibraryPersistAdapter> = {}) {
  const debouncedSave = vi.fn();
  const store = createStore<SharedLibraryState & SharedLibraryActions>((set, get) => ({
    ...INITIAL_SHARED_LIBRARY_STATE,
    ...createSharedLibraryActions(set, get, { loadFromFS: async () => null, debouncedSave, ...overrides }),
  }));
  return { store, get: store.getState, debouncedSave };
}

it("retains only an active group that still exists", () => {
  expect(keepActiveGroupId("", [group])).toBe("");
  expect(keepActiveGroupId("g", [group])).toBe("g");
  expect(keepActiveGroupId("g", [])).toBe("");
});

it("keeps tag selection, assignments and persisted tags in sync", () => {
  const { get, debouncedSave } = library();
  get().setBooks([book("a"), book("b")]);
  get().addTag(" Z ");
  get().addTag("Z");
  get().addTag(" ");
  get().addTagToBook("a", "A");
  get().addTagToBook("a", "A");
  expect(get().allTags).toEqual(["A", "Z"]);
  get().setActiveTag("A");
  get().renameTag("A", " B ");
  expect(get().activeTag).toBe("B");
  expect(get().books.map((b) => b.tags)).toEqual([["B"], []]);
  get().removeTagFromBook("a", "B");
  expect(db.updateBook).toHaveBeenLastCalledWith("a", { tags: [] });
  expect(get().allTags).toEqual(["B", "Z"]);
  get().addTagToBook("b", "B");
  get().removeTag("B");
  expect(get().activeTag).toBe("");
  expect(get().books.map((b) => b.tags)).toEqual([[], []]);
  expect(debouncedSave).toHaveBeenCalledWith("library-tags", ["Z"]);
  expect(debouncedSave).toHaveBeenLastCalledWith("library-books", get().books);
});

it("creates, renames and deletes groups and moves only selected books", async () => {
  const { get } = library();
  const books = [book("a"), book("b"), book("c")];
  get().setBooks(books);
  vi.mocked(db.insertGroup).mockResolvedValueOnce(group);
  expect(await get().addGroup(" ")).toBeNull();
  expect(await get().addGroup(" A ")).toBe(group);
  expect(await get().addGroup("A")).toBe(group);
  expect(db.insertGroup).toHaveBeenCalledTimes(1);
  get().renameGroup("g", " New ");
  expect(get().groups[0].name).toBe("New");
  expect(db.updateGroup).toHaveBeenCalledWith("g", { name: "New" });
  get().setActiveGroupId("g");
  get().moveBooksToGroup(["a", "c"], "g");
  expect(get().books.map((b) => b.groupId)).toEqual(["g", undefined, "g"]);
  expect(db.updateBook).toHaveBeenCalledTimes(2);
  get().removeBookFromGroup("a");
  expect(get().books[0].groupId).toBeUndefined();
  vi.mocked(db.getBooks).mockResolvedValueOnce(books);
  vi.mocked(db.getGroups).mockResolvedValueOnce([]);
  await get().removeGroup("g");
  expect(db.deleteGroup).toHaveBeenCalledWith("g");
  expect(get()).toMatchObject({ activeGroupId: "", groups: [], books });
  expect(get().books[2].groupId).toBeUndefined();
});

it("merges filters and switches between tag and group views", () => {
  const { get } = library();
  get().setFilter({ search: "query" });
  get().setSortField("title");
  get().setSortOrder("asc");
  get().setViewMode("list");
  expect(get().viewMode).toBe("list");
  expect(get().filter).toEqual({ search: "query", tags: [], sortField: "title", sortOrder: "asc" });
  get().setGroupView(false);
  get().setActiveTag("tag");
  get().setActiveGroupId("g");
  expect(get()).toMatchObject({ activeTag: "", isGroupView: true, activeGroupId: "g" });
  get().setActiveTag("tag");
  expect(get().activeGroupId).toBe("");
});

it("uses the platform update hook after updating the local cache", async () => {
  const persistBookUpdate = vi.fn(async () => {});
  const { get, debouncedSave } = library({ persistBookUpdate });
  get().setBooks([book("a")]);
  await get().updateBook("a", { tags: ["Z", "A"] });
  expect(get().allTags).toEqual(["A", "Z"]);
  expect(debouncedSave).toHaveBeenCalledWith("library-books", get().books);
  expect(persistBookUpdate).toHaveBeenCalledWith("a", { tags: ["Z", "A"] });
  expect(db.updateBook).not.toHaveBeenCalled();
});

it("shows cached books first, then reconciles groups and empty tags against the DB", async () => {
  const cache: Record<string, unknown> = {
    "library-books": [book("old", ["cached"])],
    "library-groups": [group],
    "library-tags": ["deleted", "empty", "live"],
  };
  const { store, get, debouncedSave } = library({
    loadFromFS: async <T>(key: string) => cache[key] as T,
  });
  get().setActiveGroupId("g");
  const snapshots: SharedLibraryState[] = [];
  store.subscribe((state) => snapshots.push(state));
  const books = [book("new", ["live"])];
  vi.mocked(db.getBooks).mockResolvedValueOnce(books);
  vi.mocked(db.getGroups).mockResolvedValueOnce([]);
  await get().loadBooks(["deleted"]);
  expect(snapshots[0]).toMatchObject({
    books: cache["library-books"], groups: [group], activeGroupId: "g", allTags: ["cached"], isLoaded: true,
  });
  expect(get()).toMatchObject({ books, groups: [], activeGroupId: "", allTags: ["empty", "live"] });
  expect(debouncedSave.mock.calls).toEqual([
    ["library-books", books],
    ["library-groups", []],
    ["library-tags", ["empty", "live"]],
  ]);
});
