/**
 * The Tags tab's tag tree and search, apart from what draws them (TagTree.tsx): the roots, the
 * folders read and which are open, the query and what it found. The side panel keeps it while it
 * is open, so another tab and back finds the tree and search as they were. A switch of
 * configuration starts them again (`restart`), and nothing asked before it is shown; a change of
 * what is listed (the chart's hideTagsWithoutHistory) does too, but keeps the query and searches it
 * again. A folder's answer never opens a folder the user closed while it was read, and a folder
 * being read is not read twice. No React, so its races are tested on their own.
 */
import type { TagNodeInfo } from '../chart/penFacts';

/** A folder's children as the gateway shows them: a big folder only its first ones, by name. */
export interface TagListing {
    items: TagNode[];
    /** More children than shown. */
    truncated?: boolean;
    /** How many are shown at most. */
    shown?: number;
}

export interface TagNode {
    path: string;
    name: string;
    folder: boolean;
    hasChildren: boolean;
    info?: TagNodeInfo;
}

export interface Folder {
    open: boolean;
    loading: boolean;
    error?: string;
    children?: TagNode[];
    /** Only the first ones shown (this many): search finds the others. */
    cut?: number;
}

/** The tree and search as they are drawn. */
export interface TagTreeState {
    folders: Record<string, Folder>;
    roots: TagNode[] | null;
    rootsError: string | null;
    query: string;
    results: { items: TagNode[]; complete: boolean } | null;
    searching: boolean;
    searchError: string | null;
}

export interface TagTreeHost {
    browse(path: string | null): Promise<TagListing>;
    search(query: string): Promise<{ items: TagNode[]; complete: boolean }>;
    /** The state changed: draw it again. */
    changed(): void;
}

/** How long typing pauses before a search is asked, and the shortest query searched. */
export const SEARCH_PAUSE_MS = 300;
export const MIN_QUERY = 2;

const fresh = (): TagTreeState => ({ folders: {}, roots: null, rootsError: null, query: '', results: null, searching: false, searchError: null });

export class TagTreeLoader {
    private s: TagTreeState = fresh();
    /** Counts the starts again: an answer asked before the last one is not shown. */
    private generation = 0;
    /** Counts the queries typed: results of an earlier one never land after the text changed. */
    private searchSeq = 0;
    private timer: ReturnType<typeof setTimeout> | undefined;
    private closed = false;

    constructor(private host: TagTreeHost) {}

    get state(): Readonly<TagTreeState> {
        return this.s;
    }

    /** Reads the roots (as the panel opens). */
    start(): void {
        this.loadRoots();
    }

    /**
     * The tree and search as on a first open: roots read again, nothing open, no query. With
     * `keepQuery` (the same tags, listed otherwise) the query typed stays and is searched again.
     */
    restart(keepQuery = false): void {
        const query = keepQuery ? this.s.query : '';
        this.generation++;
        this.searchSeq++;
        this.stopTimer();
        this.set(fresh());
        this.loadRoots();
        if (query) this.query(query);
    }

    /** The panel closed: nothing more is shown or asked. */
    close(): void {
        this.closed = true;
        this.stopTimer();
    }

    /** Opens or closes a folder; its children are read the first time it opens (again after a failure). */
    toggle(path: string): void {
        const f = this.s.folders[path];
        if (f?.open) {
            this.setFolder(path, { ...f, open: false });
            return;
        }
        // (Read already, or being read: only opened.)
        if (f && (f.children || f.loading)) {
            this.setFolder(path, { ...f, open: true });
            return;
        }
        this.setFolder(path, { open: true, loading: true });
        const gen = this.generation;
        // (Open or closed as the user left it by the time the answer comes.)
        const open = () => !!this.s.folders[path]?.open;
        this.host.browse(path).then(({ items: children, truncated, shown }) => {
            if (!this.current(gen)) return;
            const cut = truncated ? shown ?? children.length : undefined;
            this.setFolder(path, { open: open(), loading: false, children, cut });
        }).catch((e: Error) => {
            if (!this.current(gen)) return;
            this.setFolder(path, { open: open(), loading: false, error: e.message });
        });
    }

    /** The search text changed: searched once typing pauses, at least MIN_QUERY characters. */
    query(query: string): void {
        const seq = ++this.searchSeq;
        this.stopTimer();
        if (query.trim().length < MIN_QUERY) {
            this.set({ query, results: null, searching: false, searchError: null });
            return;
        }
        this.set({ query, results: null, searchError: null });
        this.timer = setTimeout(() => {
            this.timer = undefined;
            const gen = this.generation;
            const still = () => this.current(gen) && seq === this.searchSeq;
            this.set({ searching: true });
            this.host.search(query.trim()).then((results) => {
                if (still()) this.set({ results, searching: false, searchError: null });
            }).catch((e: Error) => {
                if (still()) this.set({ searching: false, searchError: e.message });
            });
        }, SEARCH_PAUSE_MS);
    }

    private loadRoots(): void {
        const gen = this.generation;
        this.host.browse(null).then(({ items: roots }) => {
            if (!this.current(gen)) return;
            this.set({ roots, rootsError: null });
            // A single root opens by itself.
            if (roots.length === 1 && roots[0].folder) this.toggle(roots[0].path);
        }).catch((e: Error) => {
            if (this.current(gen)) this.set({ rootsError: e.message });
        });
    }

    private current(gen: number): boolean {
        return !this.closed && gen === this.generation;
    }

    private setFolder(path: string, f: Folder): void {
        this.set({ folders: { ...this.s.folders, [path]: f } });
    }

    private set(patch: Partial<TagTreeState>): void {
        if (this.closed) return;
        this.s = { ...this.s, ...patch };
        this.host.changed();
    }

    private stopTimer(): void {
        if (this.timer !== undefined) clearTimeout(this.timer);
        this.timer = undefined;
    }
}
