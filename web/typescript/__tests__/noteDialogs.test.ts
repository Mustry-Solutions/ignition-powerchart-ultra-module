import { defaultState, MAX_NOTES } from '../chart/state';
import { isNoteDialog, NoteDialogs, NoteDialogState } from '../component/NoteDialogs';
import { HistorianNote, NoteText } from '../component/OverlayLoader';

const T0 = Date.UTC(2026, 10, 29, 12, 0, 0);

interface Write {
    op: 'save' | 'delete';
    edit?: HistorianNote;
    path?: string;
    v?: NoteText;
    resolve(incomplete?: string | null): void;
    reject(e: unknown): void;
}

const note = (id: string, time = T0 - 60_000): HistorianNote => ({ id, path: '[default]Tank/Level', type: 'note', time, text: `note ${id}` });

/**
 * The note dialog as a chart drives it: its state, the historian writes asked, and a chart
 * generation moved on by `show` (another chart on screen). Every state change is followed by
 * `changed`, as the component's componentDidUpdate does.
 */
function harness(o: { canNote?: boolean } = {}) {
    const state: NoteDialogState = { chart: defaultState(T0, 3_600_000), dialog: null, dialogBusy: false, dialogError: null, notice: null };
    const writes: Write[] = [];
    let gen = 0;
    let canNote = o.canNote ?? true;
    const dialogs: NoteDialogs = new NoteDialogs({
        state: () => state,
        update: (patch) => { Object.assign(state, patch); dialogs.changed(); },
        generation: () => gen,
        mounted: () => true,
        canNote: () => canNote,
        notePens: () => [{ id: 'p1', name: 'Level', color: '#000', path: '[default]Tank/Level' }],
        overlays: {
            saveNote: (edit, path, v) => new Promise((resolve, reject) => writes.push({ op: 'save', edit, path, v,
                resolve: (x) => resolve(x ?? null), reject })),
            deleteNote: (n) => new Promise((resolve, reject) => writes.push({ op: 'delete', edit: n, resolve: () => resolve(), reject }))
        }
    });
    return {
        state, writes, dialogs,
        /** Another chart on screen: the generation moves on, and the component's update follows. */
        show: () => { gen++; dialogs.changed(); },
        /** The user may no longer store notes (a role or the configuration changed). */
        revoke: () => { canNote = false; }
    };
}

const values = (over: Partial<{ penId: string | null; text: string }> = {}) =>
    ({ penId: 'p1', text: 'Filter changed', time: T0 - 30_000, endTime: null, color: '#d03b3b', ...over });

const settle = async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
};

describe('the note dialog', () => {
    test('a new note on a tag pen is stored in its historian; the dialog closes once it is', async () => {
        const h = harness();
        h.dialogs.openNew(T0 - 30_000, 'p1');
        expect(isNoteDialog(h.state.dialog)).toBe(true);
        const done = h.dialogs.submit(values());
        expect(h.state.dialogBusy).toBe(true);
        expect(h.writes).toHaveLength(1);
        expect(h.writes[0]).toMatchObject({ op: 'save', path: '[default]Tank/Level', v: { text: 'Filter changed' } });
        h.writes[0].resolve();
        await done;
        expect(h.state.dialog).toBeNull();
        expect(h.state.dialogBusy).toBe(false);
    });

    test('without a tag pen, or for a user who may not store notes, it is kept with the chart', async () => {
        const h = harness({ canNote: false });
        h.dialogs.openNew(T0 - 30_000, 'p1');
        await h.dialogs.submit(values());
        expect(h.writes).toEqual([]);
        expect(h.state.chart.notes.map((n) => n.text)).toEqual(['Filter changed']);
        expect(h.state.dialog).toBeNull();
        // Changing a historian note needs a user who may.
        h.dialogs.openEdit(note('n1'));
        expect(h.state.dialog).toBeNull();
    });

    test('a chart that keeps as many notes as it saves takes no more of its own: the dialog says why and keeps the draft (Sol, round 30)', async () => {
        const h = harness({ canNote: false });
        const notes = Array.from({ length: MAX_NOTES }, (_, i) => ({ id: `n${i.toString(36)}`, t: T0 - i * 1000, text: `note ${i}` }));
        h.state.chart = { ...h.state.chart, notes };
        h.dialogs.openNew(T0 - 30_000);
        const d = h.state.dialog;
        await h.dialogs.submit(values({ penId: null }));
        expect(h.state.chart.notes).toBe(notes);
        expect(h.state.dialog).toBe(d);
        expect(h.state.dialogError).toBe('A chart keeps at most 500 notes: remove one in the notes list to add another.');
        // (A note on a tag pen goes to its historian: not one of the chart's own.)
        const k = harness();
        k.state.chart = { ...k.state.chart, notes };
        k.dialogs.openNew(T0 - 30_000, 'p1');
        void k.dialogs.submit(values());
        expect(k.writes).toHaveLength(1);
    });

    test('opened on one chart and submitted after another is on screen: closed, and nothing is written to either', async () => {
        const h = harness();
        h.dialogs.openNew(T0 - 30_000, 'p1');
        const d = h.state.dialog;
        h.show();
        expect(h.state.dialog).toBeNull();
        // (A submit of that dialog, from a click already on its way.)
        h.state.dialog = d;
        await h.dialogs.submit(values({ penId: null }));
        await h.dialogs.submit(values());
        expect(h.writes).toEqual([]);
        expect(h.state.chart.notes).toEqual([]);
        await h.dialogs.remove(note('n1'));
        expect(h.writes).toEqual([]);
    });

    test('a write answering after another chart is on screen, or another note dialog opened, closes or fails none of them', async () => {
        const h = harness();
        h.dialogs.openEdit(note('n1'));
        const done = h.dialogs.submit(values({ text: 'moved' }));
        h.show();
        h.dialogs.openNew(T0 - 10_000);
        const other = h.state.dialog;
        h.writes[0].reject(new Error('The historian did not answer in time.'));
        await done;
        expect(h.state.dialog).toBe(other);
        expect(h.state.dialogError).toBeNull();
        // A move that is not complete says so on the chart, whichever chart is on screen.
        const h2 = harness();
        h2.dialogs.openEdit(note('n1'));
        const moved = h2.dialogs.submit(values({ text: 'moved' }));
        h2.writes[0].resolve('The note at its old time could not be removed.');
        await moved;
        expect(h2.state.notice).toEqual({ kind: 'error', text: 'The note at its old time could not be removed.' });
        expect(h2.state.dialog).toBeNull();
    });

    test('a failed write keeps the dialog open with why; a removal closes it once done', async () => {
        const h = harness();
        h.dialogs.openEdit(note('n1'));
        const failed = h.dialogs.submit(values());
        h.writes[0].reject(new Error('Not allowed.'));
        await failed;
        expect(isNoteDialog(h.state.dialog)).toBe(true);
        expect(h.state.dialogError).toBe('Not allowed.');
        const removed = h.dialogs.remove(note('n1'));
        expect(h.writes[1]).toMatchObject({ op: 'delete', edit: { id: 'n1' } });
        h.writes[1].resolve();
        await removed;
        await settle();
        expect(h.state.dialog).toBeNull();
    });

    test('a change or removal the gateway refuses (a note grown past what a chart is sent meanwhile) keeps the dialog and its draft, with the message', async () => {
        // (Sol, round 29: an integration extends the note past 1,000 characters while the dialog is
        // open; the gateway refuses Save and Delete with a message.)
        const refusal = 'This note is longer than 1,000 characters in the historian now: change or remove it there.';
        const h = harness();
        const n = note('n1');
        h.dialogs.openEdit(n);
        const dialog = h.state.dialog;
        const saved = h.dialogs.submit(values({ text: 'Filter changed again' }));
        expect(h.state.dialogBusy).toBe(true);
        h.writes[0].reject(new Error(refusal));
        await saved;
        // (The same dialog object: the component keeps its draft while it stays on screen.)
        expect(h.state.dialog).toBe(dialog);
        expect(h.state.dialogBusy).toBe(false);
        expect(h.state.dialogError).toBe(refusal);
        expect(h.state.chart.notes).toEqual([]);
        const removed = h.dialogs.remove(n);
        expect(h.state.dialogError).toBeNull();
        h.writes[1].reject(new Error(refusal));
        await removed;
        expect(h.state.dialog).toBe(dialog);
        expect(h.state.dialogError).toBe(refusal);
    });

    test('a change of a historian note refused once notes may no longer be stored keeps its draft and says why', async () => {
        const h = harness();
        const n = note('n1');
        h.dialogs.openEdit(n);
        const dialog = h.state.dialog;
        h.revoke();
        await h.dialogs.submit(values({ text: 'Filter changed again' }));
        // Not written to the historian, and never made a note of the chart instead.
        expect(h.writes).toEqual([]);
        expect(h.state.chart.notes).toEqual([]);
        expect(h.state.dialog).toBe(dialog);
        expect(h.state.dialogBusy).toBe(false);
        expect(h.state.dialogError).toBe('This note can no longer be saved: you may no longer change notes here.');
        // Nor removed.
        h.state.dialogError = null;
        await h.dialogs.remove(n);
        expect(h.writes).toEqual([]);
        expect(h.state.dialogError).toMatch(/can no longer be saved/);
        // A new note still falls back to the chart.
        h.dialogs.openNew(T0 - 30_000, 'p1');
        await h.dialogs.submit(values());
        expect(h.state.chart.notes.map((x) => x.text)).toEqual(['Filter changed']);
    });

    test('a change of a historian note whose pen left the chart keeps its draft too', async () => {
        const h = harness();
        h.dialogs.openEdit(note('n1'));
        await h.dialogs.submit(values({ penId: 'gone' }));
        expect(h.writes).toEqual([]);
        expect(h.state.chart.notes).toEqual([]);
        expect(isNoteDialog(h.state.dialog)).toBe(true);
        expect(h.state.dialogError).toBe('This note can no longer be saved: its pen is no longer on the chart.');
    });

    test('a historian note without a storage id, or cut short, is not opened to change', () => {
        const h = harness();
        h.dialogs.openEdit(note(''));
        expect(h.state.dialog).toBeNull();
        h.dialogs.openEdit({ ...note('n2'), cut: true });
        expect(h.state.dialog).toBeNull();
        h.dialogs.openEdit(note('n3'));
        expect(isNoteDialog(h.state.dialog)).toBe(true);
    });
});
