/**
 * What the chart tells the view through props.output: the range bindings on it read (the range on
 * screen, from as far back as a comparison needs), sampled so a live chart tells them only when it
 * moved a twentieth of its span, and held while an export waits for its bound pens. An export
 * captures its range here once (`capture`) and both the output it holds and its check of the bound
 * pens use that one range, to the millisecond. The chart gives it what it shows now (a host); no
 * React, so it is tested on its own.
 */

/** A range as props.output gives it to bindings: the range on screen and the earliest time it needs. */
export interface OutputRange {
    start: number;
    end: number;
    /** The start less the longest comparison's shift: bound pens read from here. */
    dataStart: number;
}

/** props.output. */
export interface OutputValue extends OutputRange {
    live: boolean;
    chartId: string;
    title: string;
    changed: boolean;
}

/** The chart now, as props.output tells it. */
export interface OutputNow {
    start: number;
    end: number;
    live: boolean;
    /** The comparisons' shifts (ms back). */
    shifts: number[];
    chartId: string;
    title: string;
    changed: boolean;
}

export interface OutputHost {
    /** Whether props.output may be written: the chart is mounted and not in the Designer (see inDesigner). */
    writable(): boolean;
    now(): OutputNow;
    /** Writes props.output; throws where it is read-only. */
    write(out: OutputValue): void;
    setTimer(fn: () => void, ms: number): number;
    clearTimer(id: number): void;
}

/** How long a change waits before props.output follows it. */
export const OUTPUT_DELAY_MS = 500;

/** The range bindings read for a chart range and its comparisons' shifts. */
export function outputRange(start: number, end: number, shifts: number[]): OutputRange {
    return { start, end, dataStart: start - Math.max(0, ...shifts) };
}

/**
 * Whether a live chart moved too little since `last` to tell its bindings: the same span, comparisons
 * and saved chart, and its start less than a twentieth of its span on (with a comparison, a quarter
 * of its reach back, so the earlier period stays covered).
 */
export function liveStep(out: OutputValue, last: OutputValue | null): boolean {
    return !!last && out.live && last.live && out.chartId === last.chartId && out.title === last.title
        && out.changed === last.changed && out.end - out.start === last.end - last.start
        && out.start - out.dataStart === last.start - last.dataStart
        && Math.abs(out.start - last.start) < Math.min((out.end - out.start) / 20,
            out.dataStart < out.start ? (out.start - out.dataStart) / 4 : Infinity);
}

export class ChartOutput {
    constructor(private host: OutputHost) {}

    /** What was last written: a binding is judged against what it was asked. */
    private last: OutputValue | null = null;
    private timer = 0;
    /** Exports holding the output at their range. */
    private holds = 0;

    /** Wait for a settled range, or keep the pending write due while responsive live batches arrive. */
    schedule(keepPending = false): void {
        if (keepPending && this.timer) return;
        this.host.clearTimer(this.timer);
        this.timer = this.host.setTimer(() => {
            this.timer = 0;
            this.write(null);
        }, OUTPUT_DELAY_MS);
    }

    /** The range an export of the chart now reads, ending at `end` (now, for a live chart or one reaching past now). */
    capture(end: number): OutputRange {
        const c = this.host.now();
        return outputRange(c.start, end, c.shifts);
    }

    /**
     * Writes props.output at once with the export's range, so bindings on it read exactly that range,
     * and holds the writes that would follow (live ticks) until `release`.
     */
    hold(range: OutputRange): void {
        this.write(range);
        this.holds++;
    }

    /** Ends a hold; props.output follows the chart again. */
    release(): void {
        this.holds = Math.max(0, this.holds - 1);
        if (!this.holds) this.schedule();
    }

    /**
     * The end a range-bound pen should cover now: the end the chart last asked for (a live chart tells
     * its bindings only every twentieth of its span, so "now" would always look uncovered), or a fixed
     * range's end.
     */
    coverWanted(live: boolean, end: number): number {
        return live ? (this.last?.end ?? end) : end;
    }

    dispose(): void {
        this.host.clearTimer(this.timer);
    }

    /** Writes props.output: the chart now, or with `range` (an export's) at once, whatever a hold or a live step says. */
    private write(range: OutputRange | null): void {
        if (!this.host.writable() || (this.holds && !range)) return;
        const c = this.host.now();
        const out: OutputValue = { ...(range ?? outputRange(c.start, c.end, c.shifts)), live: c.live, chartId: c.chartId, title: c.title,
            changed: c.changed };
        if (!range && liveStep(out, this.last)) return;
        try {
            this.host.write(out);
            // (Only what was written counts as asked.)
            this.last = out;
        } catch {
            // Read-only in some designer states.
        }
    }
}
