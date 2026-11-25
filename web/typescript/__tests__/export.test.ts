import { buildTable, columnName, excelDate, fileName, safeText, toCsv, toXlsx } from '../chart/exportData';
import { crc32, unzipStored, zip } from '../chart/zip';

const T0 = Date.UTC(2026, 10, 25, 9);
const pens = [
    { name: 'Flow', unit: 'm³/h', source: '[default]Line1/Flow', data: { mode: 'raw' as const, t: [T0 - 1000, T0, T0 + 1000, T0 + 2000], v: [9, 1, 2, 3] } },
    { name: 'Lab "pH"', unit: '', source: 'bound: lab', data: { mode: 'raw' as const, t: [T0 + 1000, T0 + 1500], v: [7, null], q: [0, 2] } }
];

describe('zip', () => {
    test('crc32 matches the known value', () => {
        expect(crc32([new TextEncoder().encode('123456789')]).toString(16)).toBe('cbf43926');
    });

    test('stored entries read back with their CRC', () => {
        const bytes = concat(zip([{ name: 'a.txt', data: [new TextEncoder().encode('hello')] }, { name: 'b/c.xml', data: [new Uint8Array(0)] }]));
        const files = unzipStored(bytes);
        expect(new TextDecoder().decode(files.get('a.txt'))).toBe('hello');
        expect(files.get('b/c.xml')!.length).toBe(0);
        // End of central directory record.
        expect(new DataView(bytes.buffer).getUint32(bytes.length - 22, true)).toBe(0x06054b50);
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
        expect(csv).toContain("'-2+3");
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

    test('xlsx: a valid package with Chart and Data sheets and real dates', () => {
        const info = { title: 'Line 1', start: T0, end: T0 + 2000, timeZone: 'Europe/Brussels', exportedAt: T0, exportedBy: 'alice' };
        const files = unzipStored(concat(toXlsx(buildTable(pens, T0, T0 + 2000), pens, info)));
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
