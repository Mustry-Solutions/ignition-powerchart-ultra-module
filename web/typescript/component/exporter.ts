/**
 * Export: every stored point of the pens on screen over the visible range, fetched page
 * by page from the gateway (bound pens come from their binding, calculated pens are
 * evaluated on the raw data), then written as CSV or xlsx and downloaded.
 */
import { buildTable, ExportInfo, ExportPen, exportRefusal, exportSize, fileName, toCsv, xlsxEntries } from '../chart/exportData';
import { PenData, readSeries } from '../chart/series';
import { zip, ZipEntry } from '../chart/zip';

export interface ExportRequest {
    kind: 'csv' | 'xlsx';
    /** Tag pens to read raw: id and path. */
    tags: Array<{ id: string; path: string }>;
    /** Pens in the file, in order; data for tag and calculated pens is filled in here. */
    pens: Array<{ id: string; name: string; unit: string; source: string; kind: string; data?: PenData }>;
    /** Evaluates calculated pens once the raw data is in. */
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
}

export class ExportTooLarge extends Error {}

/** Most pages read for one pen: far beyond any export budget, so a loop that never ends stops. */
const MAX_PAGES = 100_000;

/**
 * Every stored point of one pen in the range, page by page; the gateway keeps the cursor
 * and the point budget. The value held from before the range comes first, flagged
 * so it feeds calculated pens without becoming a row of the file.
 */
async function readAll(r: ExportRequest, token: string, pen: number, name: string): Promise<{ data: PenData; prior: boolean }> {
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
                prior = true;
            }
        }
        const s = readSeries({ ...page, mode: 'raw' });
        if (s.error || !s.data) {
            throw new Error(`${name}: ${s.error?.message ?? 'the gateway sent no points'}`);
        }
        push(s.data);
        r.progress(`Exporting ${name}: ${(out.t.length - (prior ? 1 : 0)).toLocaleString('en')} points`);
        if (page.done === true) break;
        if (typeof page.done !== 'boolean') throw new Error(`${name}: the gateway sent an incomplete page.`);
    }
    if (anyQ) out.q = q;
    return { data: out, prior };
}

async function deflate(chunks: Uint8Array[]): Promise<Uint8Array[] | undefined> {
    const CS = (globalThis as unknown as { CompressionStream?: new (f: string) => TransformStream }).CompressionStream;
    if (!CS) return undefined;
    try {
        const stream = new Blob(chunks as BlobPart[]).stream().pipeThrough(new CS('deflate-raw'));
        const buf = new Uint8Array(await new Response(stream).arrayBuffer());
        return [buf];
    } catch {
        return undefined;
    }
}

/** The gateway's "too many points" refusal, as its own kind so the chart can say what to do. */
function tooLarge(e: unknown): unknown {
    const text = e instanceof Error ? e.message : String(e);
    return /^More than \d+ points/.test(text) ? new ExportTooLarge(text) : e;
}

export async function runExport(r: ExportRequest): Promise<string> {
    const raw: Record<string, PenData> = {};
    let maxPoints = r.maxPoints;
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
        for (let i = 0; i < r.tags.length; i++) {
            const t = r.tags[i];
            const pen = r.pens.find((p) => p.id === t.id);
            try {
                raw[t.id] = (await readAll(r, start.token, i, pen?.name ?? t.path)).data;
            } catch (e) {
                throw tooLarge(e);
            }
        }
    }
    const calc = r.calculate(raw);
    const pens: ExportPen[] = r.pens.map((p) => {
        if (p.kind === 'calc') {
            const c = calc[p.id];
            if (!c?.data) throw new Error(`${p.name} cannot be exported: ${c?.error?.message ?? 'it could not be calculated'}`);
            return { name: p.name, unit: p.unit, source: p.source, data: c.data };
        }
        if (p.kind === 'tag' && !raw[p.id]) throw new Error(`${p.name}: no points were read.`);
        return { name: p.name, unit: p.unit, source: p.source, data: raw[p.id] ?? p.data ?? { mode: 'raw', t: [], v: [] } };
    });
    // The file's own size, before its table is built: the limit counts every pen in it (a bound
    // pen's rows and a calculation's results too, which the gateway never sees).
    const refusal = exportRefusal(exportSize(pens, r.info.start, r.info.end), maxPoints);
    if (refusal) throw new ExportTooLarge(refusal);
    r.progress('Writing the file…');
    const table = buildTable(pens, r.info.start, r.info.end);
    const name = fileName(r.info.title, r.info.start, r.info.timeZone, r.kind);
    let blob: Blob;
    if (r.kind === 'csv') {
        blob = new Blob([toCsv(table, r.info.timeZone)], { type: 'text/csv;charset=utf-8' });
    } else {
        const entries: ZipEntry[] = xlsxEntries(table, pens, r.info);
        for (const e of entries) {
            e.deflated = await deflate(e.data);
        }
        blob = new Blob(zip(entries) as BlobPart[], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    }
    const url = URL.createObjectURL(blob);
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
    return `${name}: ${table.times.length.toLocaleString('en')} row(s)`;
}
