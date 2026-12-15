/**
 * Export: every stored point of the pens on screen over the visible range, fetched page
 * by page from the gateway (bound pens come from their binding, the calculated pens the file
 * needs are evaluated on the raw data), then written as CSV or xlsx and downloaded. The whole
 * workflow (the output written and held for bound pens, their wait, the reads, the budgets and
 * the file) is `exportChart`, over the chart as the export started and a small host.
 */
import { boundAnswers, BoundPenDef, coverWords } from '../chart/boundPens';
import {
    buildTable, calcTooLarge, csvParts, ExportInfo, ExportPen, exportRefusal, exportSize, fileName, fileTooLarge, MAX_EXPORT_CELLS, MAX_EXPORT_TEXT,
    MAX_XLSX_STORED, readTooLarge, textSize, textTooLarge, xlsxEntries, xlsxRefusal, xlsxTooLarge
} from '../chart/exportData';
import { CalcOptions, CalcTooLarge } from '../chart/penData';
import { PenData, PenResult, readSeries } from '../chart/series';
import { PenState } from '../chart/state';
import { Deflater, zip } from '../chart/zip';
import { OutputRange } from './ChartOutput';
import { errorText } from './errors';

export interface ExportRequest {
    kind: 'csv' | 'xlsx';
    /** Tag pens to read raw: id and path. */
    tags: Array<{ id: string; path: string }>;
    /** Pens in the file, in order; data for tag and calculated pens is filled in here. */
    pens: Array<{ id: string; name: string; unit: string; source: string; kind: string; data?: PenData }>;
    /**
     * The rows of every bound pen the file needs: those in the file and the hidden inputs of its
     * calculations, held before anything is read (their points count first against
     * MAX_EXPORT_CELLS, their text against MAX_EXPORT_TEXT), each binding's rows once.
     */
    bound: PenData[];
    /**
     * Evaluates the calculated pens the file needs once the raw data is in; throws ExportTooLarge
     * before a result that could take them past what a browser can hold.
     */
    calculate(raw: Record<string, PenData>): Record<string, { data?: PenData; error?: { message: string } }>;
    info: ExportInfo;
    /** The configuration's export point limit (null: none), for every pen in the file, bound and calculated ones too. */
    maxPoints: number | null;
    request<T>(op: string, payload: Record<string, unknown>): Promise<T>;
    progress(text: string): void;
}

interface Page {
    t: number[];
    v: Array<number | string | null>;
    q?: number[];
    done: boolean;
    prior?: { t: number[]; v: Array<number | string | null>; q?: number[] };
    /** The export limit this page was charged against (a configuration changed meanwhile may have lowered it). */
    maxPoints?: number;
}

export class ExportTooLarge extends Error {}

/**
 * An export stopped because the chart switched to another configuration while it ran: nothing more
 * is asked of the gateway under the old one, and no file is saved.
 */
export class ExportCancelled extends Error {
    constructor() {
        super('Export stopped: the chart switched to another configuration.');
    }
}

/** An export of a range that starts after now: nothing is stored for it yet, so nothing is asked. */
export class NothingStored extends Error {
    constructor() {
        super('Nothing to export: this range starts after now, so nothing is stored for it yet.');
    }
}

/** Longest wait for a bound pen's binding to deliver the rows of the range exported, and how often it is looked at. */
export const BOUND_WAIT_MS = 10_000;
export const BOUND_POLL_MS = 250;

/** What the wait for bound pens reads of the chart as it is now. */
export interface BoundWaitHost {
    /** The bound pens' definitions now (a binding may answer while the export waits). */
    bound(): BoundPenDef[];
    mounted(): boolean;
    /** Says that the export waits for a binding. */
    waiting(): void;
    sleep(ms: number): Promise<void>;
    name(p: PenState): string;
}

/**
 * A bound pen that follows the range may not have its rows for the range exported yet: waits a
 * little for its binding (up to BOUND_WAIT_MS), then refuses rather than export old rows. `used`:
 * the pens the file needs (visible ones and the inputs of visible calculations); `range`: the
 * export's, as props.output gave it to the bindings, which a binding that gives its range must give
 * exactly (`boundAnswers`: from `dataStart` to `end`). A binding whose range is not one (a start
 * without an end, an end before its start) is waited for too, and refused with why. True when every
 * bound pen used has its rows; false when the chart went away meanwhile. Throws when one is not in
 * props.boundPens, or its binding is still behind.
 */
export async function waitForBound(pens: PenState[], used: ReadonlySet<string>, range: OutputRange, host: BoundWaitHost): Promise<boolean> {
    const mine = pens.filter((p) => p.kind === 'bound' && used.has(p.id));
    const behind = () => mine.map((p) => ({ p, def: host.bound().find((b) => b.id === p.ref) }))
        // (Exactly: a binding that read a moment less than the range exported is still behind, and
        // one that answers a wider range an earlier read.)
        .filter((x) => x.def && !boundAnswers(x.def, range));
    for (let waited = 0; behind().length && waited < BOUND_WAIT_MS; waited += BOUND_POLL_MS) {
        if (waited === 0) host.waiting();
        await host.sleep(BOUND_POLL_MS);
        if (!host.mounted()) return false;
    }
    const missing = mine.filter((p) => !host.bound().some((b) => b.id === p.ref));
    if (missing.length) {
        throw new Error(`${missing.map((p) => `${host.name(p)} (no bound pen '${p.ref}' in props.boundPens)`).join(', ')}: `
            + 'nothing to export for it.');
    }
    const late = behind();
    const invalid = late.filter((x) => x.def!.coverProblem);
    if (invalid.length) {
        throw new Error(invalid.map((x) => `${host.name(x.p)}: ${coverWords(x.def!, false)}`).join(' '));
    }
    if (late.length) {
        throw new Error(`${late.map((x) => host.name(x.p)).join(', ')}: the binding has not delivered rows `
            + 'for this range yet. Try again in a moment.');
    }
    return true;
}

/** The chart as an export starts: its pens, what they are called in the file, and how calculations are made. */
export interface ExportChart {
    kind: 'csv' | 'xlsx';
    /** Every pen of the chart (calculations refer to hidden ones too). */
    pens: PenState[];
    /** The pens in the file, in order: the visible ones. */
    visible: PenState[];
    /** The pens the file needs: the visible ones and what their calculations use (calc.penDependencies). */
    needed: ReadonlySet<string>;
    /** Tag pens to read raw: id and path. */
    tags: Array<{ id: string; path: string }>;
    /** The bound pens' definitions when the export starts. */
    bound: BoundPenDef[];
    /** A pen's column: its name, unit and source. */
    column(p: PenState): { name: string; unit: string; source: string };
    /** The calculated pens over their inputs (penData's evaluateCalcs). */
    calculate(pens: PenState[], inputs: Record<string, PenResult>, opts: CalcOptions): Record<string, PenResult>;
    info: ExportInfo;
    maxPoints: number | null;
    request<T>(op: string, payload: Record<string, unknown>): Promise<T>;
    progress(text: string): void;
}

/**
 * An export of the chart as it was when the export started, whatever is edited while it runs:
 * bound pens by their references, with their rows as bound (not the gap points the chart draws
 * between them), and calculated pens over the raw rows of their inputs. Only the calculations the
 * file needs are worked out (a hidden one no visible pen uses is not), each bounded before it is
 * made: at most MAX_EXPORT_CELLS calculated values in all.
 */
export function exportRequest(c: ExportChart): ExportRequest {
    const rowsOf = (p: PenState): PenData | undefined => c.bound.find((b) => b.id === p.ref)?.rows;
    return {
        kind: c.kind,
        tags: c.tags,
        pens: c.visible.map((p) => ({ id: p.id, ...c.column(p), kind: p.kind, data: p.kind === 'bound' ? rowsOf(p) : undefined })),
        // (Two pens of one binding hold its rows once.)
        bound: [...new Set(c.pens.filter((p) => p.kind === 'bound' && c.needed.has(p.id)).map(rowsOf))]
            .filter((d): d is PenData => d !== undefined),
        calculate: (raw) => {
            const inputs: Record<string, PenResult> = {};
            c.pens.forEach((p) => {
                if (!c.needed.has(p.id)) return;
                if (raw[p.id]) inputs[p.id] = { data: raw[p.id] };
                else if (p.kind === 'bound' && rowsOf(p)) inputs[p.id] = { data: rowsOf(p) };
            });
            try {
                return c.calculate(c.pens, inputs, { only: c.needed, maxValues: MAX_EXPORT_CELLS });
            } catch (e) {
                if (!(e instanceof CalcTooLarge)) throw e;
                const id = e.penId;
                const pen = c.pens.find((p) => p.id === id);
                throw new ExportTooLarge(calcTooLarge(pen ? c.column(pen).name : id));
            }
        },
        info: c.info,
        maxPoints: c.maxPoints,
        request: c.request,
        progress: c.progress
    };
}

/** Most pages read for one pen: far beyond any export budget, so a loop that never ends stops. */
const MAX_PAGES = 100_000;

/** What the reads of one export have used: points of every tag, and of the tags that are columns of the file. */
interface ReadCount {
    /** Points held for the export: the bound rows it needs, then every page read (MAX_EXPORT_CELLS). */
    read: number;
    columns: number;
    /** Characters of text values held (MAX_EXPORT_TEXT), bound rows in the file included. */
    text: number;
    /** The configuration's export limit (null: none), for the file's points. */
    maxPoints: number | null;
}

/**
 * Every stored point of one pen in the range, page by page; the gateway keeps the cursor
 * and its own budget. The value held from before the range comes first, flagged
 * so it feeds calculated pens without becoming a row of the file. Stops as soon as the export
 * read more than a browser can hold (points, or text as each page arrives), or the pens that are
 * columns of the file have more points than the file may (the rest of the file only adds to them).
 */
async function readAll(r: Pick<ExportRequest, 'request' | 'progress'>, token: string, pen: number, name: string, count: ReadCount, column: boolean):
    Promise<{ data: PenData; prior: boolean }> {
    const out: PenData = { mode: 'raw', t: [], v: [] };
    const q: number[] = [];
    let anyQ = false;
    let prior = false;
    const push = (d: PenData) => {
        for (let i = 0; i < d.t.length; i++) {
            const text = d.exact?.[i];
            if (text !== undefined) (out.exact ||= {})[out.t.length] = text;
            out.t.push(d.t[i]);
            out.v.push(d.v[i]);
            const qi = d.q ? d.q[i] : 0;
            anyQ = anyQ || qi !== 0;
            q.push(qi);
        }
    };
    for (let n = 0; ; n++) {
        if (n >= MAX_PAGES) throw new Error(`${name}: the export did not finish.`);
        const page = await r.request<Page>('export.page', { token, pen });
        if (page.prior) {
            const p = readSeries({ ...page.prior, mode: 'raw' });
            if (p.data && p.data.t.length) {
                push(p.data);
                count.text += textSize(p.data);
                prior = true;
            }
        }
        const s = readSeries({ ...page, mode: 'raw' });
        if (s.error || !s.data) {
            throw new Error(`${name}: ${s.error?.message ?? 'the gateway sent no points'}`);
        }
        push(s.data);
        // (The gateway's limit as it was when this page went out: the file is held to the lowest.)
        if (typeof page.maxPoints === 'number' && Number.isFinite(page.maxPoints)) {
            count.maxPoints = count.maxPoints === null ? page.maxPoints : Math.min(count.maxPoints, page.maxPoints);
        }
        count.read += s.data.t.length;
        if (column) count.columns += s.data.t.length;
        count.text += textSize(s.data);
        if (count.read > MAX_EXPORT_CELLS) throw new ExportTooLarge(readTooLarge());
        if (count.text > MAX_EXPORT_TEXT) throw new ExportTooLarge(textTooLarge());
        if (count.maxPoints !== null && count.columns > count.maxPoints) throw new ExportTooLarge(fileTooLarge(count.maxPoints));
        r.progress(`Exporting ${name}: ${(out.t.length - (prior ? 1 : 0)).toLocaleString('en')} points`);
        if (page.done === true) break;
        if (typeof page.done !== 'boolean') throw new Error(`${name}: the gateway sent an incomplete page.`);
    }
    if (anyQ) out.q = q;
    return { data: out, prior };
}

/**
 * What an xlsx entry is written through: raw deflate as its chunks come (CompressionStream), so an
 * entry is held only compressed; without CompressionStream stored as it comes, refused once the
 * file's uncompressed content passes MAX_XLSX_STORED.
 */
export function xlsxDeflater(): () => Deflater {
    const CS = (globalThis as unknown as { CompressionStream?: new (f: string) => TransformStream<Uint8Array, Uint8Array> }).CompressionStream;
    if (!CS) {
        let held = 0;
        return () => {
            const body: Uint8Array[] = [];
            return {
                write: async (chunk) => {
                    held += chunk.length;
                    if (held > MAX_XLSX_STORED) throw new ExportTooLarge(xlsxTooLarge());
                    body.push(chunk);
                },
                end: async () => ({ body, deflated: false })
            };
        };
    }
    return () => {
        const cs = new CS('deflate-raw');
        const writer = cs.writable.getWriter();
        const body: Uint8Array[] = [];
        // (Read as it is written: the stream holds only what it has not handed on yet.)
        const reading = (async () => {
            const reader = cs.readable.getReader();
            for (;;) {
                const { done, value } = await reader.read();
                if (done) return;
                body.push(value);
            }
        })();
        reading.catch(() => undefined);
        return {
            write: (chunk) => writer.write(chunk),
            end: async () => {
                await writer.close();
                await reading;
                return { body, deflated: true };
            },
            // (The stream and what it read so far go: an entry that failed leaves nothing open.)
            abort: async (reason) => {
                body.length = 0;
                await writer.abort(reason);
            }
        };
    };
}

/** The gateway's "too much for an export" refusals (points, or a page's bytes), as their own kind so the chart can say what to do. */
function tooLarge(e: unknown): unknown {
    if (e instanceof ExportTooLarge) return e;
    const text = errorText(e);
    return /^More than [\d,]+ /.test(text) && /choose a shorter range/.test(text) ? new ExportTooLarge(text) : e;
}

/**
 * The raw points of the export's tag pens (shown ones and inputs of calculated ones), the
 * export limit in force (the gateway's word on it, when it says one: at the start, then with each
 * page, the lowest of them) and the characters of text values held: the rows of every bound pen
 * the file needs (hidden inputs of its calculations too), counted first, and what was read. The
 * bound rows' points count first against the points a browser can hold too, numbers as well as
 * text, so an export they already fill asks the gateway nothing.
 */
export async function readTags(r: Pick<ExportRequest, 'tags' | 'pens' | 'bound' | 'info' | 'maxPoints' | 'request' | 'progress'>):
    Promise<{ raw: Record<string, PenData>; maxPoints: number | null; text: number }> {
    const raw: Record<string, PenData> = {};
    let maxPoints = r.maxPoints;
    const held = r.bound.reduce((n, d) => n + d.t.length, 0);
    if (held > MAX_EXPORT_CELLS) throw new ExportTooLarge(readTooLarge());
    let text = r.bound.reduce((n, d) => n + textSize(d), 0);
    if (text > MAX_EXPORT_TEXT) throw new ExportTooLarge(textTooLarge());
    if (r.tags.length) {
        let start: { token: string; maxPoints?: number | null };
        try {
            start = await r.request<{ token: string; maxPoints?: number | null }>('export.start', {
                paths: r.tags.map((t) => t.path), start: r.info.start, end: r.info.end
            });
        } catch (e) {
            throw tooLarge(e);
        }
        // (The gateway's limit as it is now, when it says one.)
        if (start.maxPoints !== undefined) maxPoints = start.maxPoints;
        const count: ReadCount = { read: held, columns: 0, maxPoints, text };
        for (let i = 0; i < r.tags.length; i++) {
            const t = r.tags[i];
            const pen = r.pens.find((p) => p.id === t.id);
            try {
                raw[t.id] = (await readAll(r, start.token, i, pen?.name ?? t.path, count, pen?.kind === 'tag')).data;
            } catch (e) {
                throw tooLarge(e);
            }
        }
        maxPoints = count.maxPoints;
        text = count.text;
    }
    return { raw, maxPoints, text };
}

/**
 * Reads, calculates, checks and writes the file, handed to `save`. Every budget is checked before
 * the table is built and encoded: the points (the configuration's and a browser's), and the text
 * values of everything read, bound and calculated.
 */
export async function runExport(r: ExportRequest, save: (file: Blob, name: string) => void): Promise<string> {
    const read = await readTags(r);
    const { raw, maxPoints } = read;
    const calc = r.calculate(raw);
    const text = Object.values(calc).reduce((n, c) => n + (c?.data ? textSize(c.data) : 0), read.text);
    if (text > MAX_EXPORT_TEXT) throw new ExportTooLarge(textTooLarge());
    const pens: ExportPen[] = r.pens.map((p) => {
        if (p.kind === 'calc' || p.kind === 'cond') {
            // (A condition: 1 inside its capsules, 0 outside.)
            const c = calc[p.id];
            if (!c?.data) throw new Error(`${p.name} cannot be exported: ${c?.error?.message ?? 'it could not be calculated'}`);
            return { name: p.name, unit: p.unit, source: p.source, data: c.data };
        }
        if (p.kind === 'tag' && !raw[p.id]) throw new Error(`${p.name}: no points were read.`);
        return { name: p.name, unit: p.unit, source: p.source, data: raw[p.id] ?? p.data ?? { mode: 'raw', t: [], v: [] } };
    });
    // The file's own size, before its table is built: the limit counts every pen in it (a bound
    // pen's rows and a calculation's results too, which the gateway never sees).
    const refusal = exportRefusal(exportSize(pens, r.info.start, r.info.end), maxPoints)
        ?? (r.kind === 'xlsx' ? xlsxRefusal(pens, r.info.start, r.info.end, r.info.timeZone) : null);
    if (refusal) throw new ExportTooLarge(refusal);
    r.progress('Writing the file…');
    const table = buildTable(pens, r.info.start, r.info.end);
    const name = fileName(r.info.title, r.info.start, r.info.timeZone, r.kind);
    let blob: Blob;
    if (r.kind === 'csv') {
        blob = new Blob(csvParts(table, r.info.timeZone), { type: 'text/csv;charset=utf-8' });
    } else {
        // (Each sheet made, deflated and let go of as it is written: none is held uncompressed.)
        blob = new Blob(await zip(xlsxEntries(table, pens, r.info), xlsxDeflater()) as BlobPart[],
            { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    }
    save(blob, name);
    return `${name}: ${table.times.length.toLocaleString('en')} row(s)`;
}

/** Hands a file to the browser as a download. */
export function download(file: Blob, name: string): void {
    const url = URL.createObjectURL(file);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    window.setTimeout(() => {
        URL.revokeObjectURL(url);
        a.remove();
    }, 5000);
}

/** What an export reads of the chart as it runs, and does to it. */
export interface ExportHost extends Omit<BoundWaitHost, 'name'> {
    /** Calls `stop` once the chart switches to another configuration; returns what ends that. */
    onSwitch(stop: () => void): () => void;
    /** props.output (ChartOutput): written with the export's range at once and held, then released. */
    output: { hold(range: OutputRange): void; release(): void };
    progress(text: string): void;
    save(file: Blob, name: string): void;
}

/**
 * The chart as an export starts, with the range it captured (ChartOutput.capture): the file's and the
 * bindings' range. `column` is asked once for every pen as the export starts (exportChart), so a
 * chart opened or edited meanwhile names no column; `calculate` works over the pens' facts as they
 * were then (the chart hands in a function over them).
 */
export type ExportStart = Omit<ExportChart, 'bound' | 'progress' | 'info'> & { info: Omit<ExportInfo, 'start' | 'end'>; range: OutputRange };

/**
 * An export from start to file over one captured range: with a bound pen on the chart, props.output
 * names that range at once and is held while the export waits for the bound pens it uses
 * (`waitForBound`, against the same range), then released, also when the wait fails; the file is
 * made from the chart as it was when the export started (`exportRequest`, its columns named then),
 * with the bound rows as they are once the wait is over. A range that starts after now asks nothing
 * (NothingStored). Null when the chart went away meanwhile, else what the file holds; throws why it
 * was refused or failed (ExportTooLarge for a budget), ExportCancelled as soon as the chart switches
 * configuration (`onSwitch`): in its wait for bound pens, during a gateway request (its answer is
 * not waited for) or between them, and before the file is saved.
 */
export async function exportChart(x: ExportStart, host: ExportHost): Promise<string | null> {
    const { range, ...rest } = x;
    if (range.end <= range.start) throw new NothingStored();
    // (Every name the export says, in the file and in its messages, as the export starts.)
    const columns = new Map(x.pens.map((p) => [p.id, x.column(p)] as const));
    const column = (p: PenState) => columns.get(p.id) ?? { name: p.id, unit: '', source: '' };
    let switched = false;
    let stop: (e: Error) => void = () => undefined;
    const stopped = new Promise<never>((_, reject) => { stop = reject; });
    stopped.catch(() => undefined);
    const off = host.onSwitch(() => {
        switched = true;
        stop(new ExportCancelled());
    });
    const still = () => {
        if (switched) throw new ExportCancelled();
    };
    // (Nothing is asked under another configuration, and nothing waited for once the chart switched.)
    const request = async <T>(op: string, payload: Record<string, unknown>): Promise<T> => {
        still();
        const answer = await Promise.race([x.request<T>(op, payload), stopped]);
        still();
        return answer;
    };
    const c: Omit<ExportChart, 'bound' | 'progress'> = { ...rest, column, request, info: { ...x.info, start: range.start, end: range.end } };
    const waits: BoundWaitHost = { ...host, name: (p) => column(p).name, sleep: (ms) => Promise.race([host.sleep(ms), stopped]),
        mounted: () => {
            if (!host.mounted()) return false;
            still();
            return true;
        } };
    const held = c.pens.some((p) => p.kind === 'bound');
    if (held) host.output.hold(range);
    let released = !held;
    const release = () => {
        if (released) return;
        released = true;
        host.output.release();
    };
    try {
        still();
        if (!await waitForBound(c.pens, c.needed, range, waits)) return null;
        release();
        return await runExport(exportRequest({ ...c, bound: host.bound(), progress: (text) => host.progress(text) }),
            (file, name) => {
                still();
                host.save(file, name);
            });
    } finally {
        off();
        release();
    }
}
