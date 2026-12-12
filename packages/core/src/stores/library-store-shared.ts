import * as db from "../db/database";
import type { Book, BookGroup, LibraryFilter, SortField, SortOrder } from "../types";
import type { debouncedSave, loadFromFS } from "./persist";

export interface LibraryPersistAdapter {
  loadFromFS: typeof loadFromFS;
  debouncedSave: typeof debouncedSave;
  /** Mobile retries transient database failures for explicit book updates. */
  persistBookUpdate?: typeof db.updateBook;
}

export type LibraryViewMode = "grid" | "list";
export interface RemoveBookOptions {
  preserveData?: boolean;
}

export function keepActiveGroupId(activeGroupId: string, groups: BookGroup[]): string {
  if (!activeGroupId) return "";
  return groups.some((group) => group.id === activeGroupId) ? activeGroupId : "";
}

export interface SharedLibraryState {
  books: Book[];
  groups: BookGroup[];
  filter: LibraryFilter;
  viewMode: LibraryViewMode;
  isGroupView: boolean;
  isImporting: boolean;
  isLoaded: boolean;
  /** All unique tags across all books */
  allTags: string[];
  /** Currently selected tag for filtering (empty = all books) */
  activeTag: string;
  /** Currently selected group for detail view/filtering (empty = no group) */
  activeGroupId: string;
}

export interface SharedLibraryActions {
  loadBooks: (deletedTags?: string[]) => Promise<void>;
  loadGroups: () => Promise<void>;
  setBooks: (books: Book[]) => void;
  setGroupView: (enabled: boolean) => void;
  setActiveGroupId: (groupId: string) => void;
  updateBook: (bookId: string, updates: Partial<Book>) => Promise<void>;
  setFilter: (filter: Partial<LibraryFilter>) => void;
  setViewMode: (mode: LibraryViewMode) => void;
  setSortField: (field: SortField) => void;
  setSortOrder: (order: SortOrder) => void;
  // Tag management
  setActiveTag: (tag: string) => void;
  addTag: (tag: string) => void;
  removeTag: (tag: string) => void;
  renameTag: (oldName: string, newName: string) => void;
  addGroup: (name: string) => Promise<BookGroup | null>;
  renameGroup: (groupId: string, name: string) => void;
  removeGroup: (groupId: string) => Promise<void>;
  moveBookToGroup: (bookId: string, groupId?: string) => void;
  moveBooksToGroup: (bookIds: string[], groupId?: string) => void;
  removeBookFromGroup: (bookId: string) => void;
  addTagToBook: (bookId: string, tag: string) => void;
  removeTagFromBook: (bookId: string, tag: string) => void;
}

export const INITIAL_SHARED_LIBRARY_STATE: SharedLibraryState = {
  books: [],
  groups: [],
  filter: {
    search: "",
    tags: [],
    sortField: "lastOpenedAt",
    sortOrder: "desc",
  },
  viewMode: "grid",
  isGroupView: true,
  isImporting: false,
  isLoaded: false,
  allTags: [],
  activeTag: "",
  activeGroupId: "",
};

type LibrarySlice = SharedLibraryState & SharedLibraryActions;

export function createSharedLibraryActions(
  set: (update: Partial<SharedLibraryState> | ((state: LibrarySlice) => Partial<SharedLibraryState>)) => void,
  get: () => LibrarySlice,
  persistence: LibraryPersistAdapter,
): SharedLibraryActions {
  const { loadFromFS, debouncedSave, persistBookUpdate = db.updateBook } = persistence;

  function saveTags(book: Book) {
    db.updateBook(book.id, { tags: book.tags }).catch((err) =>
      console.warn("[Library] Failed to update book tags:", err),
    );
  }

  return {
    loadBooks: async (deletedTags?: string[]) => {
      const computeTags = (books: Book[]) => {
        const tagSet = new Set<string>();
        for (const b of books) for (const t of b.tags) tagSet.add(t);
        return [...tagSet].sort();
      };

      // 1) Fast path: restore from FS cache so UI shows books instantly
      try {
        const cached = await loadFromFS<Book[]>("library-books");
        const cachedGroups = await loadFromFS<BookGroup[]>("library-groups");
        if (cached && cached.length > 0) {
          const groups = cachedGroups ?? get().groups;
          set((state) => ({
            books: cached,
            groups,
            isLoaded: true,
            allTags: computeTags(cached),
            activeGroupId: keepActiveGroupId(state.activeGroupId, groups),
          }));
        }
      } catch (err) {
        console.warn("[Library] Failed to load cached books:", err);
      }

      // 2) Full path: init DB and load from SQLite (source of truth for books)
      try {
        await db.initDatabase();
        const [books, groups] = await Promise.all([db.getBooks(), db.getGroups()]);
        const dbTags = computeTags(books);

        // Load saved tags from FS (may include empty tags not assigned to any book)
        let savedTags: string[] = [];
        try {
          const loaded = await loadFromFS<string[]>("library-tags");
          if (loaded) savedTags = loaded;
        } catch (err) {
          console.warn("[Library] Failed to load saved tags:", err);
        }

        const deletedSet = new Set(deletedTags || []);

        // Merge: dbTags (from books) + empty tags from FS (not in dbTags and not deleted)
        const dbTagSet = new Set(dbTags);
        const emptyTags = savedTags.filter((t) => !dbTagSet.has(t) && !deletedSet.has(t));
        const allTags = [...dbTags, ...emptyTags].sort();

        set((state) => ({
          books,
          groups,
          isLoaded: true,
          allTags,
          activeGroupId: keepActiveGroupId(state.activeGroupId, groups),
        }));
        // Update the cache for next launch
        debouncedSave("library-books", books);
        debouncedSave("library-groups", groups);
        debouncedSave("library-tags", allTags);
      } catch (err) {
        console.error("Failed to load books from database:", err);
        set({ isLoaded: true });
      }
    },

    loadGroups: async () => {
      try {
        await db.initDatabase();
        const groups = await db.getGroups();
        set((state) => ({
          groups,
          activeGroupId: keepActiveGroupId(state.activeGroupId, groups),
        }));
        debouncedSave("library-groups", groups);
      } catch (err) {
        console.error("Failed to load groups from database:", err);
      }
    },

    setBooks: (books) => set({ books }),

    setGroupView: (enabled) =>
      set((state) => ({
        isGroupView: enabled,
        activeGroupId: enabled ? state.activeGroupId : "",
      })),

    setActiveGroupId: (groupId) =>
      set({
        activeGroupId: groupId,
        activeTag: "",
        isGroupView: Boolean(groupId) || get().isGroupView,
      }),

    updateBook: async (bookId, updates) => {
      set((state) => ({
        books: state.books.map((b) => (b.id === bookId ? { ...b, ...updates } : b)),
        allTags:
          updates.tags !== undefined
            ? Array.from(new Set([...state.allTags, ...updates.tags])).sort()
            : state.allTags,
      }));
      debouncedSave("library-books", get().books);
      await persistBookUpdate(bookId, updates).catch((err) =>
        console.error("Failed to update book in database:", err),
      );
    },

    setFilter: (filter) => set((state) => ({ filter: { ...state.filter, ...filter } })),
    setViewMode: (mode) => set({ viewMode: mode }),
    setSortField: (field) => set((state) => ({ filter: { ...state.filter, sortField: field } })),
    setSortOrder: (order) => set((state) => ({ filter: { ...state.filter, sortOrder: order } })),

    setActiveTag: (tag) => set({ activeTag: tag, activeGroupId: "" }),

    addTag: (tag) => {
      const trimmed = tag.trim();
      if (!trimmed) return;
      set((state) => {
        if (state.allTags.includes(trimmed)) return state;
        const allTags = [...state.allTags, trimmed].sort();
        debouncedSave("library-tags", allTags);
        return { allTags };
      });
    },

    addGroup: async (name) => {
      const trimmed = name.trim();
      if (!trimmed) return null;
      const existing = get().groups.find((group) => group.name === trimmed);
      if (existing) return existing;

      try {
        await db.initDatabase();
        const group = await db.insertGroup({
          name: trimmed,
          sortOrder: get().groups.length,
        });
        const groups = [...get().groups, group].sort((a, b) => a.sortOrder - b.sortOrder);
        set({ groups });
        debouncedSave("library-groups", groups);
        return group;
      } catch (err) {
        console.error("Failed to create group:", err);
        return null;
      }
    },

    renameGroup: (groupId, name) => {
      const trimmed = name.trim();
      if (!trimmed) return;
      set((state) => {
        const groups = state.groups.map((group) =>
          group.id === groupId ? { ...group, name: trimmed, updatedAt: Date.now() } : group,
        );
        debouncedSave("library-groups", groups);
        return { groups };
      });
      db.updateGroup(groupId, { name: trimmed }).catch((err) =>
        console.error("Failed to rename group:", err),
      );
    },

    removeGroup: async (groupId) => {
      set((state) => {
        const groups = state.groups.filter((group) => group.id !== groupId);
        const books = state.books.map((book) =>
          book.groupId === groupId ? { ...book, groupId: undefined } : book,
        );
        debouncedSave("library-groups", groups);
        debouncedSave("library-books", books);
        return {
          groups,
          books,
          activeGroupId: state.activeGroupId === groupId ? "" : state.activeGroupId,
          isGroupView: state.activeGroupId === groupId ? true : state.isGroupView,
        };
      });
      try {
        await db.deleteGroup(groupId);
        const [books, groups] = await Promise.all([db.getBooks(), db.getGroups()]);
        set((state) => ({
          books,
          groups,
          activeGroupId: keepActiveGroupId(state.activeGroupId, groups),
        }));
        debouncedSave("library-groups", groups);
        debouncedSave("library-books", books);
      } catch (err) {
        console.error("Failed to delete group:", err);
      }
    },

    moveBookToGroup: (bookId, groupId) => {
      get().moveBooksToGroup([bookId], groupId);
    },

    moveBooksToGroup: (bookIds, groupId) => {
      const targetIds = new Set(bookIds);
      set((state) => {
        const books = state.books.map((book) =>
          targetIds.has(book.id) ? { ...book, groupId } : book,
        );
        debouncedSave("library-books", books);
        return { books };
      });
      for (const bookId of bookIds) {
        db.updateBook(bookId, { groupId }).catch((err) =>
          console.error("Failed to move book to group:", err),
        );
      }
    },

    removeBookFromGroup: (bookId) => {
      get().moveBookToGroup(bookId, undefined);
    },

    removeTag: (tag) => {
      set((state) => {
        const allTags = state.allTags.filter((t) => t !== tag);
        const books = state.books.map((b) =>
          b.tags.includes(tag) ? { ...b, tags: b.tags.filter((t) => t !== tag) } : b,
        );
        debouncedSave("library-tags", allTags);
        debouncedSave("library-books", books);
        return { allTags, books, activeTag: state.activeTag === tag ? "" : state.activeTag };
      });
      get().books.forEach(saveTags);
    },

    renameTag: (oldName, newName) => {
      const trimmed = newName.trim();
      if (!trimmed || trimmed === oldName) return;
      set((state) => {
        const allTags = state.allTags.map((t) => (t === oldName ? trimmed : t)).sort();
        const books = state.books.map((b) =>
          b.tags.includes(oldName)
            ? { ...b, tags: b.tags.map((t) => (t === oldName ? trimmed : t)) }
            : b,
        );
        debouncedSave("library-tags", allTags);
        debouncedSave("library-books", books);
        return { allTags, books, activeTag: state.activeTag === oldName ? trimmed : state.activeTag };
      });
      for (const b of get().books) {
        if (b.tags.includes(trimmed)) {
          saveTags(b);
        }
      }
    },

    addTagToBook: (bookId, tag) => {
      set((state) => {
        const books = state.books.map((b) =>
          b.id === bookId && !b.tags.includes(tag) ? { ...b, tags: [...b.tags, tag] } : b,
        );
        const allTags = state.allTags.includes(tag) ? state.allTags : [...state.allTags, tag].sort();
        debouncedSave("library-books", books);
        debouncedSave("library-tags", allTags);
        return { books, allTags };
      });
      const book = get().books.find((b) => b.id === bookId);
      if (book) saveTags(book);
    },

    removeTagFromBook: (bookId, tag) => {
      set((state) => {
        const books = state.books.map((b) =>
          b.id === bookId ? { ...b, tags: b.tags.filter((t) => t !== tag) } : b,
        );
        debouncedSave("library-books", books);
        return { books };
      });
      const book = get().books.find((b) => b.id === bookId);
      if (book) saveTags(book);
    },
  };
}
