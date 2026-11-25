/**
 * Export: every stored point of the pens on screen over the visible range, fetched page
 * by page from the gateway (bound pens come from their binding, calculated pens are
 * evaluated on the raw data), then written as CSV or xlsx and downloaded.
 */
import { buildTable, ExportInfo, ExportPen, fileName, toCsv, xlsxEntries } from '../chart/exportData';
import { PenData, readSeries } from '../chart/series';
import { zip, ZipEntry } from '../chart/zip';

export interface ExportRequest {
    kind: 'csv' | 'xlsx';
    /** Tag pens to read raw: id and path. */
    tags: Array<{ id: string; path: string }>;
    /** Pens in the file, in order; data for tag and calculated pens is filled in here. */
    pens: Array<{ id: string; name: string; unit: string; source: string; data?: PenData }>;
    /** Evaluates calculated pens once the raw data is in. */
    calculate(raw: Record<string, PenData>): Record<string, PenData>;
    info: ExportInfo;
    maxPoints: number;
    request<T>(op: string, payload: Record<string, unknown>): Promise<T>;
    progress(text: string): void;
}

interface Page {
    t: number[];
    v: Array<number | string | null>;
    q?: number[];
    done: boolean;
    nextStart?: number;
    nextSkip?: number;
}

export class ExportTooLarge extends Error {}

const PAGE = 20_000;

async function readAll(r: ExportRequest, path: string, name: string, budget: { left: number }): Promise<PenData> {
    const out: PenData = { mode: 'raw', t: [], v: [] };
    const q: number[] = [];
    let anyQ = false;
    let start = r.info.start;
    let skip = 0;
    for (let guard = 0; guard < 100_000; guard++) {
        const page = await r.request<Page>('export', { path, start, end: r.info.end, skip, limit: PAGE });
        const s = readSeries({ ...page, mode: 'raw' });
        if (s.error || !s.data) {
            throw new Error(`${name}: ${s.error?.message ?? 'no data'}`);
        }
        budget.left -= s.data.t.length;
        if (budget.left < 0) {
            throw new ExportTooLarge(`More than ${r.maxPoints.toLocaleString('en')} points: choose a shorter range or fewer pens.`);
        }
        for (let i = 0; i < s.data.t.length; i++) {
            out.t.push(s.data.t[i]);
            out.v.push(s.data.v[i]);
            const qi = s.data.q ? s.data.q[i] : 0;
            anyQ = anyQ || qi !== 0;
            q.push(qi);
        }
        r.progress(`Exporting ${name}: ${out.t.length.toLocaleString('en')} points`);
        if (page.done || page.nextStart === undefined) {
            break;
        }
        start = page.nextStart;
        skip = page.nextSkip ?? 0;
    }
    if (anyQ) out.q = q;
    return out;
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

export async function runExport(r: ExportRequest): Promise<string> {
    const budget = { left: r.maxPoints };
    const raw: Record<string, PenData> = {};
    for (const t of r.tags) {
        const pen = r.pens.find((p) => p.id === t.id);
        raw[t.id] = await readAll(r, t.path, pen?.name ?? t.path, budget);
    }
    const calc = r.calculate(raw);
    const pens: ExportPen[] = r.pens.map((p) => ({
        name: p.name, unit: p.unit, source: p.source, data: raw[p.id] ?? calc[p.id] ?? p.data ?? { mode: 'raw', t: [], v: [] }
    }));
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
