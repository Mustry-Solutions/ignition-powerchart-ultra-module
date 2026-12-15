import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NoteDialog } from '../component/Dialogs';
import { EARLIEST, LATEST, MAX_SPAN } from '../chart/timeModel';
import { answeredFor, HistorianNote, historianNotes, newNotePen, notesByKey, notesFocus, notesRange, OverlayHost, OverlayLoader, OverlayState, OverlayView, shownNotes } from '../component/OverlayLoader';
import { parseAnnotations } from '../chart/boundPens';
import { noteFixed, noteRows } from '../chart/penRows';
import { PenState } from '../chart/state';

const MIN = 60_000;
const H = 60 * MIN;
const DAY = 24 * H;
const T0 = Date.UTC(2026, 10, 29, 12, 0, 0);

interface Sent {
    op: string;
    payload: Record<string, any>;
    resolve(data?: unknown): void;
    reject(e: unknown): void;
}

/** A chart as the overlay loader sees it, with the requests it made. */
function harness(over: Partial<OverlayView> = {}) {
    const view: OverlayView = {
        chart: { start: T0 - H, end: T0, live: false, alarms: true },
        alarmPaths: ['[default]Tank/Level'], alarmsAvailable: true,
        notePaths: ['[default]Tank/Level'], notesOn: true, maxRange: Infinity, ...over
    };
    const state: OverlayState = { alarms: [], alarmError: null, alarmsTruncated: false, hnotes: [], notesError: null, notesTruncated: false };
    const sent: Sent[] = [];
    let gen = 0;
    const host: OverlayHost = {
        request: <T>(op: string, payload: Record<string, unknown>) => new Promise<T>((resolve, reject) => {
            sent.push({ op, payload: payload as Record<string, any>, resolve: resolve as (d?: unknown) => void, reject });
        }),
        view: () => view,
        state: () => state,
        update: (fn) => { const p = fn(state); if (p) Object.assign(state, p); },
        generation: () => gen,
        mounted: () => true,
        pathName: (p) => p.split('/').pop()!
    };
    const loader = new OverlayLoader(host);
    return { view, state, sent, loader, ops: (op: string) => sent.filter((s) => s.op === op), nextChart: () => { gen++; } };
}

const settle = async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
};

const note = (id: string, time: number, text = id): HistorianNote => ({ id, path: '[default]Tank/Level', type: 'note', time, text });

beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(T0);
});

afterEach(() => {
    jest.useRealTimers();
});

describe('the pen a new note goes on', () => {
    const tag = (id: string, visible: boolean): PenState => ({ id, kind: 'tag', path: `[default]Line1/${id}`, color: '#2a78d6', visible,
        axis: 'auto', line: 'linear' });
    const notePens = (pens: PenState[]) => pens.filter((p) => p.kind === 'tag')
        .map((p) => ({ id: p.id, name: p.id, color: p.color, path: p.path! }));

    test('the plot it was placed on, else the first visible tag pen', () => {
        const pens = [tag('Flow', false), tag('Level', true)];
        expect(newNotePen(notePens(pens), pens, 'Flow')).toBe('Flow');
        expect(newNotePen(notePens(pens), pens)).toBe('Level');
        // (A pen asked for that cannot take notes is passed over.)
        expect(newNotePen(notePens(pens), pens, 'calc1')).toBe('Level');
    });

    test('with every tag pen hidden (a visible calculated pen over them), the first tag pen: stored in its historian', () => {
        const calc: PenState = { id: 'calc1', kind: 'calc', expr: 'derivative(A)', color: '#ff0000', visible: true, axis: 'auto',
            line: 'linear' } as PenState;
        const pens = [tag('Flow', false), tag('Level', false), calc];
        expect(newNotePen(notePens(pens), pens)).toBe('Flow');
        expect(newNotePen([], [calc])).toBeNull();
    });

    test('the dialog shows the pen the note is stored on, never one it does not hold', () => {
        const pens = [tag('Flow', false), tag('Level', false)];
        const dialog = new NoteDialog({ t: T0, endTime: null, text: 'Pump swap', tz: 'UTC', pens: notePens(pens), penId: null,
            editing: false, onSubmit: () => undefined, onClose: () => undefined });
        expect(dialog.state.penId).toBe('Flow');
        const html = renderToStaticMarkup(React.createElement(NoteDialog, { ...dialog.props }));
        expect(html).toContain('<option selected="" value="Flow">');
        expect(html).toContain('Stored in the historian of [default]Line1/Flow');
    });
});

describe('the range a notes read asks for', () => {
    test('a quarter of the span on each side when there is room, a live chart a minute ahead', () => {
        expect(notesRange({ start: T0 - 4 * H, end: T0, live: false }, T0, Infinity)).toEqual({ start: T0 - 5 * H, end: T0 + H });
        expect(notesRange({ start: T0 - 4 * H, end: T0, live: true }, T0, Infinity)).toEqual({ start: T0 - 5 * H, end: T0 + MIN });
        // (The margin before stops at the earliest time a chart shows: the gateway reads nothing before 1970.)
        const early = { start: EARLIEST + H, end: T0, live: false };
        expect(notesRange(early, T0, Infinity).start).toBe(EARLIEST);
        expect(notesRange({ ...early, start: EARLIEST }, T0, Infinity).start).toBe(EARLIEST);
    });

    test('with no maximum range, within the times any chart shows (as the gateway holds every read)', () => {
        // A 100-year chart: no margin past MAX_SPAN, and nothing past LATEST.
        const century = { start: LATEST - MAX_SPAN, end: LATEST, live: false };
        expect(notesRange(century, T0, Infinity)).toEqual({ start: LATEST - MAX_SPAN, end: LATEST });
        const late = { start: LATEST - 4 * H, end: LATEST, live: false };
        expect(notesRange(late, T0, Infinity)).toEqual({ start: LATEST - 5 * H, end: LATEST });
        const r = notesRange({ start: EARLIEST + 50 * 365 * 86_400_000, end: EARLIEST + 90 * 365 * 86_400_000, live: false }, T0, Infinity);
        expect(r.end - r.start).toBeLessThanOrEqual(MAX_SPAN);
        expect(r.start).toBeGreaterThanOrEqual(EARLIEST);
    });

    test('near the longest range the margins shrink, never the newest part of the chart', () => {
        // Max Range 7 days, live "Last 7 days": the whole week up to now, no margin.
        expect(notesRange({ start: T0 - 7 * DAY, end: T0, live: true }, T0, 7 * DAY)).toEqual({ start: T0 - 7 * DAY, end: T0 });
        // Six days of seven: half a day on each side.
        expect(notesRange({ start: T0 - 6 * DAY, end: T0, live: false }, T0, 7 * DAY)).toEqual({ start: T0 - 6.5 * DAY, end: T0 + 0.5 * DAY });
        // Longer than allowed (the chart does not allow it): its newest part.
        expect(notesRange({ start: T0 - 9 * DAY, end: T0, live: false }, T0, 7 * DAY)).toEqual({ start: T0 - 7 * DAY, end: T0 });
        for (const span of [DAY, 5 * DAY, 6.9 * DAY, 7 * DAY]) {
            const r = notesRange({ start: T0 - span, end: T0, live: false }, T0, 7 * DAY);
            expect(r.end - r.start).toBeLessThanOrEqual(7 * DAY);
            expect(r.start).toBeLessThanOrEqual(T0 - span);
            expect(r.end).toBeGreaterThanOrEqual(T0);
        }
    });
});

describe('notes', () => {
    test('the range actually asked is what counts as read', async () => {
        const h = harness({ chart: { start: T0 - 7 * DAY, end: T0, live: false, alarms: false }, maxRange: 7 * DAY });
        h.loader.afterRead();
        const r = h.ops('notes')[0];
        expect([r.payload.start, r.payload.end]).toEqual([T0 - 7 * DAY, T0]);
        r.resolve({ items: [], failed: [], truncated: false });
        await settle();
        // The same range: no read. An hour later on a fixed range (past what was asked): a read.
        h.loader.covered(T0);
        expect(h.ops('notes')).toHaveLength(1);
        jest.setSystemTime(T0 + 2 * H);
        h.view.chart = { start: T0 - 7 * DAY + H, end: T0 + H, live: false, alarms: false };
        h.loader.covered(T0 + H);
        expect(h.ops('notes')).toHaveLength(2);
    });

    test('a notes read names the visible range, whose notes the gateway keeps first', async () => {
        // A fixed day: read with a quarter of a day either side, the day itself the focus.
        const h = harness({ chart: { start: T0 - 2 * DAY, end: T0 - DAY, live: false, alarms: false }, maxRange: 31 * DAY });
        h.loader.afterRead();
        const r = h.ops('notes')[0].payload;
        expect([r.start, r.end]).toEqual([T0 - 2 * DAY - DAY / 4, T0 - DAY + DAY / 4]);
        expect([r.focusStart, r.focusEnd]).toEqual([T0 - 2 * DAY, T0 - DAY]);
        // Live: the focus ends now, the read a minute later.
        expect(notesFocus({ start: T0 - H, end: T0 + 5000, live: true }, T0, notesRange({ start: T0 - H, end: T0 + 5000, live: true }, T0, Infinity)))
            .toEqual({ focusStart: T0 - H, focusEnd: T0 });
        // Never outside the range read (a range longer than the longest keeps its newest part).
        expect(notesFocus({ start: T0 - 10 * DAY, end: T0, live: false }, T0, { start: T0 - 7 * DAY, end: T0 }))
            .toEqual({ focusStart: T0 - 7 * DAY, focusEnd: T0 });
    });

    test('a cut-off answer says so', async () => {
        const h = harness();
        h.loader.afterRead();
        h.ops('notes')[0].resolve({ items: [note('a', T0 - MIN)], failed: [], truncated: true });
        await settle();
        expect(h.state.notesTruncated).toBe(true);
        expect(h.state.hnotes.map((n) => n.id)).toEqual(['a']);
    });

    test('after a cut-off answer, a zoom into what it left out reads again, even with no history read', async () => {
        // A fixed 8 hours with more notes than are kept: the newest are, an earlier hour's are not.
        const h = harness({ chart: { start: T0 - 8 * H, end: T0, live: false, alarms: false }, maxRange: 31 * DAY });
        h.loader.afterRead();
        const newest = Array.from({ length: 1000 }, (_, i) => note(`n${i}`, T0 - H + i * 1000));
        h.ops('notes')[0].resolve({ items: newest, failed: [], truncated: true });
        await settle();
        // The same range: no read.
        h.loader.covered(T0);
        expect(h.ops('notes')).toHaveLength(1);
        // Zoomed into an earlier hour (history needs no read): its notes are read.
        h.view.chart = { start: T0 - 6 * H, end: T0 - 5 * H, live: false, alarms: false };
        h.loader.covered(T0 - 5 * H);
        expect(h.ops('notes')).toHaveLength(2);
        const r = h.ops('notes')[1];
        expect([r.payload.focusStart, r.payload.focusEnd]).toEqual([T0 - 6 * H, T0 - 5 * H]);
        r.resolve({ items: [note('early', T0 - 5.5 * H)], failed: [], truncated: false });
        await settle();
        expect(h.state.notesTruncated).toBe(false);
        expect(h.state.hnotes.map((n) => n.id)).toEqual(['early']);
        // That answer was whole: a zoom within it reads nothing.
        h.view.chart = { start: T0 - 5.8 * H, end: T0 - 5.2 * H, live: false, alarms: false };
        h.loader.covered(T0 - 5.2 * H);
        expect(h.ops('notes')).toHaveLength(2);
    });

    test('a cut-off answer with notes of the margin holds its focus whole: a zoom within it reads nothing, a pan out of it does', async () => {
        const h = harness({ chart: { start: T0 - 8 * H, end: T0 - 4 * H, live: false, alarms: false }, maxRange: 31 * DAY });
        h.loader.afterRead();
        const r = h.ops('notes')[0];
        expect([r.payload.focusStart, r.payload.focusEnd]).toEqual([T0 - 8 * H, T0 - 4 * H]);
        // (A note after the focus: the gateway reads the margin only once the focus is whole.)
        r.resolve({ items: [note('in', T0 - 6 * H), note('after', T0 - 3.5 * H)], failed: [], truncated: true });
        await settle();
        h.view.chart = { start: T0 - 7 * H, end: T0 - 5 * H, live: false, alarms: false };
        h.loader.covered(T0 - 5 * H);
        expect(h.ops('notes')).toHaveLength(1);
        // Panned into the margin, whose notes the answer did not hold whole.
        h.view.chart = { start: T0 - 6 * H, end: T0 - 3.5 * H, live: false, alarms: false };
        h.loader.covered(T0 - 3.5 * H);
        expect(h.ops('notes')).toHaveLength(2);
    });

    test('a range changed while a read runs is judged once its answer says it was cut off', async () => {
        const h = harness({ chart: { start: T0 - 8 * H, end: T0, live: false, alarms: false }, maxRange: 31 * DAY });
        h.loader.afterRead();
        // Zoomed in while the read runs: one read at a time, nothing yet.
        h.view.chart = { start: T0 - 6 * H, end: T0 - 5 * H, live: false, alarms: false };
        h.loader.covered(T0 - 5 * H);
        expect(h.ops('notes')).toHaveLength(1);
        h.ops('notes')[0].resolve({ items: [note('late', T0 - MIN)], failed: [], truncated: true });
        await settle();
        expect(h.ops('notes')).toHaveLength(2);
        expect(h.ops('notes')[1].payload.focusStart).toBe(T0 - 6 * H);
        // A whole answer while the range moved: what it asked covers the new range, nothing more.
        const g = harness({ chart: { start: T0 - 8 * H, end: T0, live: false, alarms: false }, maxRange: 31 * DAY });
        g.loader.afterRead();
        g.view.chart = { start: T0 - 6 * H, end: T0 - 5 * H, live: false, alarms: false };
        g.loader.covered(T0 - 5 * H);
        g.ops('notes')[0].resolve({ items: [], failed: [], truncated: false });
        await settle();
        expect(g.ops('notes')).toHaveLength(1);
    });

    test('live, after a cut-off answer, a zoom in reads again; the moving end is left to the timer', async () => {
        const h = harness({ chart: { start: T0 - 8 * H, end: T0 + 5000, live: true, alarms: false }, maxRange: 31 * DAY });
        h.loader.afterRead();
        h.ops('notes')[0].resolve({ items: [note('late', T0 - MIN)], failed: [], truncated: true });
        await settle();
        jest.setSystemTime(T0 + 10_000);
        h.view.chart = { start: T0 - 8 * H + 10_000, end: T0 + 15_000, live: true, alarms: false };
        h.loader.covered(T0 + 15_000);
        expect(h.ops('notes')).toHaveLength(1);
        h.view.chart = { start: T0 - H + 10_000, end: T0 + 15_000, live: true, alarms: false };
        h.loader.covered(T0 + 15_000);
        expect(h.ops('notes')).toHaveLength(2);
    });

    test('the part of a cut-off answer that holds every note', () => {
        const focus = { start: T0 - H, end: T0 };
        expect(answeredFor([note('a', T0 - MIN)], focus)).toBeNull();
        expect(answeredFor([note('a', T0 - MIN), note('b', T0 + MIN)], focus)).toEqual(focus);
        expect(answeredFor([note('a', T0 - 2 * H)], focus)).toEqual(focus);
        // (A range note reaching into the focus is the focus's own.)
        expect(answeredFor([{ ...note('r', T0 - 2 * H), endTime: T0 - 30 * MIN }], focus)).toBeNull();
    });

    test('a note saved here shows at once and stays while the historian has not stored it yet', async () => {
        const h = harness();
        h.loader.noteSaved(note('new', T0 - 2 * MIN));
        expect(h.state.hnotes.map((n) => n.id)).toEqual(['new']);
        h.ops('notes')[0].resolve({ items: [note('old', T0 - 5 * MIN)], failed: [] });
        await settle();
        expect(h.state.hnotes.map((n) => n.id)).toEqual(['old', 'new']);
        // Deleted here: gone at once, also from an answer that still has it.
        h.loader.noteDeleted(note('old', T0 - 5 * MIN));
        expect(h.state.hnotes.map((n) => n.id)).toEqual(['new']);
        h.ops('notes')[1].resolve({ items: [note('old', T0 - 5 * MIN)], failed: [] });
        await settle();
        expect(h.state.hnotes.map((n) => n.id)).toEqual(['new']);
    });

    test('a note is stored on its tag (a change on the tag it is on, at its stored time), then shown at once', async () => {
        const h = harness({ notePaths: ['[default]Tank/Level', '[default]Other/Tag'] });
        const saved = h.loader.saveNote(undefined, '[default]Tank/Level', { text: 'Valve', time: T0 - MIN, endTime: null });
        const [save] = h.ops('notes.save');
        expect(save.payload).toEqual({ path: '[default]Tank/Level', id: '', noteTime: 0, time: T0 - MIN, endTime: 0, text: 'Valve' });
        save.resolve({ id: 'n1' });
        await saved;
        expect(h.state.hnotes).toEqual([{ id: 'n1', path: '[default]Tank/Level', type: 'note', time: T0 - MIN, text: 'Valve' }]);
        // A change, picked on another pen: still on the tag the note is on.
        const was = h.state.hnotes[0];
        const changed = h.loader.saveNote(was, '[default]Other/Tag', { text: 'Valve shut', time: T0 - 2 * MIN, endTime: T0 - MIN });
        const change = h.ops('notes.save')[1];
        expect(change.payload).toMatchObject({ path: '[default]Tank/Level', id: 'n1', noteTime: T0 - MIN, time: T0 - 2 * MIN, endTime: T0 - MIN });
        change.resolve({ id: 'n1' });
        await changed;
        expect(h.state.hnotes.find((n) => n.id === 'n1')).toMatchObject({ type: 'range', endTime: T0 - MIN, text: 'Valve shut' });
        // Removed: by its tag and time; gone at once.
        const removed = h.loader.deleteNote(h.state.hnotes[0]);
        expect(h.ops('notes.delete')[0].payload).toEqual({ path: '[default]Tank/Level', id: 'n1', time: T0 - 2 * MIN });
        h.ops('notes.delete')[0].resolve({});
        await removed;
        expect(h.state.hnotes).toEqual([]);
    });

    test('a change keeps the type the gateway stored it with (a type of a script\'s own)', async () => {
        const h = harness();
        const was = { ...note('b1', T0 - MIN), type: 'batch' };
        const changed = h.loader.saveNote(was, '[default]Tank/Level', { text: 'Batch 42', time: T0 - MIN, endTime: null });
        h.ops('notes.save')[0].resolve({ id: 'b1', type: 'batch' });
        await changed;
        expect(h.state.hnotes.find((n) => n.id === 'b1')).toMatchObject({ type: 'batch', text: 'Batch 42' });
    });

    test('a refused note write fails as the gateway says and shows nothing', async () => {
        const h = harness();
        const saved = h.loader.saveNote(undefined, '[default]Tank/Level', { text: 'x', time: T0, endTime: null });
        h.ops('notes.save')[0].reject(new Error('Your role may not add notes here.'));
        await expect(saved).rejects.toThrow('Your role may not add notes here.');
        expect(h.state.hnotes).toEqual([]);
    });

    test('a change or removal of a stored note the gateway refuses reads the notes again, as they are now; a new note\'s refusal does not', async () => {
        const refusal = 'This note is longer than 1,000 characters in the historian now: change or remove it there.';
        const h = harness();
        h.loader.afterRead();
        h.ops('notes')[0].resolve({ items: [note('n1', T0 - MIN)], failed: [] });
        await settle();
        const added = h.loader.saveNote(undefined, '[default]Tank/Level', { text: 'x', time: T0, endTime: null });
        h.ops('notes.save')[0].reject(new Error('Not allowed.'));
        await expect(added).rejects.toThrow('Not allowed.');
        expect(h.ops('notes')).toHaveLength(1);
        const changed = h.loader.saveNote(h.state.hnotes[0], '[default]Tank/Level', { text: 'Valve shut', time: T0 - MIN, endTime: null });
        h.ops('notes.save')[1].reject(new Error(refusal));
        await expect(changed).rejects.toThrow(refusal);
        expect(h.ops('notes')).toHaveLength(2);
        // (The note as the historian holds it now: cut short, so it is no longer offered to change.)
        h.ops('notes')[1].resolve({ items: [{ ...note('n1', T0 - MIN), cut: true }], failed: [] });
        await settle();
        expect(h.state.hnotes[0]).toMatchObject({ id: 'n1', cut: true });
        const removed = h.loader.deleteNote(h.state.hnotes[0]);
        h.ops('notes.delete')[0].reject(new Error(refusal));
        await expect(removed).rejects.toThrow(refusal);
        expect(h.ops('notes')).toHaveLength(3);
        expect(h.state.hnotes.map((x) => x.id)).toEqual(['n1']);
    });

    test('a note saved or deleted before a switch of configuration is not shown when its answer comes after', async () => {
        const h = harness();
        const saved = h.loader.saveNote(undefined, '[default]Tank/Level', { text: 'Old config', time: T0 - MIN, endTime: null });
        h.loader.reset();
        h.ops('notes.save')[0].resolve({ id: 'n1' });
        await saved;
        expect(h.state.hnotes).toEqual([]);
        // (Nor laid over a read under the new configuration.)
        h.loader.notesAgain();
        h.ops('notes').at(-1)!.resolve({ items: [note('n2', T0 - 3 * MIN)], failed: [] });
        await settle();
        expect(h.state.hnotes.map((n) => n.id)).toEqual(['n2']);
        // A delete of a note read before the switch: the note of that id read now stays.
        const removed = h.loader.deleteNote(note('n2', T0 - 3 * MIN));
        h.loader.reset();
        h.loader.notesAgain();
        h.ops('notes').at(-1)!.resolve({ items: [note('n2', T0 - 3 * MIN)], failed: [] });
        await settle();
        h.ops('notes.delete')[0].resolve({});
        await removed;
        expect(h.state.hnotes.map((n) => n.id)).toEqual(['n2']);
        h.loader.notesAgain();
        h.ops('notes').at(-1)!.resolve({ items: [note('n2', T0 - 3 * MIN)], failed: [] });
        await settle();
        expect(h.state.hnotes.map((n) => n.id)).toEqual(['n2']);
    });

    test('a move answered as stored after a switch of configuration (also not complete) lands nothing on the new chart (Sol, round 30)', async () => {
        const h = harness();
        h.loader.afterRead();
        h.ops('notes')[0].resolve({ items: [note('n1', T0 - 5 * MIN, 'Valve')], failed: [] });
        await settle();
        const moved = h.loader.saveNote(h.state.hnotes[0], '[default]Tank/Level', { text: 'Valve', time: T0 - 2 * MIN, endTime: null });
        h.loader.reset();
        h.loader.notesAgain();
        h.ops('notes').at(-1)!.resolve({ items: [note('n9', T0 - 3 * MIN)], failed: [] });
        await settle();
        const reads = h.ops('notes').length;
        // The gateway answers a write it stored as stored, whatever the configuration is now.
        const why = 'The note was stored at its new time, but the move is not complete: the note at its old time was not removed.';
        h.ops('notes.save')[0].resolve({ id: 'n2', type: 'note', incomplete: why });
        // (What the write says still goes back to the dialog that asked.)
        expect(await moved).toBe(why);
        expect(h.state.hnotes.map((n) => n.id)).toEqual(['n9']);
        expect(h.ops('notes')).toHaveLength(reads);
        // Nor is it laid over a read under the new configuration.
        h.loader.notesAgain();
        h.ops('notes').at(-1)!.resolve({ items: [note('n9', T0 - 3 * MIN)], failed: [] });
        await settle();
        expect(h.state.hnotes.map((n) => n.id)).toEqual(['n9']);
    });

    test('a note write the browser stopped waiting for may still have been made: the notes are read again, a new note\'s too (Fable, round 30)', async () => {
        const late = Object.assign(new Error('The gateway did not answer in time: it may still have been made. Look at the notes list before you try again.'),
            { code: 'timeout' });
        const h = harness();
        const added = h.loader.saveNote(undefined, '[default]Tank/Level', { text: 'x', time: T0, endTime: null });
        h.ops('notes.save')[0].reject(late);
        await expect(added).rejects.toThrow(/notes list/);
        expect(h.ops('notes')).toHaveLength(1);
        const removed = h.loader.deleteNote(note('n1', T0 - MIN));
        h.ops('notes.delete')[0].reject(late);
        await expect(removed).rejects.toThrow(/notes list/);
        expect(h.ops('notes')).toHaveLength(2);
        // (Not once another chart is on screen.)
        const other = h.loader.saveNote(undefined, '[default]Tank/Level', { text: 'y', time: T0, endTime: null });
        h.nextChart();
        h.ops('notes.save')[1].reject(late);
        await expect(other).rejects.toThrow(/notes list/);
        expect(h.ops('notes')).toHaveLength(2);
    });

    test('a note saved for the chart that was on screen before is not shown on the next one', async () => {
        const h = harness();
        const saved = h.loader.saveNote(undefined, '[default]Tank/Level', { text: 'Other chart', time: T0 - MIN, endTime: null });
        h.nextChart();
        h.ops('notes.save')[0].resolve({ id: 'n1' });
        await saved;
        expect(h.state.hnotes).toEqual([]);
        expect(h.ops('notes')).toHaveLength(0);
    });

    test('historian notes are drawn on their tag\'s pen, in its colour', () => {
        const pen = (id: string, path: string, color: string): PenState => ({ id, kind: 'tag', path, color, visible: true, axis: 'auto', line: 'linear' });
        const pens = [pen('p1', '[default]Tank/Level', '#111'), pen('p2', '[default]TANK/LEVEL', '#222')];
        // (A note on no tag pen of the chart, one read for the chart before, is not drawn: it would land on the first plot.)
        expect(historianNotes([{ ...note('a', T0), endTime: T0 + MIN }, { ...note('b', T0), path: '[x]Gone' }], pens)).toEqual([
            { id: 'h:[default]tank/level|a', t: T0, t2: T0 + MIN, text: 'a', color: '#111', penId: 'p1' }
        ]);
        const shown = shownNotes(true, { historian: [note('a', T0), { ...note('b', T0), path: '[x]Gone' }], own: [], bound: [] }, pens);
        expect(shown.historian.map((n) => n.id)).toEqual(['a']);
    });

    test('historian notes without a storage id get keys of their own and offer no change', () => {
        const pen: PenState = { id: 'p1', kind: 'tag', path: '[default]Tank/Level', color: '#111', visible: true, axis: 'auto', line: 'linear' };
        const a = { ...note('', T0), text: 'Shift A' };
        const b = { ...note('', T0 + MIN), text: 'Shift B' };
        // (Two alike too: still two keys.)
        const notes = [a, b, { ...a }, note('n1', T0 + 2 * MIN)];
        const drawn = historianNotes(notes, [pen]);
        const keys = drawn.map((n) => n.id);
        expect(new Set(keys).size).toBe(4);
        expect(keys[3]).toBe('h:[default]tank/level|n1');
        // Each key finds its own note: the second never opens the first.
        const byKey = notesByKey(notes);
        expect(byKey.get(keys[1])).toBe(b);
        expect(byKey.get(keys[2])).toBe(notes[2]);
        expect(byKey.get(keys[0])).toBe(a);
        // The notes list keys them the same, and says why they cannot be changed.
        const rows = noteRows({ chart: { start: T0 - H, end: T0 + H }, historian: notes, own: [], bound: [],
            penOf: () => pen, label: () => 'Level' });
        expect(rows.map((r) => r.id)).toEqual(keys);
        expect(rows.map((r) => !!r.fixed)).toEqual([true, true, true, false]);
        expect(noteFixed(a)).toMatch(/keeps no id/);
        expect(noteFixed(notes[3])).toBeNull();
    });

    test('two notes of one id on two tags (an annotation copied to another historian) are two notes: each opens and is deleted alone', async () => {
        const level: PenState = { id: 'p1', kind: 'tag', path: '[default]Tank/Level', color: '#111', visible: true, axis: 'auto', line: 'linear' };
        const other: PenState = { id: 'p2', kind: 'tag', path: '[Timescale]Other/Tag', color: '#222', visible: true, axis: 'auto', line: 'linear' };
        const id = '6f1c2b0e-0d6a-4c1e-9a43-2f1d5c7b8e90';
        const first = { ...note(id, T0 - 5 * MIN, 'On Level') };
        const second = { ...note(id.toUpperCase(), T0 - 4 * MIN, 'On Other'), path: '[Timescale]Other/Tag' };
        const keys = historianNotes([first, second], [level, other]).map((n) => n.id);
        expect(keys).toEqual([`h:[default]tank/level|${id}`, `h:[timescale]other/tag|${id}`]);
        // The key of each opens its own note (the flag, the list row and the dialog look it up so).
        const byKey = notesByKey([first, second]);
        expect(byKey.get(keys[0])).toBe(first);
        expect(byKey.get(keys[1])).toBe(second);
        const rows = noteRows({ chart: { start: T0 - H, end: T0 }, historian: [first, second], own: [], bound: [],
            penOf: (n) => [level, other].find((p) => p.path!.toLowerCase() === n.path.toLowerCase()), label: (p) => p.id });
        expect(rows.map((r) => [r.id, r.pen])).toEqual([[keys[0], 'p1'], [keys[1], 'p2']]);
        // Deleting the first asks for the first on its own tag and takes only it away, also from a read that still has it.
        const h = harness({ notePaths: ['[default]Tank/Level', '[Timescale]Other/Tag'] });
        h.loader.afterRead();
        h.ops('notes')[0].resolve({ items: [first, second], failed: [] });
        await settle();
        const deleted = h.loader.deleteNote(h.state.hnotes[0]);
        expect(h.ops('notes.delete')[0].payload).toEqual({ path: '[default]Tank/Level', id, time: T0 - 5 * MIN });
        h.ops('notes.delete')[0].resolve({ id });
        await deleted;
        expect(h.state.hnotes).toEqual([second]);
        h.ops('notes').at(-1)!.resolve({ items: [first, second], failed: [] });
        await settle();
        expect(h.state.hnotes).toEqual([second]);
        // A change of the second, saved here, leaves the first as the historian has it.
        const g = harness({ notePaths: ['[default]Tank/Level', '[Timescale]Other/Tag'] });
        g.loader.afterRead();
        g.ops('notes')[0].resolve({ items: [first, second], failed: [] });
        await settle();
        const changed = g.loader.saveNote(second, '[default]Tank/Level', { text: 'Changed', time: second.time, endTime: null });
        expect(g.ops('notes.save')[0].payload).toMatchObject({ path: '[Timescale]Other/Tag', id: second.id });
        g.ops('notes.save')[0].resolve({ id: second.id, type: 'note' });
        await changed;
        expect(g.state.hnotes.map((n) => [n.path, n.text])).toEqual([['[default]Tank/Level', 'On Level'], ['[Timescale]Other/Tag', 'Changed']]);
        g.ops('notes').at(-1)!.resolve({ items: [first, second], failed: [] });
        await settle();
        expect(g.state.hnotes.map((n) => n.text)).toEqual(['On Level', 'Changed']);
    });

    test('a note the gateway cut short shows so and offers no change', () => {
        const pen: PenState = { id: 'p1', kind: 'tag', path: '[default]Tank/Level', color: '#111', visible: true, axis: 'auto', line: 'linear' };
        const cut = { ...note('n1', T0), text: 'A long report', cut: true };
        expect(historianNotes([cut], [pen])[0]).toMatchObject({ id: 'h:[default]tank/level|n1', text: 'A long report\u2026' });
        const rows = noteRows({ chart: { start: T0 - H, end: T0 + H }, historian: [cut], own: [], bound: [], penOf: () => pen, label: () => 'Level' });
        expect(rows[0]).toMatchObject({ text: 'A long report\u2026', fixed: 'Longer than the chart shows: change it where it is stored.' });
    });

    test('a move (stored under a new id) replaces the note it was made from at once, whatever the read still holds', async () => {
        const h = harness();
        h.loader.afterRead();
        h.ops('notes')[0].resolve({ items: [note('n1', T0 - 5 * MIN, 'Valve')], failed: [] });
        await settle();
        const moved = h.loader.saveNote(h.state.hnotes[0], '[default]Tank/Level', { text: 'Valve', time: T0 - 2 * MIN, endTime: null });
        const seen: string[][] = [];
        const update = (h.loader as any).host.update;
        (h.loader as any).host.update = (fn: any) => { update(fn); seen.push(h.state.hnotes.map((n) => n.id)); };
        h.ops('notes.save')[0].resolve({ id: 'n2', type: 'note' });
        expect(await moved).toBeNull();
        // (Never both on screen, not for one update.)
        expect(seen.every((ids) => !(ids.includes('n1') && ids.includes('n2')))).toBe(true);
        expect(h.state.hnotes.map((n) => [n.id, n.time])).toEqual([['n2', T0 - 2 * MIN]]);
        // The read still has the old one and not yet the new one (store and forward): the move stands.
        h.ops('notes').at(-1)!.resolve({ items: [note('n1', T0 - 5 * MIN, 'Valve')], failed: [] });
        await settle();
        expect(h.state.hnotes.map((n) => n.id)).toEqual(['n2']);
        // Caught up: the historian's answer counts.
        h.loader.notesAgain();
        h.ops('notes').at(-1)!.resolve({ items: [note('n2', T0 - 2 * MIN, 'Valve')], failed: [] });
        await settle();
        expect(h.state.hnotes.map((n) => n.id)).toEqual(['n2']);
    });

    test('a move the gateway says is not complete shows both notes, as both are stored, and says why', async () => {
        const h = harness();
        h.loader.afterRead();
        h.ops('notes')[0].resolve({ items: [note('n1', T0 - 5 * MIN, 'Valve')], failed: [] });
        await settle();
        const moved = h.loader.saveNote(h.state.hnotes[0], '[default]Tank/Level', { text: 'Valve', time: T0 - 2 * MIN, endTime: null });
        const why = 'The note was stored at its new time, but the move is not complete: the note at its old time was not removed: no access.';
        h.ops('notes.save')[0].resolve({ id: 'n2', type: 'note', incomplete: why });
        expect(await moved).toBe(why);
        expect(h.state.hnotes.map((n) => n.id)).toEqual(['n1', 'n2']);
    });

    test('another chart\'s notes and edits go as soon as its tags are no longer read', async () => {
        const h = harness();
        h.loader.afterRead();
        h.ops('notes')[0].resolve({ items: [note('a', T0 - 5 * MIN)], failed: [] });
        await settle();
        h.loader.noteSaved(note('mine', T0 - 2 * MIN));
        expect(h.state.hnotes.map((n) => n.id)).toEqual(['a', 'mine']);
        // Another chart opens, with other tags: before its read answers, nothing of the first is kept.
        h.view.notePaths = ['[default]Line2/Flow'];
        h.loader.notesAgain();
        expect(h.state.hnotes).toEqual([]);
        const flow = (id: string) => ({ ...note(id, T0 - 3 * MIN), path: '[default]Line2/Flow' });
        h.ops('notes').at(-1)!.resolve({ items: [flow('f1')], failed: [] });
        await settle();
        expect(h.state.hnotes.map((n) => n.id)).toEqual(['f1']);
        // Back on the first chart: the edit made there is not laid over it any more (the historian's answer counts).
        h.view.notePaths = ['[default]Tank/Level'];
        h.loader.notesAgain();
        h.ops('notes').at(-1)!.resolve({ items: [note('a', T0 - 5 * MIN)], failed: [] });
        await settle();
        expect(h.state.hnotes.map((n) => n.id)).toEqual(['a']);
    });

    test('Notes off hides the historians\' notes, the chart\'s own and a binding\'s, from the plot, the flags and the list alike', () => {
        const pen: PenState = { id: 'p1', kind: 'tag', path: '[default]Tank/Level', color: '#111', visible: true, axis: 'auto', line: 'linear' };
        const own = [{ id: 'n1', t: T0, text: 'Mine' }];
        const bound = parseAnnotations([{ time: T0, endTime: T0 + MIN, text: 'Batch 12', color: '#0a0' }, { text: 'no time' }, null]);
        expect(bound).toEqual([{ id: 'bound0', t: T0, t2: T0 + MIN, text: 'Batch 12', color: '#0a0' }]);
        const notes = { historian: [note('a', T0)], own, bound };
        const on = shownNotes(true, notes, [pen]);
        expect(on.drawn.map((n) => n.id)).toEqual(['n1', 'bound0', 'h:[default]tank/level|a']);
        const off = shownNotes(false, notes, [pen]);
        expect(off).toEqual({ historian: [], own: [], bound: [], drawn: [] });
        // (The plot and the flags are made from `drawn`, the notes list from the parts.)
        const chart = { start: T0 - MIN, end: T0 + 2 * MIN };
        const rows = (s: typeof on) => noteRows({ chart, historian: s.historian, own: s.own, bound: s.bound,
            penOf: () => pen, label: () => 'Level' }).map((r) => r.id);
        expect(rows(on)).toEqual(['h:[default]tank/level|a', 'n1', 'bound0']);
        expect(rows(off)).toEqual([]);
        // The notes themselves are kept: turned on again, all of them are back.
        expect(shownNotes(true, notes, [pen]).drawn).toHaveLength(3);
    });

    test('an older read\'s answer is dropped; a failed tag is named', async () => {
        const h = harness();
        h.loader.afterRead();
        h.loader.notesAgain();
        const [first, second] = h.ops('notes');
        second.resolve({ items: [], failed: [{ path: '[default]Tank/Level', message: 'no annotations here' }] });
        first.resolve({ items: [note('stale', T0)], failed: [] });
        await settle();
        expect(h.state.hnotes).toEqual([]);
        expect(h.state.notesError).toBe('Notes could not be read for Level: no annotations here');
    });

    test('no notes shown: nothing read, what was there goes', () => {
        const h = harness({ notesOn: false });
        h.state.hnotes = [note('a', T0)];
        h.loader.afterRead();
        expect(h.ops('notes')).toHaveLength(0);
        expect(h.state.hnotes).toEqual([]);
    });
});

describe('alarms', () => {
    test('one read at a time: a range change during a read is read when it settles', async () => {
        const h = harness();
        h.loader.afterRead();
        expect(h.ops('alarms')).toHaveLength(1);
        h.view.chart = { start: T0 - 3 * H, end: T0, live: false, alarms: true };
        h.loader.covered(T0);
        expect(h.ops('alarms')).toHaveLength(1);
        h.ops('alarms')[0].resolve({ events: [] });
        await settle();
        expect(h.ops('alarms')).toHaveLength(2);
        expect(h.ops('alarms')[1].payload.start).toBe(T0 - 3 * H);
    });

    test('an answer for the chart that was on screen before is dropped', async () => {
        const h = harness();
        h.loader.afterRead();
        h.nextChart();
        h.ops('alarms')[0].resolve({ events: [{ path: 'x' }], truncated: true });
        await settle();
        expect(h.state.alarms).toEqual([]);
        expect(h.state.alarmsTruncated).toBe(false);
    });

    test('while live, alarms are read every 30 seconds on their own clock', async () => {
        const h = harness({ chart: { start: T0 - H, end: T0, live: true, alarms: true } });
        h.loader.syncTimers();
        h.loader.afterRead();
        h.ops('alarms')[0].resolve({ events: [] });
        await settle();
        jest.advanceTimersByTime(30_000);
        expect(h.ops('alarms')).toHaveLength(2);
        h.loader.dispose();
        jest.advanceTimersByTime(60_000);
        expect(h.ops('alarms')).toHaveLength(2);
    });
});

describe('another configuration', () => {
    test('a reset drops alarms and notes and their replies on the way; the next read reads both again', async () => {
        const h = harness();
        h.loader.afterRead();
        h.ops('alarms')[0].resolve({ events: [{ path: '[default]Tank/Level', name: 'High', active: T0 - MIN }] });
        h.ops('notes')[0].resolve({ items: [note('a', T0 - MIN)] });
        await settle();
        expect(h.state.alarms).toHaveLength(1);
        expect(h.state.hnotes).toHaveLength(1);
        // Read again, then the configuration changes before the answers come.
        h.loader.notesAgain();
        h.loader.alarmsSwitched();
        h.loader.reset();
        expect(h.state).toMatchObject({ alarms: [], hnotes: [], alarmError: null, notesError: null });
        h.ops('alarms')[1].resolve({ events: [{ path: '[default]Tank/Level', name: 'High', active: T0 - MIN }] });
        h.ops('notes')[1].resolve({ items: [note('a', T0 - MIN)] });
        await settle();
        expect(h.state.alarms).toEqual([]);
        expect(h.state.hnotes).toEqual([]);
        // The same range is no longer counted as read.
        h.loader.covered(T0);
        expect(h.ops('alarms')).toHaveLength(3);
        expect(h.ops('notes')).toHaveLength(3);
    });
});

describe('a range wholly after now', () => {
    test('has had no alarms yet: none read until it has started', () => {
        const h = harness({ chart: { start: T0 + 2 * H, end: T0 + 4 * H, live: false, alarms: true } });
        h.loader.afterRead();
        expect(h.ops('alarms')).toHaveLength(0);
        expect(h.state.alarms).toEqual([]);
        jest.setSystemTime(T0 + 2 * H + 30_000);
        h.loader.covered(T0 + 2 * H + 30_000);
        expect(h.ops('alarms').map((s) => [s.payload.start, s.payload.end])).toEqual([[T0 + 2 * H, T0 + 2 * H + 30_000]]);
    });
});
