import { buildTable, calcTooLarge, columnName, CSV_PART_ROWS, csvParts, excelDate, exportRefusal, exportSize, fileName, fileTooLarge, MAX_EXPORT_CELLS, MAX_EXPORT_TEXT, MAX_XLSX_CELL_TEXT, readTooLarge, safeText, SHEET_CHUNK, textSize, textTooLarge, xlsxEntries, xlsxRefusal } from '../chart/exportData';
import { BOUND_WAIT_MS, BOUND_POLL_MS, BoundWaitHost, ExportCancelled, exportChart, ExportHost, exportRequest, ExportTooLarge, NothingStored, readTags, runExport, waitForBound, xlsxDeflater } from '../component/exporter';
import { PenState } from '../chart/state';
import { crc32, Deflater, zip } from '../chart/zip';
import { toCsv, unzipAll, unzipStored } from './exportFiles';
import { boundAnswers, BoundPenDef, parseBoundPens } from '../chart/boundPens';
import { GAP } from '../chart/series';
import { penDependencies } from '../chart/calc';
import { CalcOptions, CalcTooLarge, evaluateCalcs } from '../chart/penData';
import { PenFacts } from '../chart/penFacts';

const T0 = Date.UTC(2026, 10, 25, 9);
const pens = [
    { name: 'Flow', unit: 'm³/h', source: '[default]Line1/Flow', data: { mode: 'raw' as const, t: [T0 - 1000, T0, T0 + 1000, T0 + 2000], v: [9, 1, 2, 3] } },
    { name: 'Lab "pH"', unit: '', source: 'bound: lab', data: { mode: 'raw' as const, t: [T0 + 1000, T0 + 1500], v: [7, null], q: [0, 2] } }
];

describe('zip', () => {
    test('crc32 matches the known value', () => {
        expect(crc32([new TextEncoder().encode('123456789')]).toString(16)).toBe('cbf43926');
    });

    test('stored entries read back with their CRC', async () => {
        const bytes = concat(await zip([{ name: 'a.txt', chunks: () => [new TextEncoder().encode('hello')] }, { name: 'b/c.xml', chunks: () => [new Uint8Array(0)] }]));
        const files = unzipStored(bytes);
        expect(new TextDecoder().decode(files.get('a.txt'))).toBe('hello');
        expect(files.get('b/c.xml')!.length).toBe(0);
        // End of central directory record.
        expect(new DataView(bytes.buffer).getUint32(bytes.length - 22, true)).toBe(0x06054b50);
    });

    test('an entry\'s chunks are each written before the next is made, its CRC and size counted as they go', async () => {
        const enc = new TextEncoder();
        let made = 0;
        let written = 0;
        const chunks = function* () {
            for (let i = 0; i < 5; i++) {
                // (Nothing made ahead: the chunk before was written already.)
                expect(written).toBe(made);
                made++;
                yield enc.encode(`part ${i};`);
            }
        };
        const counting = (): Deflater => {
            const body: Uint8Array[] = [];
            return { write: async (c) => { written++; body.push(c); }, end: async () => ({ body, deflated: false }) };
        };
        const files = unzipStored(concat(await zip([{ name: 'a.txt', chunks }], counting)));
        expect(new TextDecoder().decode(files.get('a.txt'))).toBe('part 0;part 1;part 2;part 3;part 4;');
        expect(written).toBe(5);
    });

    test('an entry whose making fails aborts its deflater, and the failure is the zip\'s as it is', async () => {
        const aborted: unknown[] = [];
        const failing = new Error('the sheet could not be made');
        const deflater = (): Deflater => ({
            write: async () => undefined,
            end: async () => ({ body: [], deflated: true }),
            abort: async (reason) => { aborted.push(reason); }
        });
        const chunks = function* () {
            yield new TextEncoder().encode('row 1');
            throw failing;
        };
        await expect(zip([{ name: 'a.xml', chunks }], deflater)).rejects.toBe(failing);
        expect(aborted).toEqual([failing]);
    });
});

function concat(chunks: Uint8Array[]): Uint8Array {
    const out = new Uint8Array(chunks.reduce((s, c) => s + c.length, 0));
    let o = 0;
    for (const c of chunks) { out.set(c, o); o += c.length; }
    return out;
}

describe('export table, edge cases', () => {
    test('several points of one pen at one timestamp each get a row', () => {
        const a = { name: 'A', unit: '', source: 'x', data: { mode: 'raw' as const, t: [T0, T0, T0 + 1], v: [1, 2, 3] } };
        const b = { name: 'B', unit: '', source: 'y', data: { mode: 'raw' as const, t: [T0], v: [9] } };
        const t = buildTable([a, b], T0, T0 + 1);
        expect(t.times).toEqual([T0, T0, T0 + 1]);
        expect(t.values[0]).toEqual([1, 2, 3]);
        expect(t.values[1]).toEqual([9, undefined, undefined]);
    });

    test('large integers are written with their exact digits', () => {
        const p = { name: 'Counter', unit: '', source: 'x',
            data: { mode: 'raw' as const, t: [T0], v: [9007199254740992], exact: { 0: '9007199254740993' } } };
        expect(toCsv(buildTable([p], T0, T0), 'UTC')).toContain(',9007199254740993');
    });

    test('text that a spreadsheet would run is neutralised, header included', () => {
        expect(safeText('=HYPERLINK("x")')).toBe("'=HYPERLINK(\"x\")");
        expect(safeText('+1')).toBe("'+1");
        expect(safeText('@x')).toBe("'@x");
        expect(safeText('Running')).toBe('Running');
        const p = { name: '=cmd', unit: '', source: 'x', data: { mode: 'raw' as const, t: [T0], v: ['-2+3'] } };
        const csv = toCsv(buildTable([p], T0, T0), 'UTC');
        expect(csv).toContain("'=cmd");
        expect(csv).toContain('"\'-2+3"');
    });

    test('CSV: a text value is text, quoted, also when it looks like a number; numbers and exact digits are numbers', () => {
        const code = { name: 'Code', unit: '', source: 'x', data: { mode: 'raw' as const, t: [T0, T0 + 1, T0 + 2, T0 + 3, T0 + 4],
            v: ['001', '1', 1, 'say "hi"', 9007199254740992], exact: { 4: '9007199254740993' } } };
        const lines = toCsv(buildTable([code], T0, T0 + 4), 'UTC').slice(1).trim().split('\r\n').slice(1).map((l) => l.split(',').slice(1).join(','));
        expect(lines).toEqual(['"001"', '"1"', '1', '"say ""hi"""', '9007199254740993']);
        // (Text that looks like a negative number is still text, and neutralised as a formula would be.)
        const neg = { name: 'N', unit: '', source: 'x', data: { mode: 'raw' as const, t: [T0], v: ['-5'] } };
        expect(toCsv(buildTable([neg], T0, T0), 'UTC')).toContain(',"\'-5"');
    });

    test('xlsx: characters XML does not allow are left out, a character past U+FFFF kept', async () => {
        const p = { name: 'Text', unit: '', source: 'x', data: { mode: 'raw' as const, t: [T0],
            v: ['a\ufffeb\uffffc\ud800d\udc00e\u0001f\ud83d\ude00g'] } };
        const info = { title: '', start: T0, end: T0, timeZone: 'UTC', exportedAt: T0, exportedBy: '' };
        const files = unzipStored(concat(await zip(xlsxEntries(buildTable([p], T0, T0), [p], info))));
        const data = new TextDecoder().decode(files.get('xl/worksheets/sheet2.xml'));
        expect(data).toContain('>abcdef\ud83d\ude00g</t>');
        expect(data).not.toMatch(/[\ufffe\uffff]/);
    });
});

describe('a CSV file in parts', () => {
    test('one string per 50,000 lines, the BOM and header in the first only; joined, the file as one string', () => {
        const n = 2 * CSV_PART_ROWS + 1;
        const t = Array.from({ length: n }, (_, i) => T0 + i * 1000);
        const p = { name: 'Flow', unit: '', source: 'x', data: { mode: 'raw' as const, t, v: t.map((_, i) => i) } };
        const table = buildTable([p], T0, T0 + n * 1000);
        const parts = csvParts(table, 'UTC');
        // (The header and 49,999 rows, then 50,000, then the last 2.)
        expect(parts.map((x) => x.split('\r\n').length - 1)).toEqual([CSV_PART_ROWS, CSV_PART_ROWS, 2]);
        expect(parts[0].charCodeAt(0)).toBe(0xfeff);
        expect(parts[0].slice(1).startsWith('Timestamp (UTC),Flow')).toBe(true);
        expect(parts.slice(1).every((x) => x.charCodeAt(0) !== 0xfeff && x.startsWith('2026-'))).toBe(true);
        expect(parts.every((x) => x.endsWith('\r\n'))).toBe(true);
        expect(parts.join('')).toBe(toCsv(table, 'UTC'));
        expect(parts.join('').split('\r\n').length - 1).toBe(n + 1);
    });

    test('a table without rows is its header; a part ends on a whole row at any size', () => {
        const p = { name: 'Flow', unit: '', source: 'x', data: { mode: 'raw' as const, t: [T0, T0 + 1000, T0 + 2000], v: [1, 2, 3] } };
        expect(csvParts(buildTable([p], T0 + 5000, T0 + 6000), 'UTC')).toEqual(['\ufeffTimestamp (UTC),Flow\r\n']);
        const parts = csvParts(buildTable([p], T0, T0 + 2000), 'UTC', 2);
        expect(parts).toEqual(['\ufeffTimestamp (UTC),Flow\r\n2026-11-25T09:00:00.000+00:00,1\r\n', '2026-11-25T09:00:01.000+00:00,2\r\n2026-11-25T09:00:02.000+00:00,3\r\n']);
    });
});

describe('export table', () => {
    test('one row per timestamp in range, blanks where a pen has no point', () => {
        const t = buildTable(pens, T0, T0 + 2000);
        expect(t.times).toEqual([T0, T0 + 1000, T0 + 1500, T0 + 2000]);
        expect(t.values[0]).toEqual([1, 2, undefined, 3]);
        expect(t.values[1]).toEqual([undefined, 7, null, undefined]);
        expect(t.header).toEqual(['Timestamp', 'Flow (m³/h)', 'Lab "pH"', 'Lab "pH" quality']);
        expect(columnName(pens[1])).toBe('Lab "pH"');
    });

    test('CSV: BOM, zone in header, ISO timestamps, quoted names, quality text', () => {
        const csv = toCsv(buildTable(pens, T0, T0 + 2000), 'Europe/Brussels');
        const lines = csv.slice(1).trim().split('\r\n');
        expect(csv.charCodeAt(0)).toBe(0xfeff);
        expect(lines[0]).toBe('Timestamp (Europe/Brussels),Flow (m³/h),"Lab ""pH""","Lab ""pH"" quality"');
        expect(lines[1]).toBe('2026-11-25T10:00:00.000+01:00,1,,');
        expect(lines[2]).toBe('2026-11-25T10:00:01.000+01:00,2,7,Good');
        expect(lines[3]).toBe('2026-11-25T10:00:01.500+01:00,,,Bad');
        expect(lines).toHaveLength(5);
    });

    test('xlsx: a valid package with Chart and Data sheets and real dates', async () => {
        const info = { title: 'Line 1', start: T0, end: T0 + 2000, timeZone: 'Europe/Brussels', exportedAt: T0, exportedBy: 'alice' };
        const files = unzipStored(concat(await zip(xlsxEntries(buildTable(pens, T0, T0 + 2000), pens, info))));
        const names = [...files.keys()];
        expect(names).toEqual(expect.arrayContaining(['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml',
            'xl/styles.xml', 'xl/worksheets/sheet1.xml', 'xl/worksheets/sheet2.xml']));
        const wb = new TextDecoder().decode(files.get('xl/workbook.xml'));
        expect(wb).toContain('name="Chart"');
        expect(wb).toContain('name="Data"');
        const data = new TextDecoder().decode(files.get('xl/worksheets/sheet2.xml'));
        expect(data).toContain('Lab &quot;pH&quot;');
        expect(data).toContain(`<v>${excelDate(T0, 'Europe/Brussels')}</v>`);
        const chart = new TextDecoder().decode(files.get('xl/worksheets/sheet1.xml'));
        expect(chart).toContain('[default]Line1/Flow');
        expect(chart).toContain('alice');
    });

    test('Excel dates are wall-clock days since 1900', () => {
        expect(excelDate(Date.UTC(2026, 0, 1), 'UTC')).toBe(46023);
        expect(excelDate(Date.UTC(2026, 0, 1), 'Europe/Brussels')).toBeCloseTo(46023 + 1 / 24, 9);
    });

    test('file names are safe', () => {
        expect(fileName('Line 1: flows/pressures', T0, 'Europe/Brussels', 'xlsx')).toBe('Line 1 flows pressures 2026-11-25 1000.xlsx');
        expect(fileName('', T0, 'UTC', 'csv')).toBe('trend 2026-11-25 0900.csv');
    });
});

describe('a bound pen in an export', () => {
    const MIN = 60_000;
    const D0 = Date.UTC(2026, 10, 25, 0);
    test('writes the rows as bound, not the gap points the chart draws between them', () => {
        // Readings at 00:00 and 01:00 with gapAfter 15m: the chart breaks its line at 00:15.
        const [pen] = parseBoundPens([{ id: 'lab', gapAfter: '15m', data: [[D0, 7.1], [D0 + 60 * MIN, 7.2]] }]);
        expect(pen.data.t).toEqual([D0, D0 + 15 * MIN, D0 + 60 * MIN]);
        expect(pen.data.q).toEqual([0, GAP, 0]);
        // The export has the two readings, both good, and charges the limit for two points.
        expect(pen.rows.t).toEqual([D0, D0 + 60 * MIN]);
        const p = { name: 'Lab', unit: '', source: 'bound: lab', data: pen.rows };
        const table = buildTable([p], D0, D0 + 60 * MIN);
        expect(table.times).toEqual([D0, D0 + 60 * MIN]);
        expect(table.values[0]).toEqual([7.1, 7.2]);
        expect(exportSize([p], D0, D0 + 60 * MIN).points).toBe(2);
        expect(toCsv(table, 'UTC')).not.toMatch(/Bad/);
    });

    test('keeps a row the binding marks bad, with its quality', () => {
        const [pen] = parseBoundPens([{ id: 'lab', gapAfter: '15m',
            data: [{ t: D0, v: 7.1 }, { t: D0 + 5 * MIN, v: null, quality: 'Bad' }, { t: D0 + 60 * MIN, v: 7.2 }] }]);
        expect(pen.rows.t).toEqual([D0, D0 + 5 * MIN, D0 + 60 * MIN]);
        const table = buildTable([{ name: 'Lab', unit: '', source: 'bound: lab', data: pen.rows }], D0, D0 + 60 * MIN);
        expect(table.times).toEqual([D0, D0 + 5 * MIN, D0 + 60 * MIN]);
        expect(table.qualities[0][1]).toBeGreaterThanOrEqual(2);
        // (A bad row breaks the drawn line already: the chart adds no gap point after it.)
        expect(pen.data.t).toEqual(pen.rows.t);
    });
});

describe('the size of an export, before its table is built', () => {
    const pen = (t: number[], q?: number[]) => ({ name: 'p', unit: '', source: '', data: { mode: 'raw' as const, t, v: t.map(() => 1), ...(q ? { q } : {}) } });

    test('counts what buildTable makes: points in the range, rows on the union of times, cells', () => {
        const pens = [pen([0, 10, 20, 20, 30]), pen([5, 20, 40], [0, 2, 0])];
        const size = exportSize(pens, 10, 30);
        const table = buildTable(pens, 10, 30);
        expect(size.rows).toBe(table.times.length);
        // 10, 20, 20, 30 of the first; 20 of the second.
        expect(size.points).toBe(5);
        // Two value columns and the second pen's quality column.
        expect(size.cells).toBe(table.times.length * 3);
    });

    test('every pen in the file counts towards the limit, a bound or calculated one too', () => {
        // (A bound pen of 10,000 rows on a configuration of 1,000 points: refused, as a tag pen is.)
        const bound = pen(Array.from({ length: 10_000 }, (_, i) => i));
        const size = exportSize([bound], 0, 10_000);
        expect(exportRefusal(size, 1000)).toBe('The file would hold more than the 1,000 points an export may hold here: choose a shorter range or fewer pens.');
        expect(exportRefusal(size, 10_000)).toBeNull();
        expect(exportRefusal(size, null)).toBeNull();
    });

    test('a table too large for the browser is refused before it is built', () => {
        // Points at different times multiply: rows times columns.
        const rows = Math.ceil(MAX_EXPORT_CELLS / 4) + 1;
        const many = [0, 1, 2, 3].map((k) => pen(Array.from({ length: rows / 4 + 1 }, (_, i) => i * 4 + k)));
        const size = exportSize(many, 0, Infinity);
        expect(size.cells).toBeGreaterThan(MAX_EXPORT_CELLS);
        expect(exportRefusal(size, null)).toMatch(/^The table would have [\d,]+ rows, more than a browser can write/);
    });
});


describe('export reads', () => {
    /** A gateway whose tags each hold `per` points, a page of `page` at a time. */
    const gateway = (per: number, page: number, maxPoints: number | null) => {
        const sent: Array<{ op: string; payload: Record<string, any> }> = [];
        const at: Record<number, number> = {};
        const request = async <T>(op: string, payload: Record<string, any>): Promise<T> => {
            sent.push({ op, payload });
            if (op === 'export.start') return { token: 'x', maxPoints } as unknown as T;
            const from = at[payload.pen] ?? 0;
            const n = Math.min(page, per - from);
            at[payload.pen] = from + n;
            return { t: Array.from({ length: n }, (_, i) => from + i), v: Array.from({ length: n }, () => 1), done: from + n >= per } as unknown as T;
        };
        return { sent, request };
    };
    const info = { title: '', start: 0, end: 1e12, timeZone: 'UTC', exportedAt: 0, exportedBy: '' };
    const tag = (id: string) => ({ id, path: `[default]${id}` });

    test('inputs of a calculated pen do not count as points of the file', async () => {
        // Two hidden inputs of 800 points each, with a limit of 1,000: read, the file counts later.
        const g = gateway(800, 500, 1000);
        const r = await readTags({ bound: [], tags: [tag('a'), tag('b')], pens: [{ id: 'c', name: 'Sum', unit: '', source: '', kind: 'calc' }],
            info, maxPoints: 1000, request: g.request, progress: () => undefined });
        expect(r.raw.a.t.length + r.raw.b.t.length).toBe(1600);
        expect(r.maxPoints).toBe(1000);
    });

    test('pens that are columns stop the reads as soon as the file cannot hold them', async () => {
        const g = gateway(800, 500, 1000);
        const pens = ['a', 'b', 'c'].map((id) => ({ id, name: id, unit: '', source: '', kind: 'tag' }));
        await expect(readTags({ bound: [], tags: [tag('a'), tag('b'), tag('c')], pens, info, maxPoints: 1000, request: g.request, progress: () => undefined }))
            .rejects.toThrow(new ExportTooLarge(fileTooLarge(1000)));
        // (Refused on the second pen's first page: the third was never asked for.)
        expect(g.sent.filter((s) => s.op === 'export.page' && s.payload.pen === 2)).toHaveLength(0);
    });

    test('an export stops once it read more than a browser can hold, also without a limit', async () => {
        const g = gateway(MAX_EXPORT_CELLS, 2_000_000, null);
        await expect(readTags({ bound: [], tags: [tag('a'), tag('b')], pens: [{ id: 'c', name: 'Sum', unit: '', source: '', kind: 'calc' }],
            info, maxPoints: null, request: g.request, progress: () => undefined })).rejects.toThrow(new ExportTooLarge(readTooLarge()));
        expect(g.sent.filter((s) => s.op === 'export.page' && s.payload.pen === 1).length).toBeLessThanOrEqual(1);
    });

    test('a limit lowered while the export runs holds the file to it from the page that says so', async () => {
        // (Pages of 300 points; from the second page on the gateway charges them against 500.)
        const sent: string[] = [];
        let pages = 0;
        const request = async <T>(op: string): Promise<T> => {
            sent.push(op);
            if (op === 'export.start') return { token: 'x', maxPoints: 1000 } as unknown as T;
            pages++;
            const from = (pages - 1) * 300;
            return { t: Array.from({ length: 300 }, (_, i) => from + i), v: Array.from({ length: 300 }, () => 1),
                done: pages >= 3, maxPoints: pages === 1 ? 1000 : 500 } as unknown as T;
        };
        const pens = [{ id: 'a', name: 'a', unit: '', source: '', kind: 'tag' }];
        await expect(readTags({ bound: [], tags: [tag('a')], pens, info, maxPoints: 1000, request, progress: () => undefined }))
            .rejects.toThrow(new ExportTooLarge(fileTooLarge(500)));
        expect(sent.filter((op) => op === 'export.page')).toHaveLength(2);
        // (Hidden inputs fit: the file is checked against the lower limit afterwards.)
        pages = 0;
        const r = await readTags({ bound: [], tags: [tag('a')], pens: [], info, maxPoints: 1000, request, progress: () => undefined });
        expect(r.maxPoints).toBe(500);
    });

    test('the bound rows an export needs count against the points a browser can hold before anything is read, numbers too', async () => {
        // (Sol, round 29: a hidden numeric bound input of a visible calculation, with a tag pen of
        // a few pages beside it. Lengths only: the values are never looked at for numbers.)
        const big = (n: number) => ({ mode: 'raw' as const, t: new Array<number>(n), v: new Array<number>(n) });
        const lab: PenState = { id: 'p1', kind: 'bound', ref: 'lab', color: '#000', visible: false, axis: 'auto', line: 'linear' };
        const flow: PenState = { id: 'p2', kind: 'tag', path: '[default]Flow', color: '#000', visible: true, axis: 'auto', line: 'linear' };
        const calc: PenState = { id: 'p3', kind: 'calc', expr: '{A} + 0', inputs: [{ pen: 'p1', name: 'A' }], color: '#000', visible: true, axis: 'auto', line: 'linear' };
        const run = async (bound: number, tagPoints: number) => {
            const g = gateway(tagPoints, 1_000, null);
            let calculated = 0;
            const r = exportRequest({
                kind: 'csv', pens: [lab, flow, calc], visible: [flow, calc], needed: new Set(['p1', 'p2', 'p3']),
                tags: [{ id: 'p2', path: flow.path! }], bound: [{ id: 'lab', name: 'Lab', rows: big(bound) } as BoundPenDef],
                column: (p) => ({ name: p.id, unit: '', source: p.kind }),
                calculate: () => { calculated++; return {}; },
                info, maxPoints: null, request: g.request, progress: () => undefined
            });
            const result = await runExport(r, () => undefined).then(() => null, (e) => e);
            return { result, sent: g.sent.map((s) => s.op), calculated };
        };
        // Over the budget alone: refused before the gateway is asked anything, nothing calculated.
        const over = await run(MAX_EXPORT_CELLS + 1, 10);
        expect(over.result).toEqual(new ExportTooLarge(readTooLarge()));
        expect(over.sent).toEqual([]);
        expect(over.calculated).toBe(0);
        // Within it alone, the tag's pages take the export past it: refused on the page that does.
        const shared = await run(MAX_EXPORT_CELLS - 1_500, 3_000);
        expect(shared.result).toEqual(new ExportTooLarge(readTooLarge()));
        expect(shared.sent).toEqual(['export.start', 'export.page', 'export.page']);
        // Two pens of one binding hold its rows once.
        const rows = big(MAX_EXPORT_CELLS / 2 + 1);
        const twice = exportRequest({
            kind: 'csv', pens: [lab, { ...lab, id: 'p4' }], visible: [lab, { ...lab, id: 'p4' }], needed: new Set(['p1', 'p4']), tags: [],
            bound: [{ id: 'lab', name: 'Lab', rows } as BoundPenDef], column: (p) => ({ name: p.id, unit: '', source: p.kind }),
            calculate: () => ({}), info, maxPoints: null, request: async () => { throw new Error('not asked'); }, progress: () => undefined
        });
        expect(twice.bound).toEqual([rows]);
        await expect(readTags(twice)).resolves.toMatchObject({ raw: {} });
    });

    test('the gateway\'s refusal of too many points says so as one', async () => {
        const request = async <T>(op: string): Promise<T> => {
            if (op === 'export.start') return { token: 'x', maxPoints: 1000 } as unknown as T;
            throw new Error('More than 1000 points stored for [default]a in this range, more than an export may hold: choose a shorter range.');
        };
        await expect(readTags({ bound: [], tags: [tag('a')], pens: [], info, maxPoints: 1000, request, progress: () => undefined }))
            .rejects.toBeInstanceOf(ExportTooLarge);
    });
});

describe('an export waits for its bound pens', () => {
    const START = T0 - 3_600_000;
    const R = { start: START, end: T0, dataStart: START };
    const pen = (id: string, over: Partial<PenState>): PenState => ({ id, kind: 'bound', color: '#000', visible: true, axis: 'auto', line: 'linear', ...over });
    const lab = pen('p1', { ref: 'lab' });
    const def = (covers: { start: number; end: number } | undefined) =>
        parseBoundPens([{ id: 'lab', name: 'Lab', data: [{ t: T0 - 1000, v: 1 }], ...(covers ?? {}) }]);
    /** A chart whose binding answers after `after` ms of waiting (never: Infinity). */
    function host(after: number, start = START) {
        let waited = 0;
        const said: string[] = [];
        let mounted = true;
        const h: BoundWaitHost & { said: string[]; waited: () => number; leave: () => void } = {
            bound: () => def(waited >= after ? { start, end: T0 } : { start: start - 7_200_000, end: T0 - 3_600_000 }),
            mounted: () => mounted,
            waiting: () => said.push('waiting'),
            sleep: async (ms) => { waited += ms; },
            name: (p) => p.ref!,
            said, waited: () => waited, leave: () => { mounted = false; }
        };
        return h;
    }

    test('a binding that covers the range already: no wait', async () => {
        const h = host(0);
        expect(await waitForBound([lab], new Set(['p1']), R, h)).toBe(true);
        expect(h.said).toEqual([]);
        expect(h.waited()).toBe(0);
    });

    test('a binding that answers within the wait: said once, then ready', async () => {
        const h = host(2000);
        expect(await waitForBound([lab], new Set(['p1']), R, h)).toBe(true);
        expect(h.said).toEqual(['waiting']);
        expect(h.waited()).toBe(2000);
    });

    test('a binding still behind after the wait is refused with the pen\'s name; a pen not used is not waited for', async () => {
        const h = host(Infinity);
        await expect(waitForBound([lab], new Set(['p1']), R, h)).rejects.toThrow(/lab: the binding has not delivered rows for this range yet/);
        expect(h.waited()).toBe(BOUND_WAIT_MS);
        const idle = host(Infinity);
        expect(await waitForBound([lab], new Set(), R, idle)).toBe(true);
        expect(idle.waited()).toBe(0);
    });

    test('the export needs the range covered exactly: a binding that ended 900 ms early is behind, though the chart draws it', async () => {
        const early = { ...host(Infinity), bound: () => def({ start: START, end: T0 - 900 }) };
        await expect(waitForBound([lab], new Set(['p1']), R, early)).rejects.toThrow(/lab: the binding has not delivered rows/);
        expect(boundAnswers(early.bound()[0], R)).toBe(false);
        const late = { ...host(Infinity), bound: () => def({ start: START + 1, end: T0 }) };
        await expect(waitForBound([lab], new Set(['p1']), R, late)).rejects.toThrow(/the binding has not delivered rows/);
        const exact = { ...host(Infinity), bound: () => def({ start: START, end: T0 }) };
        expect(await waitForBound([lab], new Set(['p1']), R, exact)).toBe(true);
    });

    test('after a zoom in, the rows of an earlier, wider read are not the answer: waited for until the binding gives the range asked', async () => {
        // The chart showed a day; zoomed into its last hour, the binding still holds the day's rows.
        let waited = 0;
        const zoomed = { ...host(Infinity), sleep: async (ms: number) => { waited += ms; },
            bound: () => def(waited >= 750 ? { start: START, end: T0 } : { start: T0 - 86_400_000, end: T0 }) };
        expect(await waitForBound([lab], new Set(['p1']), R, zoomed)).toBe(true);
        expect(waited).toBe(750);
        // With a comparison the binding is asked from dataStart, and must give that.
        const compared = { ...R, dataStart: START - 86_400_000 };
        const behind = { ...host(Infinity), bound: () => def({ start: START, end: T0 }) };
        await expect(waitForBound([lab], new Set(['p1']), compared, behind)).rejects.toThrow(/the binding has not delivered rows/);
        const answered = { ...host(Infinity), bound: () => def({ start: START - 86_400_000, end: T0 }) };
        expect(await waitForBound([lab], new Set(['p1']), compared, answered)).toBe(true);
    });

    test('a binding that gives part of a range or one that is not a range is waited for, then refused with why; one with neither is complete', async () => {
        const given = (o: object) => ({ ...host(Infinity), bound: () => parseBoundPens([{ id: 'lab', name: 'Lab', data: [{ t: T0 - 1000, v: 1 }], ...o }]) });
        // (A start with a null end, and the rows of an earlier query: not "no range".)
        const open = given({ start: START, end: null });
        await expect(waitForBound([lab], new Set(['p1']), R, open)).rejects.toThrow(/^lab: it gives a start but no end for its rows, so the range its rows cover is not known\. Give both start and end, or neither\.$/);
        expect(open.waited()).toBe(BOUND_WAIT_MS);
        await expect(waitForBound([lab], new Set(['p1']), R, given({ end: T0 }))).rejects.toThrow(/an end but no start/);
        await expect(waitForBound([lab], new Set(['p1']), R, given({ start: T0, end: START }))).rejects.toThrow(/its end is before its start/);
        await expect(waitForBound([lab], new Set(['p1']), R, given({ start: 'soon', end: T0 }))).rejects.toThrow(/its start is not a time/);
        await expect(waitForBound([lab], new Set(['p1']), R, given({ start: START, end: {} }))).rejects.toThrow(/its end is not a time/);
        const none = given({});
        expect(await waitForBound([lab], new Set(['p1']), R, none)).toBe(true);
        expect(none.waited()).toBe(0);
    });

    test('a binding that clears start and end (null) while its query runs holds older rows: waited for, then refused with why (Sol, round 31)', async () => {
        const given = (o: object) => ({ ...host(Infinity), bound: () => parseBoundPens([{ id: 'lab', name: 'Lab', data: [{ t: T0 - 1000, v: 1 }], ...o }]) });
        const cleared = given({ start: null, end: null });
        expect(boundAnswers(cleared.bound()[0], R)).toBe(false);
        await expect(waitForBound([lab], new Set(['p1']), R, cleared)).rejects.toThrow(
            /^lab: it gives neither a start nor an end for its rows, so the range its rows cover is not known\. Give both start and end, or neither\.$/);
        expect(cleared.waited()).toBe(BOUND_WAIT_MS);
        await expect(waitForBound([lab], new Set(['p1']), R, given({ start: null, end: undefined }))).rejects.toThrow(/neither a start nor an end/);
        // Its query done, the binding gives the range asked: exported.
        let waited = 0;
        const done = { ...host(Infinity), sleep: async (ms: number) => { waited += ms; },
            bound: () => parseBoundPens([{ id: 'lab', data: [], ...(waited >= 500 ? { start: START, end: T0 } : { start: null, end: null }) }]) };
        expect(await waitForBound([lab], new Set(['p1']), R, done)).toBe(true);
    });

    test('a binding whose range becomes whole within the wait is exported', async () => {
        let waited = 0;
        const h = { ...host(Infinity), sleep: async (ms: number) => { waited += ms; },
            bound: () => parseBoundPens([{ id: 'lab', data: [], start: START, end: waited >= 500 ? T0 : null }]) };
        expect(await waitForBound([lab], new Set(['p1']), R, h)).toBe(true);
        expect(waited).toBe(500);
    });

    test('a bound pen not in props.boundPens says so; a chart that went away stops waiting', async () => {
        const h = host(0);
        await expect(waitForBound([pen('p2', { ref: 'gone' })], new Set(['p2']), R, h)).rejects.toThrow(/gone \(no bound pen 'gone' in props.boundPens\)/);
        const away = host(Infinity);
        const sleep = away.sleep;
        away.sleep = async (ms) => { await sleep(ms); away.leave(); };
        expect(await waitForBound([lab], new Set(['p1']), R, away)).toBe(false);
    });

    test('the export\'s input: the visible pens as columns, bound rows as bound, calculations over raw and bound rows', () => {
        const flow: PenState = { id: 'p3', kind: 'tag', path: '[default]Line1/Flow', color: '#000', visible: true, axis: 'auto', line: 'linear' };
        const sum: PenState = { id: 'p4', kind: 'calc', expr: '{A} + {B}', inputs: [{ pen: 'p1', name: 'A' }, { pen: 'p3', name: 'B' }], color: '#000', visible: true, axis: 'auto', line: 'linear' };
        const hidden = { ...lab, visible: false };
        const seen: Array<Record<string, unknown>> = [];
        const r = exportRequest({
            kind: 'csv', pens: [hidden, flow, sum], visible: [flow, sum], needed: new Set(['p1', 'p3', 'p4']), tags: [{ id: 'p3', path: flow.path! }],
            bound: def(undefined),
            column: (p) => ({ name: p.id, unit: '', source: p.kind }),
            calculate: (_pens, inputs) => { seen.push(inputs); return {}; },
            info: { title: '', start: START, end: T0, timeZone: 'UTC', exportedAt: T0, exportedBy: '' }, maxPoints: null,
            request: () => Promise.reject(new Error('no')), progress: () => undefined
        });
        expect(r.pens.map((p) => [p.id, p.name, p.kind])).toEqual([['p3', 'p3', 'tag'], ['p4', 'p4', 'calc']]);
        r.calculate({ p3: { mode: 'raw', t: [T0], v: [2] } });
        expect(Object.keys(seen[0]).sort()).toEqual(['p1', 'p3']);
        expect((seen[0].p1 as { data: { v: unknown[] } }).data.v).toEqual([1]);
    });

    test('one visible tag and many hidden calculations: none of them is worked out, nor bounded against', () => {
        const flow: PenState = { id: 'p1', kind: 'tag', path: '[default]Line1/Flow', color: '#000', visible: true, axis: 'auto', line: 'linear' };
        const hidden: PenState[] = Array.from({ length: 80 }, (_, i) => ({ id: `c${i}`, kind: 'calc', expr: `{A} * ${i + 2}`, inputs: [{ pen: 'p1', name: 'A' }],
            color: '#000', visible: false, axis: 'auto', line: 'linear' }));
        const all = [flow, ...hidden];
        const needed = penDependencies(all);
        expect([...needed]).toEqual(['p1']);
        const made: string[][] = [];
        const f = new PenFacts({ tagInfo: {}, tagLimits: {}, bound: [], tz: 'UTC', stateColors: [] });
        const r = exportRequest({
            kind: 'csv', pens: all, visible: [flow], needed, tags: [{ id: 'p1', path: flow.path! }], bound: [],
            column: (p) => ({ name: p.id, unit: '', source: p.kind }),
            calculate: (pens, inputs, opts) => {
                const out = evaluateCalcs(pens, inputs, f, opts);
                made.push(Object.keys(out));
                return out;
            },
            info: { title: '', start: T0, end: T0 + 1e9, timeZone: 'UTC', exportedAt: T0, exportedBy: '' }, maxPoints: null,
            request: () => Promise.reject(new Error('no')), progress: () => undefined
        });
        // (80 results the length of the tag's points were made before, none now.)
        const n = 1000;
        const t = new Array<number>(n);
        for (let i = 0; i < n; i++) t[i] = T0 + i;
        expect(r.calculate({ p1: { mode: 'raw', t, v: t } })).toEqual({});
        expect(made).toEqual([[]]);
    });

    test('a sum of two tags over 500,001 timestamps is made within the export\'s budget, not the chart\'s', () => {
        const a: PenState = { id: 'p1', kind: 'tag', path: '[default]A', color: '#000', visible: false, axis: 'auto', line: 'linear' };
        const b: PenState = { id: 'p2', kind: 'tag', path: '[default]B', color: '#000', visible: false, axis: 'auto', line: 'linear' };
        const sum: PenState = { id: 'c1', kind: 'calc', expr: '{A} + {B}', inputs: [{ pen: 'p1', name: 'A' }, { pen: 'p2', name: 'B' }], color: '#000', visible: true, axis: 'auto', line: 'linear' };
        const all = [a, b, sum];
        const f = new PenFacts({ tagInfo: {}, tagLimits: {}, bound: [], tz: 'UTC', stateColors: [] });
        const r = exportRequest({
            kind: 'csv', pens: all, visible: [sum], needed: new Set(['p1', 'p2', 'c1']),
            tags: [{ id: 'p1', path: a.path! }, { id: 'p2', path: b.path! }], bound: [],
            column: (p) => ({ name: p.id, unit: '', source: p.kind }),
            calculate: (pens, inputs, opts) => evaluateCalcs(pens, inputs, f, opts),
            info: { title: '', start: T0, end: T0 + 1e9, timeZone: 'UTC', exportedAt: T0, exportedBy: '' }, maxPoints: null,
            request: () => Promise.reject(new Error('no')), progress: () => undefined
        });
        const n = 500_001;
        const t = new Array<number>(n);
        const v = new Array<number>(n);
        for (let i = 0; i < n; i++) {
            t[i] = T0 + i * 1000;
            v[i] = i;
        }
        const out = r.calculate({ p1: { mode: 'raw', t, v }, p2: { mode: 'raw', t, v } });
        expect(out.c1.error).toBeUndefined();
        expect(out.c1.data!.t.length).toBe(n);
        expect(out.c1.data!.v[n - 1]).toBe(2 * (n - 1));
        // On the chart, with no export budget, the same sum is too many points to align.
        const chart = evaluateCalcs(all, { p1: { data: { mode: 'raw', t, v } }, p2: { data: { mode: 'raw', t, v } } }, f);
        expect(chart.c1.error?.message).toBe('Too many points to calculate. Choose a shorter range.');
    });

    test('a calculation the file needs that could take the calculated values past the budget is refused, named, unmade', () => {
        const flow: PenState = { id: 'p1', kind: 'tag', path: '[default]Line1/Flow', color: '#000', visible: false, axis: 'auto', line: 'linear' };
        const big: PenState = { id: 'c1', kind: 'calc', expr: '{A} * 2', inputs: [{ pen: 'p1', name: 'A' }], color: '#000', visible: true, axis: 'auto', line: 'linear' };
        const asked: Array<CalcOptions> = [];
        const r = exportRequest({
            kind: 'csv', pens: [flow, big], visible: [big], needed: new Set(['p1', 'c1']), tags: [{ id: 'p1', path: flow.path! }], bound: [],
            column: (p) => ({ name: p.id === 'c1' ? 'Flow x2' : p.id, unit: '', source: p.kind }),
            calculate: (_pens, _inputs, opts) => {
                asked.push(opts);
                throw new CalcTooLarge('c1', MAX_EXPORT_CELLS + 1);
            },
            info: { title: '', start: T0, end: T0 + 1e9, timeZone: 'UTC', exportedAt: T0, exportedBy: '' }, maxPoints: null,
            request: () => Promise.reject(new Error('no')), progress: () => undefined
        });
        expect(() => r.calculate({ p1: { mode: 'raw', t: [T0], v: [1] } })).toThrow(new ExportTooLarge(calcTooLarge('Flow x2')));
        expect(asked[0].maxValues).toBe(MAX_EXPORT_CELLS);
        expect([...asked[0].only!]).toEqual(['p1', 'c1']);
        expect(calcTooLarge('Flow x2')).toBe('Calculating Flow x2 could take the calculated values of this export past the 20,000,000 '
            + 'a browser can hold: choose a shorter range or fewer calculated pens.');
    });
});


describe('an export\'s text budget', () => {
    const info = { title: '', start: 0, end: 1e12, timeZone: 'UTC', exportedAt: 0, exportedBy: '' };
    const KIB4 = 'x'.repeat(4096);

    test('text values are counted as characters, the exact digits of a number too', () => {
        expect(textSize({ mode: 'raw', t: [1, 2, 3], v: ['ab', 5, null], exact: { 1: '12345678901234567890' } })).toBe(22);
        expect(textTooLarge()).toBe('More than 100 MB of text values for this export: choose a shorter range or fewer pens.');
    });

    test('pages of long text stop the reads once their text passes the budget, whatever the point count', async () => {
        let pages = 0;
        const request = async <T>(op: string): Promise<T> => {
            if (op === 'export.start') return { token: 'x', maxPoints: null } as unknown as T;
            pages++;
            const from = (pages - 1) * 20_000;
            return { t: Array.from({ length: 20_000 }, (_, i) => from + i), v: Array.from({ length: 20_000 }, () => KIB4), done: false } as unknown as T;
        };
        const pens = [{ id: 'a', name: 'a', unit: '', source: '', kind: 'tag' }];
        await expect(readTags({ bound: [], tags: [{ id: 'a', path: '[default]a' }], pens, info, maxPoints: null, request, progress: () => undefined }))
            .rejects.toThrow(new ExportTooLarge(textTooLarge()));
        // (20,000 points of 4 KiB are 82 MB: the second page passes 100 MB.)
        expect(pages).toBe(Math.ceil(MAX_EXPORT_TEXT / (20_000 * 4096)));
    });

    test('a bound pen\'s text in the file counts first: nothing is read past the budget', async () => {
        const n = Math.ceil(MAX_EXPORT_TEXT / 4096) + 1;
        const rows = { mode: 'raw' as const, t: Array.from({ length: n }, (_, i) => i), v: Array.from({ length: n }, () => KIB4) };
        const asked: string[] = [];
        await expect(readTags({ bound: [rows], tags: [{ id: 'a', path: '[default]a' }], pens: [{ id: 'b', name: 'Lab', unit: '', source: '', kind: 'bound', data: rows }],
            info, maxPoints: null, request: async (op) => { asked.push(op); throw new Error('not asked'); }, progress: () => undefined }))
            .rejects.toThrow(new ExportTooLarge(textTooLarge()));
        expect(asked).toEqual([]);
    });

    test('a hidden bound input of a visible calculation counts first too: nothing is read, nothing calculated', async () => {
        const n = Math.ceil(MAX_EXPORT_TEXT / 4096) + 1;
        const t = Array.from({ length: n }, (_, i) => i);
        const lab: PenState = { id: 'p1', kind: 'bound', ref: 'lab', color: '#000', visible: false, axis: 'auto', line: 'linear' };
        const flow: PenState = { id: 'p2', kind: 'tag', path: '[default]Flow', color: '#000', visible: true, axis: 'auto', line: 'linear' };
        const calc: PenState = { id: 'p3', kind: 'calc', expr: '{A} + 0', inputs: [{ pen: 'p1', name: 'A' }], color: '#000', visible: true, axis: 'auto', line: 'linear' };
        // (Another hidden bound pen no visible pen uses is not held: not counted.)
        const unused: PenState = { ...lab, id: 'p4', ref: 'other' };
        const rows = { mode: 'raw' as const, t, v: t.map(() => KIB4) };
        const asked: string[] = [];
        let calculated = 0;
        const r = exportRequest({
            kind: 'csv', pens: [lab, flow, calc, unused], visible: [flow, calc], needed: new Set(['p1', 'p2', 'p3']),
            tags: [{ id: 'p2', path: flow.path! }],
            bound: [{ id: 'lab', name: 'Lab', rows } as BoundPenDef, { id: 'other', name: 'Other', rows: { mode: 'raw', t: [1], v: ['x'] } } as BoundPenDef],
            column: (p) => ({ name: p.id, unit: '', source: p.kind }),
            calculate: () => { calculated++; return {}; },
            info, maxPoints: null,
            request: async (op) => { asked.push(op); throw new Error('not asked'); }, progress: () => undefined
        });
        expect(r.bound).toEqual([rows]);
        await expect(runExport(r, () => undefined)).rejects.toThrow(new ExportTooLarge(textTooLarge()));
        expect(asked).toEqual([]);
        expect(calculated).toBe(0);
    });

    test('an xlsx file with a text value longer than an Excel cell holds is refused before download, naming the pen and time; CSV keeps it', async () => {
        const long = 'x'.repeat(40_000);
        const at = T0 + 1000;
        const flow: PenState = { id: 'p1', kind: 'tag', path: '[default]Events', color: '#000', visible: true, axis: 'auto', line: 'linear' };
        const run = async (kind: 'csv' | 'xlsx') => {
            const saved: Blob[] = [];
            const r = exportRequest({
                kind, pens: [flow], visible: [flow], needed: new Set(['p1']), tags: [{ id: 'p1', path: flow.path! }], bound: [],
                column: () => ({ name: 'Events', unit: '', source: flow.path! }), calculate: () => ({}),
                info: { title: 'T', start: T0, end: T0 + 2000, timeZone: 'UTC', exportedAt: T0, exportedBy: '' }, maxPoints: null,
                request: async <T>(op: string): Promise<T> => (op === 'export.start' ? { token: 'x' }
                    : { t: [T0, at], v: ['Running', long], done: true }) as unknown as T,
                progress: () => undefined
            });
            await runExport(r, (file) => saved.push(file));
            return saved;
        };
        await expect(run('xlsx')).rejects.toThrow(new ExportTooLarge('Events has a value of 40,000 characters at 2026-11-25T09:00:01.000+00:00, '
            + 'more than the 32,767 an Excel cell holds: export CSV to keep the whole value.'));
        const csv = await (await run('csv'))[0].text();
        expect(csv).toContain(`"${long}"`);
        // (Exactly as many characters as a cell holds is written; a value outside the range is no matter.)
        const pen = (v: string, t = at) => ({ name: 'Lab', unit: '', source: '', data: { mode: 'raw' as const, t: [t], v: [v] } });
        expect(xlsxRefusal([pen('y'.repeat(MAX_XLSX_CELL_TEXT))], T0, T0 + 2000, 'UTC')).toBeNull();
        expect(xlsxRefusal([pen(long, T0 + 5000)], T0, T0 + 2000, 'UTC')).toBeNull();
        expect(xlsxRefusal([pen(long)], T0, T0 + 2000, 'Europe/Brussels')).toMatch(/^Lab has a value of 40,000 characters at 2026-11-25T10:00:01.000\+01:00/);
    });

    test('the gateway\'s refusal of a page\'s size says so as one too', async () => {
        const request = async <T>(op: string): Promise<T> => {
            if (op === 'export.start') return { token: 'x' } as unknown as T;
            throw new Error('More than 16,000,000 bytes in one page for [default]a: choose a shorter range.');
        };
        await expect(readTags({ bound: [], tags: [{ id: 'a', path: '[default]a' }], pens: [], info, maxPoints: null, request, progress: () => undefined }))
            .rejects.toBeInstanceOf(ExportTooLarge);
    });
});

describe('an export from start to file', () => {
    const START = T0 - 3_600_000;
    const pen = (id: string, over: Partial<PenState>): PenState => ({ id, kind: 'tag', color: '#000', visible: true, axis: 'auto', line: 'linear', ...over });
    const flow = pen('p1', { path: '[default]Line1/Flow' });
    const lab = pen('p2', { kind: 'bound', ref: 'lab' });
    const words = pen('p3', { kind: 'calc', expr: '{A} * 2', inputs: [{ pen: 'p1', name: 'A' }] });
    const page = (t: number[], v: Array<number | string>) => ({ t, v, done: true });

    function setup(o: { pens: PenState[]; behindFor?: number; range?: { start: number; end: number; dataStart: number }; calc?: (inputs: Record<string, unknown>) => Record<string, { data?: any }>; tagPage?: object;
        names?: Record<string, string>; answer?: (op: string) => Promise<unknown> | undefined; slept?: (waited: number) => void }) {
        const said: string[] = [];
        const saved: Array<{ name: string; file: Blob }> = [];
        let waited = 0;
        const behindFor = o.behindFor ?? 0;
        const range = o.range ?? { start: START, end: T0, dataStart: START };
        const stops = new Set<() => void>();
        const host: ExportHost = {
            output: { hold: (r) => said.push(`hold ${r.start - START} ${r.end - T0} ${r.dataStart - START}`), release: () => said.push('release') },
            bound: () => parseBoundPens([{ id: 'lab', name: 'Lab', data: [{ t: T0 - 1000, v: 4 }],
                ...(waited >= behindFor ? { start: range.dataStart, end: range.end } : { start: START - 7_200_000, end: START }) }]),
            mounted: () => true,
            onSwitch: (stop) => {
                stops.add(stop);
                return () => stops.delete(stop);
            },
            waiting: () => said.push('waiting'),
            sleep: async (ms) => {
                waited += ms;
                o.slept?.(waited);
            },
            progress: () => undefined,
            save: (file, name) => saved.push({ file, name })
        };
        const run = () => exportChart({
            kind: 'csv', pens: o.pens, visible: o.pens, needed: new Set(o.pens.map((p) => p.id)),
            tags: o.pens.filter((p) => p.kind === 'tag').map((p) => ({ id: p.id, path: p.path! })),
            column: (p) => ({ name: o.names?.[p.id] ?? p.id, unit: '', source: p.kind }),
            calculate: (_pens, inputs) => (o.calc ? o.calc(inputs) : {}) as any,
            range,
            info: { title: 'T', timeZone: 'UTC', exportedAt: T0, exportedBy: '' }, maxPoints: null,
            request: async <T>(op: string): Promise<T> => {
                said.push(op);
                const custom = o.answer?.(op);
                if (custom) return custom as Promise<T>;
                return (op === 'export.start' ? { token: 'x' } : o.tagPage ?? page([T0 - 500], [3])) as unknown as T;
            }
        }, host);
        /** The chart switches to another configuration. */
        const switchConfiguration = () => [...stops].forEach((stop) => stop());
        return { said, saved, run, switchConfiguration, stops };
    }

    test('with a bound pen: output written and held at once, released once the binding covers the range, then read and saved', async () => {
        const x = setup({ pens: [flow, lab], behindFor: 2 * BOUND_POLL_MS });
        const msg = await x.run();
        expect(msg).toBe(`${x.saved[0].name}: 2 row(s)`);
        expect(x.said).toEqual(['hold 0 0 0', 'waiting', 'release', 'export.start', 'export.page']);
        const csv = await x.saved[0].file.text();
        expect(csv.split('\n').filter((l) => l.trim()).length).toBe(3);
    });

    test('a binding still behind: released, refused with its name, nothing read or saved', async () => {
        const x = setup({ pens: [flow, lab], behindFor: Infinity });
        // (Named by its column, p2 here.)
        await expect(x.run()).rejects.toThrow(/^p2: the binding has not delivered rows for this range yet/);
        expect(x.said.filter((s) => s !== 'waiting')).toEqual(['hold 0 0 0', 'release']);
        expect(x.saved).toEqual([]);
    });

    test('the output held and the bound pens checked are the one captured range, comparisons\' reach included', async () => {
        const range = { start: START, end: T0, dataStart: START - 86_400_000 };
        const x = setup({ pens: [flow, lab], range });
        await x.run();
        expect(x.said[0]).toBe('hold 0 0 -86400000');
        expect(x.said).toContain('release');
    });

    test('a range that starts after now asks nothing and says nothing is stored yet', async () => {
        const x = setup({ pens: [flow, lab], range: { start: T0 + 60_000, end: T0, dataStart: T0 + 60_000 } });
        await expect(x.run()).rejects.toBeInstanceOf(NothingStored);
        await expect(x.run()).rejects.toThrow(/nothing is stored for it yet/);
        expect(x.said).toEqual([]);
        expect(x.saved).toEqual([]);
    });

    test('another chart opened while the export waits for a bound pen names no column: the file is the chart as it started', async () => {
        // Chart A has Flow (p1) and Lab (p2); chart B, opened during the wait, reuses p1 for Pressure.
        const names: Record<string, string> = { p1: 'Flow', p2: 'Lab A' };
        const x = setup({ pens: [flow, lab], behindFor: 2 * BOUND_POLL_MS, names,
            slept: () => Object.assign(names, { p1: 'Pressure', p2: 'Lab B' }) });
        await x.run();
        const csv = await x.saved[0].file.text();
        expect(csv.split('\n')[0]).toContain('Flow');
        expect(csv.split('\n')[0]).toContain('Lab A');
        expect(csv).not.toMatch(/Pressure|Lab B/);
    });

    test('a bound pen still behind is named as the export started', async () => {
        const names: Record<string, string> = { p2: 'Lab A' };
        const x = setup({ pens: [flow, lab], behindFor: Infinity, names, slept: () => { names.p2 = 'Lab B'; } });
        await expect(x.run()).rejects.toThrow(/^Lab A: the binding has not delivered rows/);
    });

    test('a switch of configuration while it waits for a bound pen stops it: nothing asked, the output released', async () => {
        let x: ReturnType<typeof setup>;
        x = setup({ pens: [flow, lab], behindFor: Infinity, slept: (w) => { if (w === BOUND_POLL_MS) x.switchConfiguration(); } });
        const e = await x.run().catch((e) => e);
        expect(e).toBeInstanceOf(ExportCancelled);
        expect(e.message).toBe('Export stopped: the chart switched to another configuration.');
        expect(x.said).toEqual(['hold 0 0 0', 'waiting', 'release']);
        expect(x.saved).toEqual([]);
        expect(x.stops.size).toBe(0);
    });

    test('a switch of configuration during a gateway request stops it at once: no answer waited for, nothing more asked or saved', async () => {
        let x: ReturnType<typeof setup>;
        x = setup({ pens: [flow], answer: (op) => {
            if (op !== 'export.start') return undefined;
            x.switchConfiguration();
            return new Promise(() => undefined); // never answers
        } });
        await expect(x.run()).rejects.toBeInstanceOf(ExportCancelled);
        expect(x.said).toEqual(['export.start']);
        expect(x.saved).toEqual([]);
        // An answer that comes after the switch is not used either.
        x = setup({ pens: [flow], answer: (op) => {
            if (op !== 'export.start') return undefined;
            return Promise.resolve().then(() => { x.switchConfiguration(); return { token: 'x' }; });
        } });
        await expect(x.run()).rejects.toBeInstanceOf(ExportCancelled);
        expect(x.said).toEqual(['export.start']);
        expect(x.stops.size).toBe(0);
    });

    test('without bound pens nothing is held', async () => {
        const x = setup({ pens: [flow] });
        await x.run();
        expect(x.said).toEqual(['export.start', 'export.page']);
        expect(x.saved).toHaveLength(1);
    });

    test('calculated results count against the text budget before the file is built', async () => {
        const n = Math.ceil(MAX_EXPORT_TEXT / 4096) + 1;
        const big = { mode: 'raw', t: Array.from({ length: n }, (_, i) => START + i), v: Array.from({ length: n }, () => 'x'.repeat(4096)) };
        const x = setup({ pens: [flow, words], calc: () => ({ p3: { data: big } }) });
        await expect(x.run()).rejects.toThrow(new ExportTooLarge(textTooLarge()));
        expect(x.saved).toEqual([]);
    });

    test('a page whose text passes the budget fails the export as too large, the hold released', async () => {
        const n = Math.ceil(MAX_EXPORT_TEXT / 4096) + 1;
        const x = setup({ pens: [flow, lab], tagPage: page(Array.from({ length: n }, (_, i) => START + i), Array.from({ length: n }, () => 'y'.repeat(4096))) });
        await expect(x.run()).rejects.toBeInstanceOf(ExportTooLarge);
        expect(x.said).toEqual(['hold 0 0 0', 'release', 'export.start', 'export.page']);
        expect(x.saved).toEqual([]);
    });
});

describe('a large xlsx file', () => {
    // 150,000 rows of three numeric pens: about 25 MB of sheet XML.
    const ROWS = 150_000;
    const t = Array.from({ length: ROWS }, (_, i) => T0 + i * 1000);
    const big = ['A', 'B', 'C'].map((name, k) => ({ name, unit: 'bar', source: `[default]${name}`,
        data: { mode: 'raw' as const, t, v: t.map((_, i) => i * (k + 1) + 0.125) } }));
    const info = { title: 'Big', start: T0, end: t[ROWS - 1], timeZone: 'UTC', exportedAt: T0, exportedBy: '' };

    test('each sheet is made in chunks as it is written, none of it held whole by the writer', async () => {
        const sizes: number[] = [];
        let total = 0;
        // (A deflater that keeps nothing: what the writer itself holds is the chunk on its way.)
        const measuring = (): Deflater => ({
            write: async (c) => { sizes.push(c.length); total += c.length; },
            end: async () => ({ body: [], deflated: true })
        });
        await zip(xlsxEntries(buildTable(big, info.start, info.end), big, info), measuring);
        expect(total).toBeGreaterThan(20 * SHEET_CHUNK);
        expect(sizes.length).toBeGreaterThan(20);
        // (A chunk is cut at the first row past SHEET_CHUNK characters: at most a row longer.)
        expect(Math.max(...sizes)).toBeLessThan(SHEET_CHUNK + 1000);
    });

    test('written through CompressionStream, the file reads back whole with every row', async () => {
        const flow: PenState[] = big.map((p, k) => ({ id: `p${k + 1}`, kind: 'tag', path: p.source, color: '#000', visible: true, axis: 'auto', line: 'linear' }));
        const saved: Blob[] = [];
        const r = exportRequest({
            kind: 'xlsx', pens: flow, visible: flow, needed: new Set(flow.map((p) => p.id)), tags: flow.map((p) => ({ id: p.id, path: p.path! })), bound: [],
            column: (p) => ({ name: big[Number(p.id.slice(1)) - 1].name, unit: 'bar', source: p.path! }), calculate: () => ({}),
            info: { title: 'Big', start: info.start, end: info.end, timeZone: 'UTC', exportedAt: T0, exportedBy: '' }, maxPoints: null,
            request: async <T>(op: string, payload: Record<string, unknown>): Promise<T> => {
                if (op === 'export.start') return { token: 'x' } as unknown as T;
                const k = Number(payload.pen ?? 0);
                return { t, v: big[k]?.data.v ?? big[0].data.v, done: true } as unknown as T;
            },
            progress: () => undefined
        });
        await runExport(r, (file) => saved.push(file));
        const bytes = new Uint8Array(await saved[0].arrayBuffer());
        const files = unzipAll(bytes);
        const sheet = new TextDecoder().decode(files.get('xl/worksheets/sheet2.xml'));
        // Deflated: far smaller than its XML.
        expect(bytes.length * 5).toBeLessThan(sheet.length);
        expect(sheet.match(/<row /g)).toHaveLength(ROWS + 1);
        expect(sheet).toContain(`<row r="${ROWS + 1}">`);
        expect(sheet.endsWith('</sheetData></worksheet>')).toBe(true);
    });

    test('an entry that fails aborts its CompressionStream: nothing more is written through it', async () => {
        const failing = new Error('the sheet could not be made');
        const chunks = function* () {
            yield new TextEncoder().encode('<row r="1"/>');
            throw failing;
        };
        let made: Deflater | null = null;
        const make = xlsxDeflater();
        await expect(zip([{ name: 'a.xml', chunks }], () => (made = make()))).rejects.toBe(failing);
        await expect(made!.write(new Uint8Array([1]))).rejects.toBeDefined();
    });
});
