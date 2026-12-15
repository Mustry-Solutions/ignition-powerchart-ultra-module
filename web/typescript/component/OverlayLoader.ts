/**
 * Loads what a chart draws over its pens: the alarm periods of its tag pens from the alarm
 * journal, and the notes on their tags from their historians (annotations). It decides when to
 * read again (after a history read, when the range leaves what was read, on its own timers while
 * live), keeps replies in order (one for an older chart or read is dropped), and lays this
 * session's recent note edits over what the historian answers. The chart gives it a request
 * function and what it shows (its view); the loader writes into the chart's state through
 * `update`. No React and no browser APIs beyond timers, so it is tested on its own.
 */
import { AlarmEvent } from '../chart/options';
import { Note, PenState } from '../chart/state';
import { historianKeys, noteKey, noteText } from '../chart/penRows';
import { EARLIEST, LATEST, MAX_SPAN } from '../chart/timeModel';
import { codeOf, errorText } from './errors';

/** A note in the historian (an annotation on a pen's tag), as the gateway reads it. */
export interface HistorianNote {
    /** Its storage id; empty when the historian keeps none for it (it is then shown, never changed). */
    id: string;
    path: string;
    type: string;
    time: number;
    endTime?: number;
    /** Its text, or the start of it when `cut`. */
    text: string;
    /** The gateway sent only the start of its text (chart/penRows.ts noteText, noteFixed). */
    cut?: boolean;
}

/** A note as the gateway is asked to store it: its text and time (and end, for a range). */
export interface NoteText {
    text: string;
    time: number;
    endTime: number | null;
}

/** The pen a historian note belongs to: the first tag pen of its tag. */
export function notePen(n: Pick<HistorianNote, 'path'>, pens: PenState[]): PenState | undefined {
    return pens.find((p) => p.kind === 'tag' && p.path && p.path.toLowerCase() === n.path.toLowerCase());
}

/**
 * The tag pen a new note is put on unless the user picks another: the one asked for (the plot it
 * was placed on), else the first visible tag pen, else the first tag pen (all hidden: a note
 * still goes in the historian of one of them, as the dialog shows). Null: no tag pen at all.
 */
export function newNotePen(notePens: { id: string }[], pens: PenState[], asked?: string): string | null {
    if (asked && notePens.some((x) => x.id === asked)) return asked;
    return (notePens.find((x) => pens.find((q) => q.id === x.id)?.visible) ?? notePens[0])?.id ?? null;
}

/**
 * Historian notes as the chart draws them: on their tag's pen, in its colour, by their keys
 * (historianKeys). A note on no tag pen of the chart now (one read for the chart before) is not
 * drawn: it would land on the first plot.
 */
export function historianNotes(notes: HistorianNote[], pens: PenState[]): Note[] {
    const out: Note[] = [];
    const keys = historianKeys(notes);
    notes.forEach((n, i) => {
        const pen = notePen(n, pens);
        if (pen) out.push({ id: keys[i], t: n.time, t2: n.endTime, text: noteText(n), color: pen.color, penId: pen.id });
    });
    return out;
}

/** The historian notes by the keys they are shown by (historianKeys over the same notes). */
export function notesByKey(notes: HistorianNote[]): Map<string, HistorianNote> {
    const keys = historianKeys(notes);
    return new Map(keys.map((k, i) => [k, notes[i]]));
}

/** The historian notes on the chart's tag pens now (see historianNotes). */
export function onPens(notes: HistorianNote[], pens: PenState[]): HistorianNote[] {
    const all = notes.every((n) => notePen(n, pens));
    return all ? notes : notes.filter((n) => notePen(n, pens));
}

/**
 * The notes the chart shows, the one set its plot, note flags and notes list are made from: the
 * historians' notes, the chart's own and a binding's annotations, as they are kept.
 */
export interface ShownNotes {
    historian: HistorianNote[];
    own: Note[];
    bound: Note[];
    /** All of them as the plot and the flags draw them: the chart's own, a binding's, then the historians' on their pens. */
    drawn: Note[];
}

/** The notes shown: all of them, or none while notes are hidden (the notes themselves are kept). */
export function shownNotes(show: boolean, notes: Omit<ShownNotes, 'drawn'>, pens: PenState[]): ShownNotes {
    if (!show) return { historian: [], own: [], bound: [], drawn: [] };
    const historian = onPens(notes.historian, pens);
    return { ...notes, historian, drawn: [...notes.own, ...notes.bound, ...historianNotes(historian, pens)] };
}

/** What the chart shows now, as the overlay loader reads it. */
export interface OverlayView {
    chart: { start: number; end: number; live: boolean; alarms: boolean };
    /** The tag pens whose alarms are read (visible ones, and inputs of visible calculated pens). */
    alarmPaths: string[];
    /** The configuration reads alarms. */
    alarmsAvailable: boolean;
    /** The tags whose notes are read (hidden pens too: hiding a line does not hide its notes). */
    notePaths: string[];
    /** Notes are shown, and the configuration exists. */
    notesOn: boolean;
    /** The configuration's longest range (Infinity: no limit). */
    maxRange: number;
}

/** The part of the chart's state the overlay loader writes. */
export interface OverlayState {
    alarms: AlarmEvent[];
    alarmError: string | null;
    /** The journal had more alarm periods than the chart shows. */
    alarmsTruncated: boolean;
    /** Notes from the pens' historians around the visible range. */
    hnotes: HistorianNote[];
    /** Why notes could not be read, per pen path or for all. */
    notesError: string | null;
    /** The historians had more notes than the chart shows (the newest are shown). */
    notesTruncated: boolean;
}

export interface OverlayHost {
    request<T = unknown>(op: string, payload: Record<string, unknown>): Promise<T>;
    view(): OverlayView;
    state(): OverlayState;
    /** Changes the chart's state from its latest value; null: no change. */
    update(fn: (s: OverlayState) => Partial<OverlayState> | null): void;
    /** Changes whenever another chart is put on screen; replies for an older one are dropped. */
    generation(): number;
    mounted(): boolean;
    /** A tag's name as the chart shows it (its pen's label), for messages. */
    pathName(path: string): string;
}

/** How long a note saved or deleted here is shown so, if the historian does not answer with it yet. */
export const NOTE_EDIT_MS = 120_000;

/**
 * The range a notes read asks for: the visible range with a margin on each side (a quarter of
 * the span, so panning a little needs no new read; a live chart a minute ahead), within the
 * configuration's longest range. The margins give way, never the visible range: a range near the
 * longest one is read with less margin or none, and one longer than it (which the chart does not
 * allow) keeps its newest part. The margin before stops at the earliest time a chart shows.
 */
export function notesRange(chart: { start: number; end: number; live: boolean }, now: number, maxRange: number): { start: number; end: number } {
    // (Within the times any chart shows, as the gateway holds every read: from EARLIEST to LATEST,
    // at most MAX_SPAN, also with no maximum range.)
    const longest = Math.min(maxRange, MAX_SPAN);
    const end = Math.min(LATEST, chart.live ? now : chart.end);
    const span = Math.max(0, end - chart.start);
    if (span >= longest) return { start: Math.max(EARLIEST, end - longest), end };
    const room = longest - span;
    const before = Math.min(Math.round(span / 4), Math.floor(room / 2));
    const after = Math.min(chart.live ? 60_000 : Math.round(span / 4), room - before);
    return { start: Math.max(EARLIEST, chart.start - before), end: Math.min(LATEST, end + after) };
}

/**
 * The visible range of a notes read (`focusStart`, `focusEnd`), within the range it reads
 * (notesRange): the notes the chart shows, which the gateway keeps before those of the margins.
 */
export function notesFocus(chart: { start: number; end: number; live: boolean }, now: number, read: { start: number; end: number }):
    { focusStart: number; focusEnd: number } {
    const focusStart = Math.min(read.end, Math.max(read.start, chart.start));
    const focusEnd = Math.max(focusStart, Math.min(read.end, chart.live ? now : chart.end));
    return { focusStart, focusEnd };
}

/**
 * The part of a cut-off notes answer that holds every note: its focus when it holds a note
 * outside it (the gateway reads the margin only once the focus is read whole with room to spare),
 * else none (some of the focus's own notes may be left out).
 */
export function answeredFor(items: Pick<HistorianNote, 'time' | 'endTime'>[], focus: { start: number; end: number }):
    { start: number; end: number } | null {
    return items.some((n) => n.time > focus.end || (n.endTime ?? n.time) < focus.start) ? focus : null;
}

/** Whether a tag path is one of these (tag paths compare without case, as the gateway's do). */
function onPaths(path: string, paths: string[]): boolean {
    const p = path.toLowerCase();
    return paths.some((x) => x.toLowerCase() === p);
}

export class OverlayLoader {
    constructor(private host: OverlayHost) {}

    private alarmSeq = 0;
    private alarmsInFlight = false;
    /** The range of the last alarm read, whatever its outcome, and whether it was complete. */
    private alarmTried: { start: number; end: number; complete: boolean; span: number } | null = null;
    /** The range changed while an alarm read ran. */
    private alarmsAgain = false;
    private alarmsReadAt = 0;
    private alarmTicker: ReturnType<typeof setInterval> | undefined;

    private notesSeq = 0;
    /**
     * The last notes read: its tags, the range actually asked, the chart's range it was asked for
     * (`chart`, as the view had it) and the part of the range its answer is complete for
     * (`complete`: the whole range until an answer says otherwise; after a cut-off answer its
     * focus, or nothing, see answeredFor).
     */
    private notesTried: { key: string; start: number; end: number; chart: { start: number; end: number };
        complete: { start: number; end: number } | null } | null = null;
    private notesReadAt = 0;
    private notesTicker: ReturnType<typeof setInterval> | undefined;
    /**
     * Notes saved or deleted here, shown so at once: a historian may store an annotation a
     * little later (store and forward), so a read right after can still miss it. Kept by the note's
     * identity (its tag and id, noteKey), and only while the chart has a tag pen of its tag.
     */
    private noteEdits = new Map<string, { note: HistorianNote | null; path: string; until: number }>();
    /** Counts the resets (a switch of configuration): a note write's answer from before one is not shown. */
    private resets = 0;

    /** The component goes away: timers stop. */
    dispose(): void {
        clearInterval(this.alarmTicker);
        clearInterval(this.notesTicker);
        this.alarmTicker = undefined;
        this.notesTicker = undefined;
    }

    /**
     * The chart's configuration changed: what was read under the old one goes, replies on their
     * way too (the new one may allow other tags and another alarm journal), and the next history
     * read reads both again.
     */
    reset(): void {
        this.resets++;
        this.alarmSeq++;
        this.notesSeq++;
        this.alarmTried = null;
        this.alarmsInFlight = false;
        this.alarmsAgain = false;
        this.notesTried = null;
        this.noteEdits.clear();
        this.host.update(() => ({ alarms: [], alarmError: null, alarmsTruncated: false, hnotes: [], notesError: null, notesTruncated: false }));
    }

    /** A history read answered (or there are no tag pens): alarms and notes follow it. */
    afterRead(): void {
        this.refreshAlarms();
        this.refreshNotes();
    }

    /**
     * History is there or on its way for the range up to `end`: alarms and notes are read again
     * when the range leaves what they were read for (a live chart's moving end is left to their
     * timers; a range ending in the future counts as reaching now). Judged against the range
     * last tried, whatever its outcome: a failed or cut-off answer is not asked again for the
     * same range.
     */
    covered(end: number): void {
        const v = this.host.view();
        if (this.notesWanted(v, end)) this.refreshNotes();
        if (v.chart.alarms && this.alarmsWanted(v.chart, end)) {
            // One read at a time: a range change during a read is read when it settles.
            if (this.alarmsInFlight) this.alarmsAgain = true;
            else this.refreshAlarms();
        }
    }

    /** The alarm overlay was switched on or off: alarms only, no history read for it. */
    alarmsSwitched(): void {
        this.refreshAlarms();
        this.syncTimers();
    }

    /** Notes were shown or hidden, or the pens changed what they are read for: read them again now. */
    notesAgain(): void {
        this.notesTried = null;
        this.refreshNotes();
        this.syncTimers();
    }

    /**
     * A note was saved here: shown at once, and read again. `replaced`: the note it was moved from
     * (stored under another id), gone in the same change, so the two are never on screen together.
     */
    noteSaved(note: HistorianNote, replaced?: HistorianNote): void {
        const until = Date.now() + NOTE_EDIT_MS;
        this.noteEdits.set(noteKey(note), { note, path: note.path, until });
        if (replaced && noteKey(replaced) !== noteKey(note)) this.noteEdits.set(noteKey(replaced), { note: null, path: replaced.path, until });
        this.host.update((s) => ({ hnotes: this.withNoteEdits(s.hnotes, false) }));
        this.notesAgain();
    }

    /**
     * Whether a note write's answer is still for what is on screen: the same chart, under the same
     * configuration, as when it was asked (else what it stored is not laid over the notes read now).
     */
    private writeFor(): () => boolean {
        const gen = this.host.generation();
        const resets = this.resets;
        return () => this.host.mounted() && gen === this.host.generation() && resets === this.resets;
    }

    /**
     * Stores a note on a tag's historian: a new one, or a change of `edit` (on its own tag, found
     * there at its stored time), then shows it at once (noteSaved) while the chart and its
     * configuration are still the ones it was asked for. A change stored under a new id (a move)
     * replaces the note it was made from at once; unless the gateway says the move is not complete
     * (the note at its old time could not be removed): then both are shown, as both are stored, and
     * that text is returned. Fails as the gateway says; a change it refused reads the notes again
     * (refusedChange).
     */
    async saveNote(edit: HistorianNote | undefined, path: string, v: NoteText): Promise<string | null> {
        const mine = this.writeFor();
        const p = edit?.path ?? path;
        // (A change names the note's stored time: the gateway finds it there on its tag first.)
        const r = await this.refusedChange(!!edit, mine, this.host.request<{ id: string; type?: string; incomplete?: string }>('notes.save', {
            path: p, id: edit?.id ?? '', noteTime: edit?.time ?? 0, time: v.time, endTime: v.endTime ?? 0, text: v.text }));
        const incomplete = typeof r.incomplete === 'string' && r.incomplete ? r.incomplete : null;
        if (!mine()) return incomplete;
        // (The type the gateway stored: a type of a script's own stays that on a change.)
        const type = r.type || (v.endTime ? 'range' : 'note');
        this.noteSaved({ id: r.id, path: p, type, time: v.time, endTime: v.endTime ?? undefined, text: v.text },
            incomplete ? undefined : edit);
        return incomplete;
    }

    /**
     * Removes a note from its tag's historian, then from the chart at once (noteDeleted) while the
     * chart and its configuration are still the ones it was asked for. Fails as the gateway says,
     * and reads the notes again (refusedChange).
     */
    async deleteNote(n: HistorianNote): Promise<void> {
        const mine = this.writeFor();
        await this.refusedChange(true, mine, this.host.request('notes.delete', { path: n.path, id: n.id, time: n.time }));
        if (mine()) this.noteDeleted(n);
    }

    /**
     * A change or removal of a stored note the gateway refused or that failed: the note may no
     * longer be as the chart shows it (changed meanwhile, longer than a chart is sent, gone), so the
     * notes are read again while the chart is still the one asked for, and the failure goes on. So
     * does any note write the browser stopped waiting for (`timeout`): it may still have been made.
     */
    private async refusedChange<T>(change: boolean, mine: () => boolean, write: Promise<T>): Promise<T> {
        try {
            return await write;
        } catch (e) {
            if ((change || codeOf(e) === 'timeout') && mine()) this.notesAgain();
            throw e;
        }
    }

    /** A note was deleted here: gone at once, and read again. */
    noteDeleted(note: HistorianNote): void {
        const key = noteKey(note);
        this.noteEdits.set(key, { note: null, path: note.path, until: Date.now() + NOTE_EDIT_MS });
        this.host.update((s) => ({ hnotes: s.hnotes.filter((x) => !x.id || noteKey(x) !== key) }));
        this.notesAgain();
    }

    /** Alarms and notes on their own clocks while live (the chart's ticker may run only once a minute). */
    syncTimers(): void {
        const { chart, notesOn } = this.host.view();
        const alarmsLive = chart.live && chart.alarms;
        if (alarmsLive && this.alarmTicker === undefined) {
            this.alarmTicker = setInterval(() => {
                const c = this.host.view().chart;
                if (!this.host.mounted() || !c.live || !c.alarms || this.alarmsInFlight) return;
                if (Date.now() - this.alarmsReadAt > 25_000) this.refreshAlarms();
            }, 30_000);
        } else if (!alarmsLive && this.alarmTicker !== undefined) {
            clearInterval(this.alarmTicker);
            this.alarmTicker = undefined;
        }
        const notesLive = chart.live && notesOn;
        if (notesLive && this.notesTicker === undefined) {
            this.notesTicker = setInterval(() => {
                const v = this.host.view();
                if (this.host.mounted() && v.chart.live && this.notesWanted(v, Date.now())) this.refreshNotes();
            }, 30_000);
        } else if (!notesLive && this.notesTicker !== undefined) {
            clearInterval(this.notesTicker);
            this.notesTicker = undefined;
        }
    }

    // ----- alarms -----

    /**
     * Whether the visible range needs an alarm read: it leaves the range last tried, or (on a
     * fixed range) that read was not complete (it failed or was cut off) and the range
     * changed, for example zoomed in as the error asks. A live chart's moving end and its
     * retries are left to the alarm timer.
     */
    private alarmsWanted(chart: OverlayView['chart'], end: number): boolean {
        const tried = this.alarmTried;
        const e = Math.min(end, Date.now());
        if (!tried) return true;
        if (chart.start < tried.start - 1) return true;
        // Live: the moving end is the timer's, but a shorter span after an incomplete answer
        // (zoomed in as the error asks) reads at once.
        if (chart.live) return !tried.complete && chart.end - chart.start < tried.span - 1000;
        if (e > tried.end + 1) return true;
        return !tried.complete && (chart.start > tried.start + 1 || e < tried.end - 1);
    }

    /**
     * The alarm periods of the visible range, read on their own: after each history read,
     * and every 30 seconds while live, so a new or cleared alarm shows without a re-query.
     */
    private async refreshAlarms(): Promise<void> {
        const { chart, alarmPaths, alarmsAvailable } = this.host.view();
        const gen = this.host.generation();
        const seq = ++this.alarmSeq;
        this.alarmsReadAt = Date.now();
        if (!chart.alarms || !alarmsAvailable || !alarmPaths.length) {
            // (Also with no tag pens: a reply still on its way is dropped by the new sequence.)
            this.alarmTried = null;
            this.alarmsInFlight = false;
            this.alarmsAgain = false;
            const s = this.host.state();
            if (s.alarmsTruncated || s.alarms.length || s.alarmError) this.host.update(() => ({ alarms: [], alarmError: null, alarmsTruncated: false }));
            return;
        }
        const end = chart.live ? Date.now() : Math.min(chart.end, Date.now());
        // (A range wholly after now has had no alarms yet: none, read once it has started.)
        if (end <= chart.start) {
            this.alarmTried = { start: chart.start, end, complete: true, span: chart.end - chart.start };
            this.alarmsInFlight = false;
            this.alarmsAgain = false;
            const s = this.host.state();
            if (s.alarmsTruncated || s.alarms.length || s.alarmError) this.host.update(() => ({ alarms: [], alarmError: null, alarmsTruncated: false }));
            return;
        }
        // A failed or cut-off answer is not asked again for the same range.
        this.alarmTried = { start: chart.start, end, complete: false, span: chart.end - chart.start };
        this.alarmsInFlight = true;
        const mine = () => this.host.mounted() && gen === this.host.generation() && seq === this.alarmSeq;
        try {
            const r = await this.host.request<{ events: AlarmEvent[]; truncated?: boolean }>('alarms',
                { paths: alarmPaths, start: chart.start, end });
            if (mine()) {
                this.host.update(() => ({ alarms: r.events, alarmError: null, alarmsTruncated: r.truncated === true }));
                if (r.truncated !== true && this.alarmTried) this.alarmTried = { ...this.alarmTried, complete: true };
            }
        } catch (e) {
            if (mine()) this.host.update(() => ({ alarms: [], alarmError: errorText(e) }));
        } finally {
            if (seq === this.alarmSeq) {
                this.alarmsInFlight = false;
                if (this.alarmsAgain && this.host.mounted()) {
                    this.alarmsAgain = false;
                    // The range moved while the read ran: read it if the answer does not cover it.
                    const c = this.host.view().chart;
                    if (c.alarms && this.alarmsWanted(c, c.live ? Date.now() : c.end)) this.refreshAlarms();
                }
            }
        }
    }

    // ----- notes -----

    /**
     * Whether the range or the pens left what the notes were read for (live: once a minute). After
     * a cut-off answer, also a changed range (a zoom, a pan) not within the part that answer was
     * complete for: the notes on screen there may be among those left out. (Live, a shorter span:
     * the newest notes were kept, so only a zoom in can show some that were not.)
     */
    private notesWanted(v: OverlayView, end: number): boolean {
        if (!v.notesOn) return false;
        const t = this.notesTried;
        if (!t || t.key !== v.notePaths.join('|')) return true;
        const c = v.chart;
        if (c.start < t.start - 1) return true;
        if (c.live) {
            if (!t.complete && c.end - c.start < t.chart.end - t.chart.start - 1000) return true;
            return Date.now() - this.notesReadAt > 60_000;
        }
        if (Math.min(end, Date.now()) > t.end + 1) return true;
        const moved = Math.abs(c.start - t.chart.start) > 1 || Math.abs(c.end - t.chart.end) > 1;
        const within = t.complete !== null && c.start >= t.complete.start - 1 && Math.min(c.end, Date.now()) <= t.complete.end + 1;
        return moved && !within;
    }

    /**
     * The notes on the pens' tags around the visible range (see notesRange), from their
     * historians, the same ones system.historian.queryAnnotations returns. Read after each
     * history read and once a minute while live; a note added elsewhere shows within that minute.
     */
    private async refreshNotes(): Promise<void> {
        const v = this.host.view();
        const seq = ++this.notesSeq;
        const paths = v.notePaths;
        // (Another chart's notes, and edits on tags no pen has now, go at once, not when the read answers.)
        for (const [id, e] of [...this.noteEdits]) {
            if (!onPaths(e.path, paths)) this.noteEdits.delete(id);
        }
        if (this.host.state().hnotes.some((n) => !onPaths(n.path, paths))) {
            this.host.update((s) => ({ hnotes: s.hnotes.filter((n) => onPaths(n.path, paths)) }));
        }
        if (!v.notesOn || !paths.length) {
            this.notesTried = null;
            const s = this.host.state();
            if (s.hnotes.length || s.notesError || s.notesTruncated) this.host.update(() => ({ hnotes: [], notesError: null, notesTruncated: false }));
            return;
        }
        const at = Date.now();
        const { start, end } = notesRange(v.chart, at, v.maxRange);
        // (The visible range within it: the gateway gives its notes the allowance first, the margins
        // only what is left, so a margin full of notes leaves none out on screen.)
        const { focusStart, focusEnd } = notesFocus(v.chart, at, { start, end });
        // (Taken as complete until the answer says otherwise, so a range changed while it is read
        // is judged once it is there: one read at a time while the view moves.)
        this.notesTried = { key: paths.join('|'), start, end, chart: { start: v.chart.start, end: v.chart.end }, complete: { start, end } };
        this.notesReadAt = at;
        try {
            const r = await this.host.request<{ items: HistorianNote[]; failed?: Array<{ path: string; message: string }>; truncated?: boolean }>(
                'notes', { paths, start, end, focusStart, focusEnd });
            if (!this.host.mounted() || seq !== this.notesSeq) return;
            const failed = r.failed ?? [];
            this.host.update(() => ({
                hnotes: this.withNoteEdits(r.items, true),
                notesError: failed.length ? `Notes could not be read for ${failed.map((f) => this.host.pathName(f.path)).join(', ')}: ${failed[0].message}` : null,
                notesTruncated: r.truncated === true
            }));
            if (r.truncated === true && this.notesTried) {
                this.notesTried = { ...this.notesTried, complete: answeredFor(r.items, { start: focusStart, end: focusEnd }) };
                // (The view may have moved while it was read, past what the answer holds whole.)
                const now = this.host.view();
                if (this.notesWanted(now, now.chart.live ? Date.now() : now.chart.end)) this.refreshNotes();
            }
        } catch (e) {
            if (this.host.mounted() && seq === this.notesSeq) {
                this.host.update(() => ({ hnotes: [], notesError: `Notes could not be read: ${errorText(e)}`, notesTruncated: false }));
            }
        }
    }

    /**
     * Notes with this session's recent saves and deletes laid over them: only those on the tags the
     * chart reads notes for now (an edit on another chart's tag goes). `read`: the notes are the
     * historian's answer, which retires an edit it already holds (not the notes on screen, which
     * hold the edits laid over them before).
     */
    private withNoteEdits(items: HistorianNote[], read: boolean): HistorianNote[] {
        const now = Date.now();
        const paths = this.host.view().notePaths;
        let out = items;
        for (const [key, e] of [...this.noteEdits]) {
            const found = items.find((n) => n.id && noteKey(n) === key);
            // The historian caught up (or the edit is old, or on no tag of this chart): its answer counts.
            const caughtUp = read && (e.note ? found && found.text === e.note.text && found.time === e.note.time : !found);
            if (e.until < now || !onPaths(e.path, paths) || caughtUp) {
                this.noteEdits.delete(key);
                continue;
            }
            out = out.filter((n) => !n.id || noteKey(n) !== key);
            if (e.note) out = [...out, e.note];
        }
        return out.sort((a, b) => a.time - b.time);
    }
}
