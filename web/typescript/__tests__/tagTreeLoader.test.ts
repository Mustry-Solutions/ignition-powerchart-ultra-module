import { MIN_QUERY, SEARCH_PAUSE_MS, TagListing, TagNode, TagTreeLoader } from '../component/TagTreeLoader';

interface Asked<T> {
    arg: string | null;
    resolve(v: T): void;
    reject(e: unknown): void;
}

const folder = (path: string): TagNode => ({ path, name: path.split('/').pop()!, folder: true, hasChildren: true });
const tag = (path: string): TagNode => ({ path, name: path.split('/').pop()!, folder: false, hasChildren: false });

/** The tag tree as the side panel drives it, with the browse and search requests it made. */
function harness() {
    const browses: Array<Asked<TagListing>> = [];
    const searches: Array<Asked<{ items: TagNode[]; complete: boolean }>> = [];
    let drawn = 0;
    const tree = new TagTreeLoader({
        browse: (path) => new Promise((resolve, reject) => browses.push({ arg: path, resolve, reject })),
        search: (query) => new Promise((resolve, reject) => searches.push({ arg: query, resolve, reject })),
        changed: () => { drawn++; }
    });
    return { tree, browses, searches, drawn: () => drawn };
}

const settle = async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
};

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

describe('the tag tree', () => {
    test('the roots are read as it starts; a single root opens by itself', async () => {
        const h = harness();
        h.tree.start();
        expect(h.browses.map((b) => b.arg)).toEqual([null]);
        h.browses[0].resolve({ items: [folder('[default]')] });
        await settle();
        expect(h.tree.state.roots).toEqual([folder('[default]')]);
        expect(h.browses.map((b) => b.arg)).toEqual([null, '[default]']);
        expect(h.tree.state.folders['[default]']).toEqual({ open: true, loading: true });
        h.browses[1].resolve({ items: [tag('[default]Flow')], truncated: true, shown: 1 });
        await settle();
        expect(h.tree.state.folders['[default]']).toEqual({ open: true, loading: false, children: [tag('[default]Flow')], cut: 1 });
        expect(h.drawn()).toBeGreaterThan(0);
    });

    test('a folder the user closed while it was read stays closed when its answer comes, its children kept for the next open', async () => {
        const h = harness();
        h.tree.toggle('[default]Line1');
        h.tree.toggle('[default]Line1');
        expect(h.tree.state.folders['[default]Line1']).toMatchObject({ open: false, loading: true });
        h.browses[0].resolve({ items: [tag('[default]Line1/Flow')] });
        await settle();
        expect(h.tree.state.folders['[default]Line1']).toMatchObject({ open: false, loading: false, children: [tag('[default]Line1/Flow')] });
        // Opened again: shown at once, not read again.
        h.tree.toggle('[default]Line1');
        expect(h.tree.state.folders['[default]Line1'].open).toBe(true);
        expect(h.browses).toHaveLength(1);
        // A failed read stays closed too, and is read again on the next open.
        h.tree.toggle('[default]Line2');
        h.tree.toggle('[default]Line2');
        h.browses[1].reject(new Error('Not allowed'));
        await settle();
        expect(h.tree.state.folders['[default]Line2']).toEqual({ open: false, loading: false, error: 'Not allowed' });
        h.tree.toggle('[default]Line2');
        expect(h.browses).toHaveLength(3);
    });

    test('a folder closed and opened again while it is read is read once, and open when the answer comes', async () => {
        const h = harness();
        h.tree.toggle('[default]Line1');
        h.tree.toggle('[default]Line1');
        h.tree.toggle('[default]Line1');
        expect(h.browses).toHaveLength(1);
        h.browses[0].resolve({ items: [] });
        await settle();
        expect(h.tree.state.folders['[default]Line1']).toMatchObject({ open: true, loading: false, children: [] });
    });

    test('a start again (another configuration) shows nothing asked before it', async () => {
        const h = harness();
        h.tree.start();
        h.tree.toggle('[default]Line1');
        h.tree.query('flow');
        jest.advanceTimersByTime(SEARCH_PAUSE_MS);
        expect(h.searches).toHaveLength(1);
        h.tree.restart();
        expect(h.tree.state).toMatchObject({ folders: {}, roots: null, query: '', results: null, searching: false });
        h.browses[0].resolve({ items: [folder('[old]')] });
        h.browses[1].resolve({ items: [tag('[old]Line1/Flow')] });
        h.searches[0].resolve({ items: [tag('[old]Flow')], complete: true });
        await settle();
        expect(h.tree.state).toMatchObject({ folders: {}, roots: null, results: null });
        h.browses[2].resolve({ items: [folder('[new]'), folder('[other]')] });
        await settle();
        expect(h.tree.state.roots!.map((r) => r.path)).toEqual(['[new]', '[other]']);
    });

    test('a start again keeping the query (the chart lists tags otherwise) searches it again; the answer before it never lands', async () => {
        const h = harness();
        h.tree.start();
        h.tree.toggle('[default]Line1');
        h.tree.query('flow');
        jest.advanceTimersByTime(SEARCH_PAUSE_MS);
        expect(h.searches).toHaveLength(1);
        h.tree.restart(true);
        expect(h.tree.state).toMatchObject({ folders: {}, roots: null, query: 'flow', results: null });
        h.searches[0].resolve({ items: [tag('[default]Setpoint')], complete: true });
        await settle();
        expect(h.tree.state.results).toBeNull();
        jest.advanceTimersByTime(SEARCH_PAUSE_MS);
        expect(h.searches.map((x) => x.arg)).toEqual(['flow', 'flow']);
        h.searches[1].resolve({ items: [tag('[default]Flow')], complete: true });
        await settle();
        expect(h.tree.state.results).toEqual({ items: [tag('[default]Flow')], complete: true });
        // (No query typed: only the tree starts again.)
        h.tree.query('');
        h.tree.restart(true);
        jest.advanceTimersByTime(SEARCH_PAUSE_MS);
        expect(h.searches).toHaveLength(2);
        expect(h.tree.state.query).toBe('');
    });

    test('closed with the panel: nothing more is shown', async () => {
        const h = harness();
        h.tree.start();
        h.tree.close();
        const before = h.drawn();
        h.browses[0].resolve({ items: [folder('[default]')] });
        await settle();
        expect(h.drawn()).toBe(before);
        expect(h.tree.state.roots).toBeNull();
    });
});

describe('the tag search', () => {
    test('asked once typing pauses, only from the shortest query; the results of an earlier query never land', async () => {
        const h = harness();
        h.tree.query('f');
        jest.advanceTimersByTime(SEARCH_PAUSE_MS);
        expect(h.searches).toHaveLength(0);
        expect('f'.length).toBeLessThan(MIN_QUERY);
        h.tree.query('fl');
        h.tree.query('flo');
        jest.advanceTimersByTime(SEARCH_PAUSE_MS - 1);
        expect(h.searches).toHaveLength(0);
        jest.advanceTimersByTime(1);
        expect(h.searches.map((s) => s.arg)).toEqual(['flo']);
        expect(h.tree.state.searching).toBe(true);
        h.tree.query('flow ');
        jest.advanceTimersByTime(SEARCH_PAUSE_MS);
        expect(h.searches.map((s) => s.arg)).toEqual(['flo', 'flow']);
        h.searches[0].resolve({ items: [tag('[default]Flo')], complete: true });
        await settle();
        expect(h.tree.state.results).toBeNull();
        h.searches[1].resolve({ items: [tag('[default]Flow')], complete: false });
        await settle();
        expect(h.tree.state).toMatchObject({ query: 'flow ', results: { items: [tag('[default]Flow')], complete: false }, searching: false });
    });

    test('a failed search says why; clearing the text goes back to the tree, and its open folders are as they were', async () => {
        const h = harness();
        h.tree.toggle('[default]Line1');
        h.browses[0].resolve({ items: [] });
        await settle();
        h.tree.query('flow');
        jest.advanceTimersByTime(SEARCH_PAUSE_MS);
        h.searches[0].reject(new Error('The search timed out'));
        await settle();
        expect(h.tree.state).toMatchObject({ searching: false, searchError: 'The search timed out', results: null });
        h.tree.query('');
        expect(h.tree.state).toMatchObject({ query: '', results: null, searching: false, searchError: null });
        expect(h.tree.state.folders['[default]Line1'].open).toBe(true);
    });
});
