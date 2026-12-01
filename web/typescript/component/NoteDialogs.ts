/**
 * What the note dialog does on screen: opened for a new note at a time or for a historian note to
 * change, then submitted (stored on a tag pen's historian, or kept with the chart when there is no
 * tag pen to put it on or the user may not store notes) or the note removed. One rule, as for the
 * dialogs about saved charts (SavedChartDialogs): the dialog keeps the chart it was opened on (the
 * chart generation), and once another chart is on screen (opened, new, browser Back or Forward, a
 * pasted link, another configuration) it closes (`changed`) and a submit of it is refused, so a
 * note written for one chart never lands on another. A write's answer closes or fails only the
 * dialog that asked, not one opened since. The historian reads and writes are OverlayLoader's; no
 * React, so its races are tested on their own.
 */
import { noteFixed } from '../chart/penRows';
import { ChartState, newNoteId, noteLimitRefusal } from '../chart/state';
import type { NotePen } from './Dialogs';
import { errorText } from './errors';
import type { HistorianNote, NoteText } from './OverlayLoader';

/** The note dialog, with the chart generation it was opened on. */
export interface NoteDialog {
    kind: 'note';
    /** The time a new note is put at. */
    t: number;
    /** The historian note changed, if it is one. */
    edit?: HistorianNote;
    /** The pen clicked on, for a new note. */
    penId?: string;
    /** The chart generation it was opened on. */
    gen: number;
}

/** Whether a dialog is the note dialog (the chart has other dialogs and editors too). */
export function isNoteDialog(d: { kind: string } | null): d is NoteDialog {
    return !!d && d.kind === 'note' && 'gen' in d;
}

/** The part of the chart's state the note dialog reads and writes. */
export interface NoteDialogState {
    chart: ChartState;
    dialog: { kind: string } | null;
    dialogBusy: boolean;
    dialogError: string | null;
    notice: { kind: 'error' | 'info'; text: string } | null;
}

/** What the note dialog submits: the note's text and times, its colour, and the pen it goes on (null: none). */
export interface NoteValues extends NoteText {
    penId: string | null;
    color: string;
}

export interface NoteDialogHost {
    state(): NoteDialogState;
    /** Changes the chart's state from its latest value. */
    update(patch: Partial<NoteDialogState>): void;
    /** Changes whenever another chart is put on screen. */
    generation(): number;
    mounted(): boolean;
    /** Whether the user may store notes in the historian here. */
    canNote(): boolean;
    /** The tag pens a note can be put on now. */
    notePens(): NotePen[];
    /** The historian's writes (OverlayLoader). */
    overlays: {
        saveNote(edit: HistorianNote | undefined, path: string, v: NoteText): Promise<string | null>;
        deleteNote(n: HistorianNote): Promise<void>;
    };
}

export class NoteDialogs {
    constructor(private host: NoteDialogHost) {}

    /** Opens the dialog for a new note at `t`, on the pen clicked on if any. */
    openNew(t: number, penId?: string): void {
        this.host.update({ dialog: { kind: 'note', t, penId, gen: this.host.generation() } as NoteDialog, dialogBusy: false, dialogError: null });
    }

    /** Opens the dialog to change a historian note (only for a user who may, and one that can be changed: noteFixed). */
    openEdit(n: HistorianNote): void {
        if (!this.host.canNote() || noteFixed(n)) return;
        this.host.update({ dialog: { kind: 'note', t: n.time, edit: n, gen: this.host.generation() } as NoteDialog, dialogBusy: false, dialogError: null });
    }

    /** Whether the dialog `d` is still about the chart on screen. */
    stillAsked(d: NoteDialog): boolean {
        return d.gen === this.host.generation();
    }

    /** The note dialog on screen, if it is still about the chart on screen. */
    private current(): NoteDialog | null {
        const d = this.host.state().dialog;
        return isNoteDialog(d) && this.stillAsked(d) ? d : null;
    }

    /** Another chart may be on screen: a note dialog opened on the one before closes. True when it closed one. */
    changed(): boolean {
        const d = this.host.state().dialog;
        if (!isNoteDialog(d) || this.stillAsked(d)) return false;
        this.host.update({ dialog: null, dialogBusy: false, dialogError: null });
        return true;
    }

    /**
     * The dialog submitted: on the tag pen chosen, stored in its historian (only by a user who may);
     * a new note without one is kept with the chart. A change of a historian note that can no longer
     * be stored there (the user may no longer store notes, or its pen left the chart) is refused with
     * why, its draft kept: it is never made a note of the chart beside the one in the historian.
     * Refused once the chart on screen is another.
     */
    async submit(v: NoteValues): Promise<void> {
        const d = this.current();
        if (!d) return;
        const pen = v.penId && this.host.canNote() ? this.host.notePens().find((p) => p.id === v.penId) : undefined;
        if (d.edit && !pen) {
            this.host.update({ dialogBusy: false, dialogError: this.unsaved() });
            return;
        }
        if (!pen) {
            // No tag pen to put it on: the note stays with this chart, within what a chart saves.
            const full = noteLimitRefusal(this.host.state().chart);
            if (full) {
                this.host.update({ dialogBusy: false, dialogError: full });
                return;
            }
            const notes = this.host.state().chart.notes;
            const id = newNoteId(notes, Date.now());
            this.host.update({ dialog: null, chart: { ...this.host.state().chart,
                notes: [...notes, { id, t: v.time, t2: v.endTime ?? undefined, text: v.text, color: v.color }] } });
            return;
        }
        this.host.update({ dialogBusy: true, dialogError: null });
        await this.write(d, () => this.host.overlays.saveNote(d.edit, pen.path, v));
    }

    /** The historian note the dialog changes, removed. Refused once the chart on screen is another. */
    async remove(n: HistorianNote): Promise<void> {
        const d = this.current();
        if (!d) return;
        if (!this.host.canNote()) {
            this.host.update({ dialogBusy: false, dialogError: this.unsaved() });
            return;
        }
        this.host.update({ dialogBusy: true, dialogError: null });
        await this.write(d, () => this.host.overlays.deleteNote(n));
    }

    /** Why a change of a historian note can no longer be stored (its draft stays in the dialog). */
    unsaved(): string {
        return this.host.canNote() ? 'This note can no longer be saved: its pen is no longer on the chart.'
            : 'This note can no longer be saved: you may no longer change notes here.';
    }

    /**
     * A note's save or delete, done or failed: only the dialog that asked closes or says why (not one
     * opened since). A write that is done but not complete (a move whose note at its old time is still
     * there) says why on the chart.
     */
    private async write(asked: NoteDialog, write: () => Promise<string | null | void>): Promise<void> {
        const still = () => this.host.mounted() && this.host.state().dialog === asked;
        try {
            const incomplete = await write();
            if (incomplete && this.host.mounted()) this.host.update({ notice: { kind: 'error', text: incomplete } });
            if (still()) this.host.update({ dialog: null, dialogBusy: false });
        } catch (e) {
            if (still()) this.host.update({ dialogBusy: false, dialogError: errorText(e) });
        }
    }
}
