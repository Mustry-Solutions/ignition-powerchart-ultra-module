import { ChartState, defaultState, MAX_NOTES } from '../chart/state';
import { emptyHistory } from '../chart/timeModel';
import { DialogState, hiddenWrite, SavedChartDialogs, SavedDialog, USAGE_BUSY_AGAIN, USAGE_BUSY_LATER } from '../component/SavedChartDialogs';
import { COUNTS_BUSY_JITTER_MS, COUNTS_BUSY_RETRY_MS, DAILY_EVERY_MS, SavedChart, SavedCharts, SavedState } from '../component/SavedCharts';
import { timeoutText } from '../component/errors';
import { readsOnOpen } from '../chart/chartList';

const T0 = Date.UTC(2026, 10, 29, 12, 0, 0);

interface Sent {
    op: string;
    payload: Record<string, any>;
    resolve(data?: unknown): void;
    reject(e: unknown): void;
    /** Answered already (the daily tests' own mark). */
    answered?: boolean;
}

const record = (id: string, revision = 1, title = id) => ({ id, title, tags: ['Line 1'], visibility: 'private', roles: [], owner: 'bob',
    mine: true, canEdit: true, canShare: true, revision, starred: false, stars: null, state: {} });

/**
 * The dialogs as a chart drives them: its state, the requests made, what was said, and a chart
 * generation moved on by `show` (another chart on screen), as the component counts it. Every
 * state change is followed by `changed`, as the component's componentDidUpdate does.
 */
function harness(opts: { designer?: boolean; jitter?: number } = {}) {
    const state: DialogState & SavedState = {
        user: { authenticated: true, canStar: true, canShare: true, userName: 'bob', source: 'default' },
        chart: defaultState(T0, 3_600_000), saved: null, dialog: null, dialogBusy: false, dialogError: null, notice: null,
        history: emptyHistory(), shareRoles: null,
        charts: [], chartsError: null, favourites: [], favouritesProblem: null, chartsTruncated: false, starStatus: {}
    };
    const sent: Sent[] = [];
    const said = { toasts: [] as string[], nav: [] as Array<string | null>, events: [] as string[],
        actions: [] as Array<{ label: string; run: () => void } | undefined>, hidden: false };
    let gen = 0;
    let asked = 0;
    let config = 0;
    let readOnly = false;
    const request = <T>(op: string, payload: Record<string, unknown>) => new Promise<T>((resolve, reject) => {
        sent.push({ op, payload: payload as Record<string, any>, resolve: resolve as (d?: unknown) => void, reject });
    });
    const savedCharts = new SavedCharts({
        request, state: () => state, update: (fn) => { const p = fn(state); if (p) Object.assign(state, p); },
        generation: () => gen, mounted: () => true, configName: () => 'default',
        chartState: (_raw, now): ChartState => defaultState(now, 3_600_000), toast: (t) => said.toasts.push(t),
        lost: (id, status, reload) => dialogs.lost(id, status, reload), storage: () => null,
        countsOpens: () => !opts.designer,
        visible: () => !said.hidden
    }, () => mono, () => opts.jitter ?? 0);
    // (The monotonic clock the daily opens go by, moved on by `wait`.)
    let mono = 1_000;
    const dialogs: SavedChartDialogs = new SavedChartDialogs({
        state: () => state,
        update: (patch) => { Object.assign(state, patch); dialogs.changed(); },
        generation: () => gen,
        askedGeneration: () => asked,
        configGeneration: () => config,
        mounted: () => true,
        savedCharts,
        adapted: (chart) => ({ chart, notice: null }),
        suggestedTitle: () => 'Flow',
        navigate: (id) => said.nav.push(id),
        scheduleUrl: () => undefined,
        toast: (t, action) => { said.toasts.push(t); said.actions.push(action); },
        fire: (event) => said.events.push(event),
        focusIntent: () => undefined,
        listsCharts: () => true,
        readOnly: () => readOnly
    });
    const savedOf = (id: string, revision = 1): SavedChart => savedCharts.toSaved(record(id, revision), T0);
    return {
        state, sent, said, dialogs, savedOf, savedCharts,
        ops: (op: string) => sent.filter((s) => s.op === op),
        /** The monotonic clock moved on by `ms`, then the component's clock ticks once. */
        wait: (ms: number) => { mono += ms; savedCharts.daily(); },
        /** Another chart put on screen (opened, new, browser Back or Forward): a new chart generation. */
        show: (saved: SavedChart | null) => { gen++; asked++; Object.assign(state, { saved }); dialogs.changed(); },
        /** Another chart asked for, still on its way. */
        ask: () => { asked++; },
        /** The view's `readOnly` prop turned on or off. */
        setReadOnly: (on: boolean) => { readOnly = on; dialogs.changed(); },
        /** The chart switched to another configuration. */
        switchConfig: () => { config++; savedCharts.reset(); dialogs.changed(); },
        /** The saved chart on screen saved again (a Save that was on its way). */
        savedAgain: () => { Object.assign(state, { saved: { ...state.saved!, revision: state.saved!.revision + 1 } }); dialogs.changed(); }
    };
}

const settle = async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve();
};

const VALUES = { title: 'Renamed', tags: ['Line 2'], visibility: 'everyone' as const, roles: [] };

beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(T0);
});

afterEach(() => {
    jest.useRealTimers();
});

describe('a dialog keeps the chart it was opened on', () => {
    test.each(['share', 'rename', 'copy'] as const)('%s: browser Back to another saved chart closes it, and its submit changes nothing', async (mode) => {
        const h = harness();
        h.state.saved = h.savedOf('a');
        h.dialogs.openSave(mode);
        const d = h.state.dialog as SavedDialog;
        expect(d).toMatchObject({ kind: 'save', mode, asked: { gen: 0, chart: { id: 'a', revision: 1 } } });
        h.show(h.savedOf('b', 7));
        expect(h.state.dialog).toBeNull();
        // (Submitted before the chart could close it: refused all the same.)
        h.state.dialog = d;
        await h.dialogs.submitSave(VALUES);
        expect(h.ops('charts.update')).toHaveLength(0);
        expect(h.ops('charts.create')).toHaveLength(0);
        expect(h.state.saved!.id).toBe('b');
    });

    test.each(['share', 'rename', 'copy'] as const)('%s: a newer revision of the same chart closes it', async (mode) => {
        const h = harness();
        h.state.saved = h.savedOf('a');
        h.dialogs.openSave(mode);
        const d = h.state.dialog as SavedDialog;
        h.savedAgain();
        expect(h.state.dialog).toBeNull();
        h.state.dialog = d;
        await h.dialogs.submitSave(VALUES);
        expect(h.ops('charts.update')).toHaveLength(0);
        expect(h.ops('charts.create')).toHaveLength(0);
    });

    test('Save as on a new chart closes once a link or browser Back puts another chart on screen', async () => {
        const h = harness();
        h.dialogs.openSave('save');
        const d = h.state.dialog as SavedDialog;
        expect(d).toMatchObject({ asked: { gen: 0, chart: null }, initial: { title: 'Flow' } });
        h.show(null);
        expect(h.state.dialog).toBeNull();
        h.state.dialog = d;
        await h.dialogs.submitSave(VALUES);
        expect(h.ops('charts.create')).toHaveLength(0);
    });

    test('Delete: another chart opened or a newer revision closes it, and nothing is deleted', async () => {
        const h = harness();
        h.state.saved = h.savedOf('a');
        h.dialogs.openDelete();
        const d = h.state.dialog as SavedDialog;
        expect(d).toMatchObject({ kind: 'delete', asked: { chart: { id: 'a', title: 'a', revision: 1 } } });
        h.show(h.savedOf('b'));
        expect(h.state.dialog).toBeNull();
        h.state.dialog = d;
        await h.dialogs.submitDelete();
        expect(h.ops('charts.delete')).toHaveLength(0);

        h.show(h.savedOf('a'));
        h.dialogs.openDelete();
        h.savedAgain();
        expect(h.state.dialog).toBeNull();
    });

    test('Revert after another chart opened puts nothing back', () => {
        const h = harness();
        h.state.saved = h.savedOf('a');
        h.dialogs.openRevert();
        const d = h.state.dialog as SavedDialog;
        const chart = h.state.chart;
        h.show({ ...h.savedOf('b'), state: defaultState(T0 - 1, 60_000) });
        h.state.dialog = d;
        h.dialogs.revert();
        expect(h.state.chart).toBe(chart);
    });

    test('the chart found gone closes a dialog about it; one on a new chart stays', () => {
        const h = harness();
        h.state.saved = h.savedOf('a');
        h.dialogs.openSave('share');
        h.dialogs.lost('a', 'deleted');
        expect(h.state.dialog).toBeNull();
        expect(h.state.notice?.kind).toBe('error');
        h.dialogs.openSave('save');
        h.dialogs.lost('a', 'deleted');
        expect(h.state.dialog).toMatchObject({ mode: 'save' });
    });

    test('Rename and Share need a saved chart: without one they do not open', () => {
        const h = harness();
        h.dialogs.openSave('rename');
        h.dialogs.openSave('share');
        expect(h.state.dialog).toBeNull();
    });
});

describe('answers', () => {
    test('a rename is sent for the chart and revision the dialog opened on, and lands on it', async () => {
        const h = harness();
        h.state.saved = h.savedOf('a', 3);
        h.dialogs.openSave('rename');
        const p = h.dialogs.submitSave(VALUES);
        expect(h.ops('charts.update')[0].payload).toEqual({ id: 'a', revision: 3, patch: { title: 'Renamed', tags: ['Line 2'] } });
        expect(h.state.dialogBusy).toBe(true);
        h.ops('charts.update')[0].resolve({ chart: record('a', 4, 'Renamed') });
        await p;
        expect(h.state.saved).toMatchObject({ id: 'a', revision: 4, title: 'Renamed' });
        expect(h.state.dialog).toBeNull();
        expect(h.said.toasts).toEqual(['Renamed.']);
    });

    test('a share answered after browser Back to another chart: that chart is left alone, the dialog is gone, a toast says it was done', async () => {
        const h = harness();
        h.state.saved = h.savedOf('a');
        h.dialogs.openSave('share');
        const p = h.dialogs.submitSave(VALUES);
        h.show(h.savedOf('b'));
        expect(h.state.dialog).toBeNull();
        expect(h.state.dialogBusy).toBe(false);
        h.ops('charts.update')[0].resolve({ chart: { ...record('a', 2), visibility: 'everyone' } });
        await p;
        expect(h.state.saved).toMatchObject({ id: 'b', revision: 1, visibility: 'private' });
        expect(h.said.toasts).toEqual(['Sharing updated.']);
        // (Another chart's dialog opened meanwhile is not touched by that answer.)
    });

    test('a failed rename after the chart changed is a toast, not an error in another dialog', async () => {
        const h = harness();
        h.state.saved = h.savedOf('a');
        h.dialogs.openSave('rename');
        const p = h.dialogs.submitSave(VALUES);
        h.show(h.savedOf('b'));
        h.dialogs.openSave('share');
        const other = h.state.dialog;
        h.ops('charts.update')[0].reject(new Error('The chart database is not reachable'));
        await p;
        expect(h.state.dialog).toBe(other);
        expect(h.state.dialogError).toBeNull();
        expect(h.said.toasts).toEqual(['Not done: The chart database is not reachable']);
    });

    test('a delete answered after another chart opened leaves that chart on screen', async () => {
        const h = harness();
        h.state.saved = h.savedOf('a');
        h.dialogs.openDelete();
        const p = h.dialogs.submitDelete();
        expect(h.ops('charts.delete')[0].payload).toEqual({ id: 'a', revision: 1 });
        h.show(h.savedOf('b'));
        h.ops('charts.delete')[0].resolve({ id: 'a', revision: 1, deletedAt: T0 - 5 });
        await p;
        expect(h.state.saved!.id).toBe('b');
        expect(h.said.nav).toEqual([]);
        expect(h.said.events).toEqual(['onChartDeleted']);
        // (Said all the same, with its Undo, which restores and opens nothing over the chart on screen.)
        // (Its Undo lasts as long as the toast: it says where the chart can be restored after that.)
        expect(h.said.toasts).toContain('"a" was deleted. Also in Recently deleted for 30 days.');
        const undo = h.said.actions[h.said.actions.length - 1];
        expect(undo?.label).toBe('Undo');
        undo!.run();
        h.ops('charts.restore')[0].resolve({ id: 'a', chart: { ...record('a', 2), updatedAt: T0 } });
        await settle();
        expect(h.state.saved!.id).toBe('b');
        expect(h.said.nav).toEqual([]);
        expect(h.said.toasts).toContain('"a" was restored: open it from the Charts tab.');
    });

    test('the roles to share with are shown only while the dialog that asked is open', async () => {
        const h = harness();
        h.state.saved = h.savedOf('a');
        h.dialogs.openSave('share');
        h.show(h.savedOf('b'));
        h.ops('charts.shareRoles')[0].resolve({ roles: ['Operator'] });
        await settle();
        expect(h.state.shareRoles).toBeNull();
        h.dialogs.openSave('share');
        h.ops('charts.shareRoles')[1].resolve({ roles: ['Operator'] });
        await settle();
        expect(h.state.shareRoles).toEqual({ roles: ['Operator'] });
    });

    test('Save as of a new chart opens the saved chart; the dialog closes', async () => {
        const h = harness();
        h.dialogs.openSave('save');
        const p = h.dialogs.submitSave({ ...VALUES, title: 'Flow' });
        h.ops('charts.create')[0].resolve({ chart: record('n', 1, 'Flow') });
        await p;
        expect(h.state.saved).toMatchObject({ id: 'n', title: 'Flow' });
        expect(h.state.dialog).toBeNull();
        expect(h.said.nav).toEqual(['n']);
        expect(h.said.events).toEqual(['onChartSaved']);
    });
});

describe('a write the gateway made but this user can no longer open (hidden)', () => {
    // (Sol, round 30) An admin saves someone else's private chart and loses the admin role before the
    // answer: the gateway says only that it was made, with the chart's id.
    const HIDDEN = (id: string) => ({ chart: { id, hidden: true } });

    test('Save onto the saved chart on screen: it is detached, nothing of it is shown, a toast says why', async () => {
        const h = harness();
        h.state.saved = h.savedOf('c', 4);
        const chart = h.state.chart;
        h.dialogs.save();
        h.ops('charts.update')[0].resolve(HIDDEN('c'));
        await settle();
        expect(h.state.saved).toBeNull();
        expect(h.state.chart).toBe(chart);
        expect(h.said.nav).toEqual([null]);
        expect(h.said.toasts).toEqual([hiddenWrite('Saved.')]);
        expect(h.said.events).toEqual([]);
        expect(h.ops('charts.list')).toHaveLength(1);
    });

    test.each(['rename', 'share'] as const)('%s: the saved chart on screen is detached and the dialog closes', async (mode) => {
        const h = harness();
        h.state.saved = h.savedOf('c', 4);
        h.dialogs.openSave(mode);
        const p = h.dialogs.submitSave(VALUES);
        // (Even with more of the chart beside it, as an older gateway sent: none of it is read.)
        h.ops('charts.update')[0].resolve({ chart: { ...record('c', 5, 'Secret title'), hidden: true }, hidden: true });
        await p;
        expect(h.state.saved).toBeNull();
        expect(h.state.dialog).toBeNull();
        expect(h.said.nav).toEqual([null]);
        expect(h.said.toasts).toHaveLength(1);
        expect(h.said.toasts[0]).not.toContain('Secret title');
        expect(h.said.toasts[0]).toMatch(/can no longer open that chart/);
    });

    test.each(['save', 'copy'] as const)('%s as a new chart: no saved chart is attached, nothing named, the address left as it is', async (mode) => {
        const h = harness();
        const before = mode === 'copy' ? h.savedOf('a') : null;
        h.state.saved = before;
        h.dialogs.openSave(mode);
        const p = h.dialogs.submitSave({ ...VALUES, title: 'Flow' });
        h.ops('charts.create')[0].resolve(HIDDEN('n'));
        await p;
        expect(h.state.saved).toBe(before);
        expect(h.state.dialog).toBeNull();
        expect(h.said.nav).toEqual([]);
        expect(h.said.events).toEqual([]);
        expect(h.said.toasts).toEqual([hiddenWrite(mode === 'copy' ? 'Saved as a copy.' : 'Saved.')]);
    });

    test('answered after another chart was put on screen: that chart is left alone, the toast names nothing', async () => {
        const h = harness();
        h.dialogs.openSave('save');
        const p = h.dialogs.submitSave({ ...VALUES, title: 'Flow' });
        h.show(h.savedOf('b', 2));
        h.ops('charts.create')[0].resolve(HIDDEN('n'));
        await p;
        expect(h.state.saved).toMatchObject({ id: 'b', revision: 2 });
        expect(h.said.toasts).toEqual([hiddenWrite('Saved.')]);
    });
});

describe('a chart with more notes than a chart saves (Sol, round 30)', () => {
    const notes = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `n${i.toString(36)}`, t: T0 - i * 1000, text: `note ${i}` }));

    test('Save onto the saved chart is refused and nothing is sent; one note fewer saves', async () => {
        const h = harness();
        h.state.saved = h.savedOf('a');
        h.state.chart = { ...h.state.chart, notes: notes(MAX_NOTES + 1) };
        h.dialogs.save();
        await settle();
        expect(h.ops('charts.update')).toHaveLength(0);
        expect(h.state.notice).toEqual({ kind: 'error',
            text: 'Not saved: This chart has 501 notes and a chart saves at most 500: remove 1 in the notes list to save it.' });
        h.state.chart = { ...h.state.chart, notes: h.state.chart.notes.slice(1) };
        h.dialogs.save();
        expect(h.ops('charts.update')[0].payload.patch.state.notes).toHaveLength(500);
    });

    test.each(['save', 'copy'] as const)('%s as a new chart is refused in the dialog, which keeps what was typed', async (mode) => {
        const h = harness();
        h.state.saved = mode === 'copy' ? h.savedOf('a') : null;
        h.state.chart = { ...h.state.chart, notes: notes(MAX_NOTES + 1) };
        h.dialogs.openSave(mode);
        const d = h.state.dialog;
        await h.dialogs.submitSave(VALUES);
        expect(h.ops('charts.create')).toHaveLength(0);
        expect(h.state.dialog).toBe(d);
        expect(h.state.dialogBusy).toBe(false);
        expect(h.state.dialogError).toMatch(/^This chart has 501 notes/);
    });

    test('Rename and Share send no state, so they are not refused', async () => {
        const h = harness();
        h.state.saved = h.savedOf('a');
        h.state.chart = { ...h.state.chart, notes: notes(MAX_NOTES + 1) };
        h.dialogs.openSave('rename');
        void h.dialogs.submitSave(VALUES);
        expect(h.ops('charts.update')).toHaveLength(1);
    });
});

describe('Rename and Share from the Charts list', () => {
    const row = { id: 'b', title: 'Kiln', revision: 4, tags: ['Energy'], visibility: 'everyone', roles: [] as string[] };

    test('renames the row\'s chart at the revision the list showed, then reads the list again', async () => {
        const h = harness();
        h.state.saved = h.savedOf('a');
        h.dialogs.openSaveListed('rename', row);
        expect(h.state.dialog).toEqual({ kind: 'saveListed', mode: 'rename', target: { id: 'b', title: 'Kiln', revision: 4 },
            initial: { title: 'Kiln', tags: ['Energy'], visibility: 'everyone', roles: [] }, scope: { gen: 0, config: 0 } });
        const p = h.dialogs.submitSaveListed({ title: 'Kiln 2', tags: ['Energy', 'Quality'], visibility: 'everyone', roles: [] });
        expect(h.ops('charts.update')[0].payload).toEqual({ id: 'b', revision: 4, patch: { title: 'Kiln 2', tags: ['Energy', 'Quality'] } });
        h.ops('charts.update')[0].resolve({ chart: { id: 'b', title: 'Kiln 2', tags: ['Energy', 'Quality'], visibility: 'everyone', roles: [],
            owner: 'carol', mine: false, canEdit: true, canShare: true, revision: 5, state: {} } });
        await p;
        await settle();
        expect(h.state.dialog).toBeNull();
        expect(h.said.toasts).toContain('Renamed.');
        // (The chart on screen is another: left as it was.)
        expect(h.state.saved?.id).toBe('a');
        expect(h.ops('charts.list')).toHaveLength(1);
    });

    test('shares it: only its sharing is sent', async () => {
        const h = harness();
        h.dialogs.openSaveListed('share', row);
        const p = h.dialogs.submitSaveListed({ title: 'ignored', tags: [], visibility: 'roles', roles: ['Operator'] });
        expect(h.ops('charts.update')[0].payload).toEqual({ id: 'b', revision: 4, patch: { visibility: 'roles', roles: ['Operator'] } });
        h.ops('charts.update')[0].resolve({ chart: { id: 'b', hidden: true } });
        await p;
        await settle();
        expect(h.said.toasts.some((t) => t.startsWith('Sharing updated. You can no longer open that chart'))).toBe(true);
    });

    test.each(['another chart', 'another configuration'] as const)('%s on screen closes it, and its submit changes nothing', async (what) => {
        const h = harness();
        h.state.saved = h.savedOf('a');
        h.dialogs.openSaveListed('rename', row);
        const d = h.state.dialog;
        if (what === 'another chart') h.show(h.savedOf('c'));
        else h.switchConfig();
        expect(h.state.dialog).toBeNull();
        h.state.dialog = d;
        await h.dialogs.submitSaveListed({ title: 'Kiln 2', tags: [], visibility: 'everyone', roles: [] });
        expect(h.ops('charts.update')).toHaveLength(0);
        expect(h.state.dialog).toBeNull();
    });

    test('a conflict stays in the dialog with why; the chart on screen at the row\'s revision takes the toolbar\'s dialog', async () => {
        const h = harness();
        h.dialogs.openSaveListed('rename', row);
        const p = h.dialogs.submitSaveListed({ title: 'Kiln 2', tags: [], visibility: 'everyone', roles: [] });
        h.ops('charts.update')[0].reject(Object.assign(new Error('It was saved again since.'), { code: 'conflict' }));
        await p;
        expect(h.state.dialog).toMatchObject({ kind: 'saveListed' });
        expect(h.state.dialogError).toContain('saved again');
        h.state.saved = { ...h.savedOf('b', 4), title: 'Kiln' };
        h.dialogs.openSaveListed('rename', row);
        expect(h.state.dialog).toMatchObject({ kind: 'save', mode: 'rename', asked: { chart: { id: 'b', revision: 4 } } });
    });
});

describe('Delete from the Charts list', () => {
    test('deletes the row\'s chart at the revision the list showed, then reads the list again', async () => {
        const h = harness();
        h.state.saved = h.savedOf('a');
        h.dialogs.openDeleteListed({ id: 'b', title: 'Kiln', revision: 4 }, 'carol');
        expect(h.state.dialog).toEqual({ kind: 'deleteListed', target: { id: 'b', title: 'Kiln', revision: 4 }, owner: 'carol',
            scope: { gen: 0, config: 0 }, opensLostSince: null, listedAt: null });
        const p = h.dialogs.submitDeleteListed();
        expect(h.ops('charts.delete')[0].payload).toEqual({ id: 'b', revision: 4 });
        h.ops('charts.delete')[0].resolve({ ok: true });
        await p;
        await settle();
        expect(h.state.dialog).toBeNull();
        // (No Undo, the gateway not saying what it deleted: no hint either.)
        expect(h.said.toasts).toContain('"Kiln" was deleted.');
        expect(h.said.events).toContain('onChartDeleted');
        expect(h.ops('charts.list')).toHaveLength(1);
    });

    test.each(['another chart', 'another configuration'] as const)('%s on screen closes it, and its submit deletes nothing', async (what) => {
        const h = harness();
        h.state.saved = h.savedOf('a');
        h.dialogs.openDeleteListed({ id: 'b', title: 'Kiln', revision: 4 }, 'carol');
        const d = h.state.dialog;
        if (what === 'another chart') h.show(h.savedOf('c'));
        else h.switchConfig();
        expect(h.state.dialog).toBeNull();
        // (Submitted before the chart could close it: refused all the same.)
        h.state.dialog = d;
        await h.dialogs.submitDeleteListed();
        expect(h.ops('charts.delete')).toHaveLength(0);
        expect(h.state.dialog).toBeNull();
    });

    test('a refusal stays in the dialog with why', async () => {
        const h = harness();
        h.dialogs.openDeleteListed({ id: 'b', title: 'Kiln', revision: 4 }, null);
        const p = h.dialogs.submitDeleteListed();
        h.ops('charts.delete')[0].reject(Object.assign(new Error('It was saved again since.'), { code: 'conflict' }));
        await p;
        expect(h.state.dialog).toMatchObject({ kind: 'deleteListed' });
        expect(h.state.dialogBusy).toBe(false);
        expect(h.state.dialogError).toContain('saved again');
    });

    test('the chart on screen deleted from its row at the revision the row showed takes the toolbar\'s Delete; saved since, the row\'s revision stays', async () => {
        const h = harness();
        h.state.saved = { ...h.savedOf('a', 3), title: 'Kiln' };
        h.dialogs.openDeleteListed({ id: 'a', title: 'Kiln', revision: 2 }, null);
        expect(h.state.dialog).toMatchObject({ kind: 'deleteListed', target: { id: 'a', revision: 2 } });
        void h.dialogs.submitDeleteListed();
        expect(h.ops('charts.delete')[0].payload).toEqual({ id: 'a', revision: 2 });
        h.ops('charts.delete')[0].reject(Object.assign(new Error('It was saved again since.'), { code: 'conflict' }));
        await settle();
        h.dialogs.openDeleteListed({ id: 'a', title: 'Kiln', revision: 3 }, null);
        expect(h.state.dialog).toMatchObject({ kind: 'delete', asked: { chart: { id: 'a', revision: 3 } } });
        const p = h.dialogs.submitDelete();
        expect(h.ops('charts.delete')[1].payload).toEqual({ id: 'a', revision: 3 });
        h.ops('charts.delete')[1].resolve({ ok: true });
        await p;
        expect(h.state.saved).toBeNull();
        expect(h.said.toasts).toContain('Chart deleted. What is on screen is kept as an unsaved chart.');
        expect(h.said.nav).toContain(null);
    });

    test('from the clean-up list while opens were lost, a delete only warns and is made at once', async () => {
        const h = harness();
        h.dialogs.openDeleteListed({ id: 'b', title: 'Kiln', revision: 4 }, 'carol', { opensLostSince: T0 - 3_600_000, listedAt: T0 - 5 });
        expect(h.state.dialog).toMatchObject({ kind: 'deleteListed', opensLostSince: T0 - 3_600_000 });
        const p = h.dialogs.submitDeleteListed();
        expect(h.ops('charts.delete')[0].payload).toEqual({ id: 'b', revision: 4, listedAt: T0 - 5 });
        h.ops('charts.delete')[0].resolve({ ok: true });
        await p;
        expect(h.state.dialog).toBeNull();
    });

    test('a chart deleted is gone at once from the list, the clean-up list and Favourites', async () => {
        const h = harness();
        h.state.charts = [record('b') as any, record('c') as any];
        h.state.unused = { items: [record('b') as any], since: T0, countingSince: T0, truncated: false, error: null, listedAt: T0 - 5 };
        h.state.favourites = [{ id: 'b', status: 'ok', starredAt: T0 - 9, chart: record('b') as any },
            { id: 'c', status: 'ok', starredAt: T0 - 8, chart: record('c') as any }];
        h.dialogs.openDeleteListed({ id: 'b', title: 'Kiln', revision: 4 }, 'carol');
        const p = h.dialogs.submitDeleteListed();
        h.ops('charts.delete')[0].resolve({ id: 'b', revision: 4, deletedAt: T0 });
        await p;
        expect(h.state.charts!.map((c) => c.id)).toEqual(['c']);
        expect(h.state.unused!.items).toEqual([]);
        // (A removed favourite, as the list read again says: no row of the chart is left to focus.)
        expect(h.state.favourites).toEqual([{ id: 'b', status: 'removed', starredAt: T0 - 9, removedAt: T0, clearable: false },
            { id: 'c', status: 'ok', starredAt: T0 - 8, chart: record('c') }]);
    });

    test('from the clean-up list a delete names the time it was read, and a refusal reads the list again', async () => {
        const h = harness();
        h.state.unused = { items: [record('b') as any], since: T0, countingSince: T0, truncated: false, error: null, listedAt: T0 - 5 };
        h.dialogs.openDeleteListed({ id: 'b', title: 'Kiln', revision: 4 }, 'carol', { opensLostSince: null, listedAt: T0 - 5 });
        const p = h.dialogs.submitDeleteListed();
        expect(h.ops('charts.delete')[0].payload).toEqual({ id: 'b', revision: 4, listedAt: T0 - 5 });
        const lists = h.ops('charts.list').length;
        h.ops('charts.delete')[0].reject(Object.assign(new Error('This chart was opened since the list was read, so it is in use: nothing was deleted.'), { code: 'conflict' }));
        await p;
        expect(h.state.dialogError).toContain('opened since the list was read');
        // (The list read again, and with it the clean-up list it shows.)
        expect(h.ops('charts.list').length).toBeGreaterThan(lists);
        // The chart on screen from that list: the toolbar's Delete names it too, and a refusal reads the list again.
        h.state.saved = h.savedOf('a');
        h.dialogs.openDeleteListed({ id: 'a', title: 'a', revision: 1 }, null, { opensLostSince: null, listedAt: T0 - 5 });
        const q = h.dialogs.submitDelete();
        expect(h.ops('charts.delete')[1].payload).toEqual({ id: 'a', revision: 1, listedAt: T0 - 5 });
        const before = h.ops('charts.list').length;
        h.ops('charts.delete')[1].reject(Object.assign(new Error('This chart was opened since the list was read, so it is in use: nothing was deleted.'), { code: 'conflict' }));
        await q;
        expect(h.ops('charts.list').length).toBeGreaterThan(before);
        // From the list itself (no clean-up): no time named.
        h.dialogs.openDeleteListed({ id: 'c', title: 'c', revision: 2 }, null);
        void h.dialogs.submitDeleteListed();
        expect(h.ops('charts.delete')[2].payload).toEqual({ id: 'c', revision: 2 });
    });

    test('a clean-up delete refused as busy keeps its dialog for a retry and reads no list again, from a row or the toolbar', async () => {
        const h = harness();
        h.state.unused = { items: [record('b') as any], since: T0, countingSince: T0, truncated: false, error: null, listedAt: T0 - 5 };
        const busy = () => Object.assign(new Error('The chart database was busy or did not answer in time while this chart\'s '
            + 'opens were read: nothing was deleted. Try again in a moment.'), { code: 'busy' });
        h.dialogs.openDeleteListed({ id: 'b', title: 'Kiln', revision: 4 }, 'carol', { opensLostSince: null, listedAt: T0 - 5 });
        const lists = h.ops('charts.list').length;
        const p = h.dialogs.submitDeleteListed();
        h.ops('charts.delete')[0].reject(busy());
        await p;
        await settle();
        // (Nothing was written: the dialog stays with why, ready to try again, and no list read takes the turn.)
        expect(h.state.dialog).toMatchObject({ kind: 'deleteListed' });
        expect(h.state.dialogBusy).toBe(false);
        expect(h.state.dialogError).toContain('Try again in a moment');
        expect(h.ops('charts.list')).toHaveLength(lists);
        expect(h.state.unused!.items).toHaveLength(1);
        // The retry goes through: deleted, and the lists read again then.
        const q = h.dialogs.submitDeleteListed();
        expect(h.ops('charts.delete')[1].payload).toEqual({ id: 'b', revision: 4, listedAt: T0 - 5 });
        h.ops('charts.delete')[1].resolve({ id: 'b', revision: 4, deletedAt: T0 });
        await q;
        expect(h.ops('charts.list').length).toBeGreaterThan(lists);
        // The toolbar's Delete of a chart the clean-up list names: the same.
        h.state.saved = h.savedOf('a');
        h.dialogs.openDeleteListed({ id: 'a', title: 'a', revision: 1 }, null, { opensLostSince: null, listedAt: T0 - 5 });
        const before = h.ops('charts.list').length;
        const r = h.dialogs.submitDelete();
        h.ops('charts.delete')[2].reject(busy());
        await r;
        await settle();
        expect(h.state.dialogError).toContain('Try again in a moment');
        expect(h.ops('charts.list')).toHaveLength(before);
    });

    test('the toolbar\'s Delete of a chart the clean-up list on screen lists is checked as one from its row', async () => {
        const h = harness();
        h.state.saved = h.savedOf('a');
        h.state.unused = { items: [record('a') as any], since: T0, countingSince: T0, truncated: false, error: null,
            listedAt: T0 - 5, opensLostSince: T0 - 50 };
        h.dialogs.openDelete();
        expect(h.state.dialog).toMatchObject({ kind: 'delete', listedAt: T0 - 5, opensLostSince: T0 - 50 });
        // (Opens were lost since: said, and made at once, as from the row.)
        void h.dialogs.submitDelete();
        expect(h.ops('charts.delete')[0].payload).toEqual({ id: 'a', revision: 1, listedAt: T0 - 5 });
        // A chart the clean-up list does not list: a plain delete.
        const k = harness();
        k.state.saved = k.savedOf('a');
        k.state.unused = { items: [record('b') as any], since: T0, countingSince: T0, truncated: false, error: null, listedAt: T0 - 5 };
        k.dialogs.openDelete();
        void k.dialogs.submitDelete();
        expect(k.ops('charts.delete')[0].payload).toEqual({ id: 'a', revision: 1 });
    });

    test('a delete the view turned read-only since is closed and never made', async () => {
        const h = harness();
        h.dialogs.openDeleteListed({ id: 'b', title: 'Kiln', revision: 4 }, 'carol');
        const d = h.state.dialog;
        h.setReadOnly(true);
        expect(h.state.dialog).toBeNull();
        // (Submitted before the chart could close it: refused all the same.)
        h.state.dialog = d;
        await h.dialogs.submitDeleteListed();
        h.state.saved = h.savedOf('a');
        h.state.dialog = { kind: 'delete', asked: { gen: 0, chart: { id: 'a', title: 'a', revision: 1 } } } as SavedDialog;
        await h.dialogs.submitDelete();
        expect(h.ops('charts.delete')).toHaveLength(0);
        expect(h.state.dialog).toBeNull();
    });

    test('a delete answered after a switch of configuration says the delete and touches neither list nor chart', async () => {
        const h = harness();
        h.state.unused = { items: [record('b') as any], since: T0, countingSince: T0, truncated: false, error: null };
        h.dialogs.openDeleteListed({ id: 'b', title: 'Kiln', revision: 4 }, 'carol');
        const p = h.dialogs.submitDeleteListed();
        h.switchConfig();
        // (The new configuration's chart on screen has the same id by chance.)
        h.state.saved = h.savedOf('b');
        h.state.unused = { items: [record('b') as any], since: T0, countingSince: T0, truncated: false, error: null };
        const lists = h.ops('charts.list').length;
        h.ops('charts.delete')[0].resolve({ ok: true });
        await p;
        await settle();
        expect(h.said.toasts).toContain('"Kiln" was deleted.');
        expect(h.state.saved!.id).toBe('b');
        expect(h.state.notice).toBeNull();
        expect(h.state.unused!.items).toHaveLength(1);
        expect(h.ops('charts.list')).toHaveLength(lists);
        // (The toolbar's Delete the same.)
        h.dialogs.openDelete();
        const q = h.dialogs.submitDelete();
        h.switchConfig();
        h.ops('charts.delete')[1].resolve({ ok: true });
        await q;
        await settle();
        expect(h.ops('charts.list')).toHaveLength(lists);
    });
});

describe('the clean-up list is read again', () => {
    const unusedShown = (h: ReturnType<typeof harness>) => {
        h.state.unused = { items: [record('b') as any, record('c') as any], since: T0, countingSince: T0, truncated: false, error: null };
    };
    const unusedReads = (h: ReturnType<typeof harness>) => h.ops('charts.list').filter((x) => x.payload.unused === true);

    test('with every list read while it is shown, keeping what it listed until the answer', async () => {
        const h = harness();
        unusedShown(h);
        const p = h.savedCharts.load();
        h.ops('charts.list')[0].resolve({ items: [] });
        await p;
        await settle();
        expect(unusedReads(h)).toHaveLength(1);
        expect(h.state.unused!.items).toHaveLength(2);
        unusedReads(h)[0].resolve({ items: [record('c')], unusedSince: T0, countingSince: T0, opensLostSince: T0 + 5 });
        await settle();
        expect(h.state.unused).toMatchObject({ items: [{ id: 'c' }], opensLostSince: T0 + 5 });
    });

    test('after a refused delete from the list, and after the toolbar\'s Delete', async () => {
        const h = harness();
        unusedShown(h);
        h.dialogs.openDeleteListed({ id: 'b', title: 'Kiln', revision: 4 }, 'carol');
        const p = h.dialogs.submitDeleteListed();
        h.ops('charts.delete')[0].reject(Object.assign(new Error('It was saved again since.'), { code: 'conflict' }));
        await p;
        h.ops('charts.list')[0].resolve({ items: [] });
        await settle();
        expect(unusedReads(h)).toHaveLength(1);
        unusedReads(h)[0].resolve({ items: [] });
        await settle();
        h.state.saved = h.savedOf('a');
        h.dialogs.openDelete();
        const q = h.dialogs.submitDelete();
        h.ops('charts.delete')[1].resolve({ ok: true });
        await q;
        h.ops('charts.list').filter((x) => !x.payload.unused)[1].resolve({ items: [] });
        await settle();
        expect(unusedReads(h)).toHaveLength(2);
    });

    test('a list that fails reads it again, and Refresh reads it once the list answered', async () => {
        const h = harness();
        unusedShown(h);
        const lists = () => h.ops('charts.list').filter((x) => !x.payload.unused);
        void h.savedCharts.load();
        lists()[0].reject(new Error('The chart database is down.'));
        await settle();
        expect(h.state.chartsError).toContain('down');
        expect(unusedReads(h)).toHaveLength(1);
        unusedReads(h)[0].resolve({ items: [record('b')], unusedSince: T0, countingSince: T0 });
        await settle();
        expect(h.state.unused!.items).toHaveLength(1);
        // Refresh: read once the list answered, failed too, never beside it (one turn of open counts a database).
        h.savedCharts.refresh();
        expect(unusedReads(h)).toHaveLength(1);
        lists()[1].reject(new Error('The chart database is down.'));
        await settle();
        expect(unusedReads(h)).toHaveLength(2);
        unusedReads(h)[1].resolve({ items: [] });
        await settle();
        expect(h.state.unused!.items).toEqual([]);
    });

    test('an answer read while a star change was on its way is not shown', async () => {
        const h = harness();
        unusedShown(h);
        const p = h.savedCharts.loadUnused();
        h.savedCharts.star('c', true);
        unusedReads(h)[0].resolve({ items: [] });
        await p;
        expect(h.state.unused!.items).toHaveLength(2);
    });
});

describe('the usage dialog', () => {
    const usage = { status: 'ok', owner: 'bob', weeks: [], opens: 3, viewers: 2, lastOpened: T0 };

    test('its answer goes into the dialog that asked', async () => {
        const h = harness();
        h.dialogs.openUsage('b', 'Kiln');
        expect(h.state.dialog).toMatchObject({ kind: 'usage', id: 'b', usage: null, error: null });
        h.ops('charts.usage')[0].resolve(usage);
        await settle();
        expect(h.state.dialog).toMatchObject({ kind: 'usage', id: 'b', usage: { opens: 3 } });
    });

    test('closed, or another opened, before its answer: the answer is dropped', async () => {
        const h = harness();
        h.dialogs.openUsage('b', 'Kiln');
        h.state.dialog = null;
        h.ops('charts.usage')[0].resolve(usage);
        await settle();
        expect(h.state.dialog).toBeNull();
        h.dialogs.openUsage('b', 'Kiln');
        h.dialogs.openUsage('b', 'Kiln');
        h.ops('charts.usage')[1].reject(new Error('late'));
        await settle();
        expect(h.state.dialog).toMatchObject({ usage: null, error: null });
        h.ops('charts.usage')[2].reject(new Error('The gateway did not answer.'));
        await settle();
        expect(h.state.dialog).toMatchObject({ error: expect.stringContaining('did not answer') });
    });

    test('counts busy: read again while it is open, at 3, 10 and 30 s, saying so, then to try again later', async () => {
        const h = harness();
        const busy = { status: 'ok', owner: 'bob', problem: 'Open counts are being read already; try again later.', busy: true };
        h.dialogs.openUsage('b', 'Kiln');
        h.ops('charts.usage')[0].resolve(busy);
        await settle();
        expect(h.state.dialog).toMatchObject({ usage: { problem: USAGE_BUSY_AGAIN } });
        for (const [i, wait] of COUNTS_BUSY_RETRY_MS.entries()) {
            jest.advanceTimersByTime(wait - 1);
            expect(h.ops('charts.usage')).toHaveLength(i + 1);
            jest.advanceTimersByTime(COUNTS_BUSY_JITTER_MS);
            expect(h.ops('charts.usage')).toHaveLength(i + 2);
            h.ops('charts.usage')[i + 1].resolve(busy);
            await settle();
        }
        expect(h.state.dialog).toMatchObject({ usage: { problem: USAGE_BUSY_LATER } });
        jest.advanceTimersByTime(10 * 31_000);
        expect(h.ops('charts.usage')).toHaveLength(4);
    });

    test('counts busy, then a read again that fails: only its error, the busy line gone', async () => {
        const h = harness();
        h.dialogs.openUsage('b', 'Kiln');
        h.ops('charts.usage')[0].resolve({ status: 'ok', owner: 'bob', problem: 'busy', busy: true });
        await settle();
        expect(h.state.dialog).toMatchObject({ usage: { problem: USAGE_BUSY_AGAIN } });
        jest.advanceTimersByTime(COUNTS_BUSY_RETRY_MS[0] + COUNTS_BUSY_JITTER_MS);
        h.ops('charts.usage')[1].reject(new Error('The gateway did not answer.'));
        await settle();
        expect(h.state.dialog).toMatchObject({ usage: null, error: expect.stringContaining('did not answer') });
    });

    test('counts busy, then read: the weeks shown', async () => {
        const h = harness();
        h.dialogs.openUsage('b', 'Kiln');
        h.ops('charts.usage')[0].resolve({ status: 'ok', owner: 'bob', problem: 'busy', busy: true });
        await settle();
        jest.advanceTimersByTime(COUNTS_BUSY_RETRY_MS[0] + COUNTS_BUSY_JITTER_MS);
        h.ops('charts.usage')[1].resolve(usage);
        await settle();
        expect(h.state.dialog).toMatchObject({ usage: { opens: 3 } });
        expect((h.state.dialog as any).usage.problem).toBeUndefined();
    });

    test.each(['closed', 'another chart'] as const)('counts busy and the dialog %s: no read again', async (what) => {
        const h = harness();
        h.dialogs.openUsage('b', 'Kiln');
        h.ops('charts.usage')[0].resolve({ status: 'ok', owner: 'bob', problem: 'busy', busy: true });
        await settle();
        if (what === 'closed') h.state.dialog = null;
        else h.show(h.savedOf('c'));
        jest.advanceTimersByTime(10 * 31_000);
        expect(h.ops('charts.usage')).toHaveLength(1);
    });

    test.each(['another chart', 'another configuration'] as const)('%s on screen closes it, and its answer is dropped', async (what) => {
        const h = harness();
        h.dialogs.openUsage('b', 'Kiln');
        if (what === 'another chart') h.show(h.savedOf('c'));
        else h.switchConfig();
        expect(h.state.dialog).toBeNull();
        h.ops('charts.usage')[0].resolve(usage);
        await settle();
        expect(h.state.dialog).toBeNull();
    });
});

describe('recently deleted', () => {
    const deleted = (id: string, over: Record<string, unknown> = {}) => ({ id, title: id, tags: [], owner: 'bob', mine: true,
        revision: 2, deletedAt: T0 - 1000, deletedByYou: true, canRestore: true, ...over });

    test('is read while the Charts tab shows, again with every list, and put away', async () => {
        const h = harness();
        void h.savedCharts.loadDeleted();
        expect(h.state.deleted).toEqual({ items: null, more: false, restoreDays: 30, error: null, restoring: [], reading: true });
        h.ops('charts.deleted')[0].resolve({ items: [deleted('a')], restoreDays: 30 });
        await settle();
        expect(h.state.deleted!.items).toHaveLength(1);
        expect(h.state.deleted!.reading).toBeFalsy();
        void h.savedCharts.load();
        h.ops('charts.list')[0].resolve({ items: [] });
        await settle();
        expect(h.ops('charts.deleted')).toHaveLength(2);
        void h.savedCharts.loadDeleted(true);
        expect(h.state.deleted).toBeNull();
        // (An answer after it was put away is not shown.)
        h.ops('charts.deleted')[1].resolve({ items: [deleted('a')] });
        await settle();
        expect(h.state.deleted).toBeNull();
    });

    test('says while a read of it is on its way, the first, one after a failure and two at once alike', async () => {
        const h = harness();
        void h.savedCharts.loadDeleted();
        expect(h.state.deleted!.reading).toBe(true);
        h.ops('charts.deleted')[0].reject(new Error('down'));
        await settle();
        expect(h.state.deleted!.error).toBe('down');
        expect(h.state.deleted!.reading).toBeFalsy();
        // (Read again after the failure: on its way until it is answered.)
        void h.savedCharts.loadDeleted();
        expect(h.state.deleted!.reading).toBe(true);
        void h.savedCharts.loadDeleted();
        h.ops('charts.deleted')[1].resolve({ items: [deleted('a')], restoreDays: 30 });
        await settle();
        // (One answered, one still on its way.)
        expect(h.state.deleted!.reading).toBe(true);
        h.ops('charts.deleted')[2].resolve({ items: [deleted('a')], restoreDays: 30 });
        await settle();
        expect(h.state.deleted!.reading).toBeFalsy();
        expect(h.state.deleted!.readAt).toEqual(expect.any(Number));
    });

    test('counts each row\'s restore days down from its own page\'s gateway time, on the monotonic clock', async () => {
        const h = harness();
        const end = T0 - 1000 + 30 * 86_400_000;
        void h.savedCharts.loadDeleted();
        // (The gateway put the first page together an hour before the end; it came at 1,000 on the monotonic clock.)
        h.ops('charts.deleted')[0].resolve({ items: [deleted('a')], more: true, restoreDays: 30, now: end - 3_600_000 });
        await settle();
        expect(h.state.deleted!.items![0].restoreEnds).toBe(1_000 + 3_600_000);
        // (Ten minutes on, a page of Show more with its own gateway time.)
        h.wait(600_000);
        void h.savedCharts.loadMoreDeleted();
        await settle();
        // (Reopened long after it was read while that page is on its way: no second read.)
        expect(h.state.deleted!.loadingMore).toBe(true);
        expect(readsOnOpen(h.state.deleted, 1_000 + 3_600_000 * 24)).toBe(false);
        h.ops('charts.deleted')[1].resolve({ items: [deleted('b', { deletedAt: T0 - 2000 })], more: false, now: end - 3_000_000 });
        await settle();
        const b = h.state.deleted!.items!.find((c) => c.id === 'b')!;
        expect(b.restoreEnds).toBe(601_000 + (end - 1000) - (end - 3_000_000));
        // (A gateway that says no time: its rows are never disabled by time.)
        void h.savedCharts.loadDeleted();
        h.ops('charts.deleted')[2].resolve({ items: [deleted('a'), deleted('b', { deletedAt: T0 - 2000 })], restoreDays: 30 });
        await settle();
        expect(h.state.deleted!.items!.map((c) => c.restoreEnds)).toEqual([undefined, undefined]);
    });

    test('restores a chart: gone from the list at once, the lists read again, said', async () => {
        const h = harness();
        void h.savedCharts.loadDeleted();
        h.ops('charts.deleted')[0].resolve({ items: [deleted('a'), deleted('b')], restoreDays: 30 });
        await settle();
        const p = h.savedCharts.restore({ id: 'a', title: 'Kiln', deletedAt: T0 - 1000, revision: 2 });
        expect(h.state.deleted!.restoring).toEqual(['a']);
        // (The deletion the row showed: the gateway restores only that one.)
        expect(h.ops('charts.restore')[0].payload).toEqual({ id: 'a', deletedAt: T0 - 1000, revision: 2 });
        h.ops('charts.restore')[0].resolve({ id: 'a' });
        expect(await p).toEqual({ chart: null, hidden: false });
        expect(h.state.deleted!.items!.map((c) => c.id)).toEqual(['b']);
        expect(h.state.deleted!.restoring).toEqual([]);
        expect(h.said.toasts).toContain('"Kiln" was restored.');
        expect(h.ops('charts.list')).toHaveLength(1);
    });

    test('a read of the list asked before a restore and answered after it never brings the row back', async () => {
        const h = harness();
        void h.savedCharts.loadDeleted();
        h.ops('charts.deleted')[0].resolve({ items: [deleted('a'), deleted('b')], more: true });
        await settle();
        // A read of the whole list and a page after it, both on their way when the restore is answered.
        void h.savedCharts.loadDeleted();
        const p = h.savedCharts.restore({ id: 'a', title: 'Kiln', deletedAt: T0 - 1000, revision: 2 });
        h.ops('charts.restore')[0].resolve({ id: 'a' });
        await p;
        expect(h.state.deleted!.items!.map((c) => c.id)).toEqual(['b']);
        // (Its answer, read before the restore, still holds the row: dropped.)
        h.ops('charts.deleted')[1].resolve({ items: [deleted('a'), deleted('b')], more: true });
        await settle();
        expect(h.state.deleted!.items!.map((c) => c.id)).toEqual(['b']);
        // The read the restore asked for answers as the gateway lists them now.
        h.ops('charts.list')[0].resolve({ items: [] });
        await settle();
        const reads = h.ops('charts.deleted');
        expect(reads).toHaveLength(3);
        reads[2].resolve({ items: [deleted('b')], more: true });
        await settle();
        expect(h.state.deleted!.items!.map((c) => c.id)).toEqual(['b']);
        // A page asked before a restore (a delete's Undo) whose answer still holds the restored chart: left out.
        void h.savedCharts.loadMoreDeleted();
        await settle();
        const more = h.ops('charts.deleted')[3];
        expect(more.payload).toEqual({ after: { deletedAt: T0 - 1000, id: 'b' } });
        const undo = h.savedCharts.restore({ id: 'z', title: 'Oven', deletedAt: T0 - 1500, revision: 4 }, false);
        h.ops('charts.restore')[1].resolve({ id: 'z' });
        await undo;
        more.resolve({ items: [deleted('z', { deletedAt: T0 - 1500 }), deleted('c')], more: false });
        await settle();
        expect(h.state.deleted!.items!.map((c) => c.id)).toEqual(['b', 'c']);
    });

    test('a refused restore says why and reads the lists again', async () => {
        const h = harness();
        void h.savedCharts.loadDeleted();
        h.ops('charts.deleted')[0].resolve({ items: [deleted('a')] });
        await settle();
        const p = h.savedCharts.restore({ id: 'a', title: 'Kiln', deletedAt: T0 - 1000, revision: 2 });
        h.ops('charts.restore')[0].reject(Object.assign(new Error('This chart was deleted more than 30 days ago and can no longer be restored.'),
            { code: 'conflict' }));
        expect(await p).toBeNull();
        expect(h.said.toasts[h.said.toasts.length - 1]).toContain('was not restored: This chart was deleted more than 30 days ago');
        expect(h.state.deleted!.restoring).toEqual([]);
        expect(h.ops('charts.list')).toHaveLength(1);
    });

    test('a restore that timed out says only that it may still have been made and reads the lists again', async () => {
        const h = harness();
        void h.savedCharts.loadDeleted();
        h.ops('charts.deleted')[0].resolve({ items: [deleted('a')] });
        await settle();
        const p = h.savedCharts.restore({ id: 'a', title: 'Kiln', deletedAt: T0 - 1000, revision: 2 });
        h.ops('charts.restore')[0].reject(Object.assign(new Error(timeoutText('charts.restore')), { code: 'timeout' }));
        expect(await p).toBeNull();
        const said = h.said.toasts[h.said.toasts.length - 1];
        expect(said).toBe(`Restoring "Kiln": ${timeoutText('charts.restore')}`);
        expect(said).not.toContain('not restored');
        expect(h.ops('charts.list')).toHaveLength(1);
    });

    test('"Show more" adds the next page after the last row shown', async () => {
        const h = harness();
        void h.savedCharts.loadDeleted();
        h.ops('charts.deleted')[0].resolve({ items: [deleted('a'), deleted('b', { deletedAt: T0 - 2000 })], more: true });
        await settle();
        expect(h.state.deleted!.more).toBe(true);
        void h.savedCharts.loadMoreDeleted();
        expect(h.state.deleted!.loadingMore).toBe(true);
        // (A second click while it is on its way asks nothing.)
        void h.savedCharts.loadMoreDeleted();
        expect(h.ops('charts.deleted')).toHaveLength(2);
        expect(h.ops('charts.deleted')[1].payload).toEqual({ after: { deletedAt: T0 - 2000, id: 'b' } });
        h.ops('charts.deleted')[1].resolve({ items: [deleted('b'), deleted('c')], more: false });
        await settle();
        expect(h.state.deleted!.items!.map((c) => c.id)).toEqual(['a', 'b', 'c']);
        expect(h.state.deleted!.more).toBe(false);
        expect(h.state.deleted!.loadingMore).toBe(false);
    });

    test('a delete\'s toast undoes it: that deletion restored, the copy on screen attached to it again, edits kept', async () => {
        for (const edited of [false, true]) {
            const h = harness();
            const before = { ...h.savedOf('a', 3), title: 'Kiln' };
            h.state.saved = before;
            h.dialogs.openDelete();
            const p = h.dialogs.submitDelete();
            h.ops('charts.delete')[0].resolve({ id: 'a', revision: 3, deletedAt: T0 - 50 });
            await p;
            await settle();
            expect(h.state.saved).toBeNull();
            const undo = h.said.actions[h.said.actions.length - 1];
            expect(undo?.label).toBe('Undo');
            // (Changed on screen after the delete: kept, and shown as a change from the chart as saved.)
            const onScreen = edited ? { ...h.state.chart, live: !h.state.chart.live } : h.state.chart;
            h.state.chart = onScreen;
            undo!.run();
            expect(h.ops('charts.restore')[0].payload).toEqual({ id: 'a', deletedAt: T0 - 50, revision: 3 });
            h.ops('charts.restore')[0].resolve({ id: 'a', chart: { ...record('a', 4, 'Kiln'), updatedAt: T0 } });
            await settle();
            expect(h.said.toasts).toContain('"Kiln" was restored.');
            // Nothing asked for, nothing replaced: the chart on screen is the same, now saved chart a at its new revision.
            expect(h.ops('charts.open').filter((o) => o.payload.shown)).toHaveLength(0);
            expect(h.state.chart).toBe(onScreen);
            expect(h.state.saved).toMatchObject({ id: 'a', revision: 4, title: 'Kiln' });
            expect(h.state.saved!.state).toBe(before.state);
            expect(h.said.nav[h.said.nav.length - 1]).toBe('a');
        }
    });

    test('Undo answered with the acknowledgement alone still attaches the copy on screen, at the deletion\'s revision and one', async () => {
        for (const edited of [false, true]) {
            const h = harness();
            const before = { ...h.savedOf('a', 3), title: 'Kiln' };
            h.state.saved = before;
            h.dialogs.openDelete();
            const p = h.dialogs.submitDelete();
            h.ops('charts.delete')[0].resolve({ id: 'a', revision: 3, deletedAt: T0 - 50 });
            await p;
            await settle();
            const undo = h.said.actions[h.said.actions.length - 1];
            const onScreen = edited ? { ...h.state.chart, live: !h.state.chart.live } : h.state.chart;
            h.state.chart = onScreen;
            undo!.run();
            // (Committed, its fuller answer missing: `{id}` only.)
            h.ops('charts.restore')[0].resolve({ id: 'a' });
            await settle();
            expect(h.said.toasts).toContain('"Kiln" was restored.');
            expect(h.ops('charts.open').filter((o) => o.payload.shown)).toHaveLength(0);
            expect(h.state.chart).toBe(onScreen);
            expect(h.state.saved).toMatchObject({ id: 'a', revision: 4, title: 'Kiln' });
            // (Its stored state the deletion's: so an edit made since shows as Changed.)
            expect(h.state.saved!.state).toBe(before.state);
            expect(h.said.nav[h.said.nav.length - 1]).toBe('a');
        }
    });

    test('Undo only restores once another chart was asked for or shown, or the answer holds no chart', async () => {
        for (const meanwhile of ['asked', 'shown', 'hidden'] as const) {
            const h = harness();
            h.state.saved = { ...h.savedOf('a', 3), title: 'Kiln' };
            h.dialogs.openDelete();
            const p = h.dialogs.submitDelete();
            h.ops('charts.delete')[0].resolve({ id: 'a', revision: 3, deletedAt: T0 - 50 });
            await p;
            await settle();
            const undo = h.said.actions[h.said.actions.length - 1];
            if (meanwhile === 'asked') h.ask();
            if (meanwhile === 'shown') h.show(null);
            undo!.run();
            h.ops('charts.restore')[0].resolve(meanwhile === 'hidden' ? { chart: { id: 'a', hidden: true } }
                : { id: 'a', chart: { ...record('a', 4, 'Kiln'), updatedAt: T0 } });
            await settle();
            expect(h.state.saved).toBeNull();
            expect(h.said.toasts[h.said.toasts.length - 1]).toBe('"Kiln" was restored: open it from the Charts tab.');
        }
    });

    test('Undo is refused once the view is read-only, asked when it is clicked', async () => {
        const h = harness();
        h.state.saved = { ...h.savedOf('a', 3), title: 'Kiln' };
        h.dialogs.openDelete();
        const p = h.dialogs.submitDelete();
        h.ops('charts.delete')[0].resolve({ id: 'a', revision: 3, deletedAt: T0 - 50 });
        await p;
        const undo = h.said.actions[h.said.actions.length - 1];
        h.setReadOnly(true);
        undo!.run();
        await settle();
        expect(h.ops('charts.restore')).toHaveLength(0);
        expect(h.said.toasts[h.said.toasts.length - 1]).toBe('"Kiln" was not restored: the chart is read-only now.');
    });

    test('a list read again after "Show more" keeps its page: it reads as many as are listed when it is answered', async () => {
        const h = harness();
        void h.savedCharts.loadDeleted();
        h.ops('charts.deleted')[0].resolve({ items: [deleted('a'), deleted('b', { deletedAt: T0 - 2000 })], more: true });
        await settle();
        // "Show more", then the list read again (a list read meanwhile) before either is answered.
        void h.savedCharts.loadMoreDeleted();
        void h.savedCharts.loadDeleted();
        expect(h.ops('charts.deleted')).toHaveLength(3);
        h.ops('charts.deleted')[1].resolve({ items: [deleted('c', { deletedAt: T0 - 3000 })], more: true });
        await settle();
        expect(h.state.deleted!.items!.map((c) => c.id)).toEqual(['a', 'b', 'c']);
        // The read again: its first page, then the next, as many as are listed now.
        h.ops('charts.deleted')[2].resolve({ items: [deleted('a'), deleted('b', { deletedAt: T0 - 2000 })], more: true });
        await settle();
        expect(h.ops('charts.deleted')[3].payload).toEqual({ after: { deletedAt: T0 - 2000, id: 'b' } });
        h.ops('charts.deleted')[3].resolve({ items: [deleted('c', { deletedAt: T0 - 3000 })], more: true });
        await settle();
        expect(h.state.deleted!.items!.map((c) => c.id)).toEqual(['a', 'b', 'c']);
        expect(h.state.deleted!.more).toBe(true);
        expect(h.state.deleted!.loadingMore).toBe(false);
    });

    test('"Show more" asked while the list is read again waits for it and reads on after the row it ends with', async () => {
        const h = harness();
        void h.savedCharts.loadDeleted();
        h.ops('charts.deleted')[0].resolve({ items: [deleted('a'), deleted('b', { deletedAt: T0 - 2000 })], more: true });
        await settle();
        // Read again, then "Show more" before it is answered: nothing more is asked meanwhile.
        void h.savedCharts.loadDeleted();
        void h.savedCharts.loadMoreDeleted();
        await settle();
        expect(h.ops('charts.deleted')).toHaveLength(2);
        expect(h.state.deleted!.loadingMore).toBe(true);
        // The rows moved meanwhile: a chart deleted since comes first, and b is now on the next page.
        h.ops('charts.deleted')[1].resolve({ items: [deleted('n', { deletedAt: T0 - 500 }), deleted('a')], more: true });
        await settle();
        expect(h.ops('charts.deleted')).toHaveLength(3);
        expect(h.ops('charts.deleted')[2].payload).toEqual({ after: { deletedAt: T0 - 1000, id: 'a' } });
        expect(h.state.deleted!.loadingMore).toBe(true);
        h.ops('charts.deleted')[2].resolve({ items: [deleted('b', { deletedAt: T0 - 2000 }), deleted('c', { deletedAt: T0 - 3000 })],
            more: false });
        await settle();
        expect(h.state.deleted!.items!.map((c) => c.id)).toEqual(['n', 'a', 'b', 'c']);
        expect(h.state.deleted!.more).toBe(false);
        expect(h.state.deleted!.loadingMore).toBe(false);
        // A read again that ends the list: "Show more" waiting for it asks nothing.
        h.state.deleted = { ...h.state.deleted!, more: true };
        void h.savedCharts.loadDeleted();
        void h.savedCharts.loadMoreDeleted();
        h.ops('charts.deleted')[3].resolve({ items: [deleted('n', { deletedAt: T0 - 500 }), deleted('a')], more: false });
        await settle();
        expect(h.ops('charts.deleted')).toHaveLength(4);
        expect(h.state.deleted!.items!.map((c) => c.id)).toEqual(['n', 'a']);
        expect(h.state.deleted!.loadingMore).toBe(false);
    });

    test('Undo of a row\'s delete of the chart on screen at another revision attaches the copy to the restored chart as stored', async () => {
        const h = harness();
        // On screen at revision 2; the list shows revision 3, saved since by someone else.
        const before = { ...h.savedOf('a', 2), title: 'Kiln' };
        h.state.saved = before;
        h.dialogs.openDeleteListed({ id: 'a', title: 'Kiln', revision: 3 }, 'carol');
        const p = h.dialogs.submitDeleteListed();
        h.ops('charts.delete')[0].resolve({ id: 'a', revision: 3, deletedAt: T0 - 50 });
        await p;
        await settle();
        expect(h.state.saved).toBeNull();
        expect(h.said.toasts).toContain('Chart deleted. What is on screen is kept as an unsaved chart. Also in Recently deleted for 30 days.');
        const onScreen = h.state.chart;
        const undo = h.said.actions[h.said.actions.length - 1];
        expect(undo?.label).toBe('Undo');
        undo!.run();
        h.ops('charts.restore')[0].resolve({ id: 'a', chart: { ...record('a', 4, 'Kiln'), updatedAt: T0 } });
        await settle();
        // The stored state read, not opened: nothing counted, nothing on screen replaced.
        const reads = h.ops('charts.open');
        expect(reads.map((o) => o.payload)).toEqual([{ id: 'a' }]);
        reads[0].resolve({ status: 'ok', chart: record('a', 4, 'Kiln') });
        await settle();
        expect(h.state.chart).toBe(onScreen);
        expect(h.state.saved).toMatchObject({ id: 'a', revision: 4, title: 'Kiln' });
        expect(h.state.saved!.state).not.toBe(before.state);
        expect(h.said.nav[h.said.nav.length - 1]).toBe('a');
        expect(h.said.toasts).toContain('"Kiln" was restored.');
    });

    test('a delete answered without the deletion offers no Undo', async () => {
        const h = harness();
        h.dialogs.openDeleteListed({ id: 'b', title: 'Kiln', revision: 4 }, null);
        const p = h.dialogs.submitDeleteListed();
        h.ops('charts.delete')[0].resolve({ id: 'b' });
        await p;
        expect(h.said.toasts).toContain('"Kiln" was deleted.');
        expect(h.said.actions[h.said.actions.length - 1]).toBeUndefined();
    });

    test('a switch of configuration puts it away', () => {
        const h = harness();
        void h.savedCharts.loadDeleted();
        h.switchConfig();
        expect(h.state.deleted).toBeNull();
    });
});

describe('a saved chart left on screen', () => {
    const MIN = 60_000;
    const HOUR = 60 * MIN;
    const DAY = 24 * HOUR;
    const dailies = (h: ReturnType<typeof harness>) => h.ops('charts.open').filter((o) => o.payload.daily);
    /** Opened (counted as an open) and on screen. */
    async function opened(opts: { jitter?: number } = {}) {
        const h = harness(opts);
        const p = h.savedCharts.open('a');
        h.ops('charts.open')[0].resolve({ status: 'ok', chart: record('a') });
        await p;
        h.state.saved = h.savedOf('a');
        return h;
    }
    /** Ticks every 5 s for `ms` on the monotonic clock, each daily open answered at once. */
    async function run(h: ReturnType<typeof harness>, ms: number) {
        for (let t = 0; t < ms; t += 5_000) {
            h.wait(5_000);
            const last = dailies(h).at(-1);
            if (last && !last.answered) {
                last.answered = true;
                last.resolve({ status: 'ok', chart: record('a') });
                await settle();
            }
        }
    }

    test('sends a daily open an hour after it was opened, then every hour, for the gateway to count once a day', async () => {
        const h = await opened();
        expect(DAILY_EVERY_MS).toBe(HOUR);
        await run(h, HOUR - 5_000);
        expect(dailies(h)).toHaveLength(0);
        await run(h, 5_000);
        expect(dailies(h).map((o) => o.payload)).toEqual([{ id: 'a', shown: true, daily: true }]);
        await run(h, 3 * HOUR);
        expect(dailies(h)).toHaveLength(4);
    });

    test('waits its random share of the jitter on top of the hour', async () => {
        const h = await opened({ jitter: 7 * MIN });
        await run(h, HOUR + 7 * MIN - 5_000);
        expect(dailies(h)).toHaveLength(0);
        await run(h, 5_000);
        expect(dailies(h)).toHaveLength(1);
    });

    test('a clock jumping two days forward or back still sends exactly one an hour', async () => {
        const h = await opened();
        const now = jest.spyOn(Date, 'now');
        try {
            // (This workstation's clock two days ahead, then two days behind: the monotonic clock alone counts.)
            now.mockReturnValue(T0 + 2 * DAY);
            await run(h, HOUR);
            expect(dailies(h)).toHaveLength(1);
            now.mockReturnValue(T0 - 2 * DAY);
            await run(h, HOUR);
            expect(dailies(h)).toHaveLength(2);
            now.mockReturnValue(T0 + 2 * DAY);
            await run(h, 2 * HOUR);
            expect(dailies(h)).toHaveLength(4);
        } finally {
            now.mockRestore();
        }
    });

    test('a lost answer is sent again an hour after it failed, not minutes later', async () => {
        const h = await opened();
        h.wait(HOUR);
        expect(dailies(h)).toHaveLength(1);
        // (Its answer lost: the wait counts from the failure, not from the send.)
        h.wait(2 * MIN);
        dailies(h)[0].reject(Object.assign(new Error('Not reachable'), { code: 'timeout' }));
        await settle();
        h.wait(HOUR - 5_000);
        expect(dailies(h)).toHaveLength(1);
        h.wait(5_000);
        expect(dailies(h)).toHaveLength(2);
        expect(dailies(h)[1].payload).toEqual({ id: 'a', shown: true, daily: true });
    });

    test('sends none while its tab is hidden, and one when it shows again after the hour', async () => {
        const h = await opened();
        h.said.hidden = true;
        await run(h, 5 * HOUR);
        expect(dailies(h)).toHaveLength(0);
        // (Shown again: the hour passed long ago, so one goes now, not one for each hour it was hidden.)
        h.said.hidden = false;
        h.savedCharts.daily();
        expect(dailies(h)).toHaveLength(1);
        dailies(h)[0].resolve({ status: 'ok', chart: record('a') });
        await settle();
        await run(h, HOUR - 5_000);
        expect(dailies(h)).toHaveLength(1);
        await run(h, 5_000);
        expect(dailies(h)).toHaveLength(2);
    });

    test('a tab hidden and shown again within the hour waits out the hour', async () => {
        const h = await opened();
        h.said.hidden = true;
        await run(h, 30 * MIN);
        h.said.hidden = false;
        h.savedCharts.daily();
        expect(dailies(h)).toHaveLength(0);
        await run(h, 30 * MIN);
        expect(dailies(h)).toHaveLength(1);
    });

    test('sends none while one is on its way', async () => {
        const h = await opened();
        h.wait(HOUR);
        h.wait(3 * HOUR);
        expect(dailies(h)).toHaveLength(1);
    });

    test('a chart attached without an open waits the hour from then; an unsaved chart sends none', async () => {
        const h = harness();
        h.state.saved = h.savedOf('b');
        h.wait(5_000);
        h.wait(HOUR - 5_000);
        expect(dailies(h)).toHaveLength(0);
        h.wait(5_000);
        expect(dailies(h).map((o) => o.payload.id)).toEqual(['b']);
        h.state.saved = null;
        h.wait(5 * HOUR);
        expect(dailies(h)).toHaveLength(1);
    });

    test('is never counted in the Designer, nor is its open', async () => {
        const h = harness({ designer: true });
        const p = h.savedCharts.open('a');
        expect(h.ops('charts.open')[0].payload).toEqual({ id: 'a' });
        h.ops('charts.open')[0].resolve({ status: 'ok', chart: record('a') });
        await p;
        h.state.saved = h.savedOf('a');
        h.wait(2 * DAY);
        h.wait(3 * DAY);
        expect(h.ops('charts.open')).toHaveLength(1);
    });
});
