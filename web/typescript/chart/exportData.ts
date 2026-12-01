/**
 * CSV and xlsx exports with pen names and real timestamps: every stored point in the
 * range, one row per timestamp, one column per pen (empty where a pen has no point at
 * that time). xlsx adds a "Chart" sheet saying what was exported. Pure.
 */
import { formatIso, offsetAt } from './format';
import { BAD, GAP, PenData, UNCERTAIN } from './series';
import { ZipEntry } from './zip';

export interface ExportPen {
    name: string;
    unit: string;
    source: string;
    data: PenData;
}

export interface ExportInfo {
    title: string;
    start: number;
    end: number;
    timeZone: string;
    exportedAt: number;
    exportedBy: string;
}

export interface Table {
    header: string[];
    /** Per pen: whether a quality column follows its value column. */
    quality: boolean[];
    times: number[];
    /** values[pen][row]: undefined where the pen has no point at that time. */
    values: Array<Array<number | string | Exact | null | undefined>>;
    qualities: Array<Array<number | undefined>>;
}

/** A number's exact digits (a large integer the gateway sent as text too): a number in the file, not text. */
export interface Exact {
    digits: string;
}

export function columnName(p: ExportPen): string {
    return p.unit ? `${p.name} (${p.unit})` : p.name;
}

/**
 * Most cells (rows times value columns) an export table is built with: the table is dense, so pens
 * whose points fall at different times multiply (100 pens of 100,000 points each would be ten
 * million rows of 100 columns), and a browser runs out of memory long before such a file is written.
 */
export const MAX_EXPORT_CELLS = 20_000_000;

export interface ExportSize {
    /** Points of all pens in the range: what the export point limit counts. */
    points: number;
    /** Rows of the table (see buildTable). */
    rows: number;
    /** Rows times value columns (a quality column counts too). */
    cells: number;
}

/** What buildTable would make of these pens, counted without building it. */
export function exportSize(pens: ExportPen[], start: number, end: number): ExportSize {
    const idx = pens.map((p) => {
        let i = 0;
        while (i < p.data.t.length && p.data.t[i] < start) i++;
        return i;
    });
    let points = 0;
    let rows = 0;
    for (;;) {
        let next = Infinity;
        pens.forEach((p, k) => {
            if (idx[k] < p.data.t.length && p.data.t[idx[k]] < next) next = p.data.t[idx[k]];
        });
        if (next === Infinity || next > end) break;
        let most = 0;
        pens.forEach((p, k) => {
            let n = 0;
            while (idx[k] < p.data.t.length && p.data.t[idx[k]] === next) {
                idx[k]++;
                n++;
            }
            points += n;
            most = Math.max(most, n);
        });
        rows += most;
    }
    const columns = pens.reduce((n, p) => n + 1 + (p.data.q && p.data.q.some((q) => q !== 0) ? 1 : 0), 0);
    return { points, rows, cells: rows * columns };
}

/** Why a file is refused under the configuration's export limit (it counts every pen in the file). */
export function fileTooLarge(maxPoints: number): string {
    return `The file would hold more than the ${maxPoints.toLocaleString('en')} points an export may hold here: `
        + 'choose a shorter range or fewer pens.';
}

/** Why an export stops once it holds more than MAX_EXPORT_CELLS points (of every tag it reads and every bound pen it needs, shown or not). */
export function readTooLarge(): string {
    return `More than ${MAX_EXPORT_CELLS.toLocaleString('en')} points read for this export: choose a shorter range or fewer pens.`;
}

/**
 * Why an export stops before a calculated pen is worked out: its result could take the calculated
 * values past MAX_EXPORT_CELLS (penData's CalcTooLarge), more than a browser can hold.
 */
export function calcTooLarge(name: string): string {
    return `Calculating ${name} could take the calculated values of this export past the ${MAX_EXPORT_CELLS.toLocaleString('en')} `
        + 'a browser can hold: choose a shorter range or fewer calculated pens.';
}

/**
 * Most text an export holds, in characters of its text values (a text value, or the exact digits a
 * number came with), over everything it reads and writes: the tags read, bound pens' rows and
 * calculated results. Numbers are bounded by MAX_EXPORT_CELLS (a number's text is short); text is
 * not: 20,000 points of 4 KiB strings are 80 MB, a million of them nearly 4 GB.
 */
export const MAX_EXPORT_TEXT = 100_000_000;

/** The characters of a pen's text values (see MAX_EXPORT_TEXT). */
export function textSize(d: PenData): number {
    let n = 0;
    for (const v of d.v) {
        if (typeof v === 'string') n += v.length;
    }
    if (d.exact) {
        for (const k in d.exact) n += d.exact[k].length;
    }
    return n;
}

/** Why an export stops once its text values pass MAX_EXPORT_TEXT. */
export function textTooLarge(): string {
    return `More than ${(MAX_EXPORT_TEXT / 1_000_000).toLocaleString('en')} MB of text values for this export: `
        + 'choose a shorter range or fewer pens.';
}

/**
 * Why an export of this size is refused, or null: more points than the configuration allows
 * (null: no limit), bound and calculated pens counted as the tag pens are, or a table larger than a
 * browser can write.
 */
export function exportRefusal(size: ExportSize, maxPoints: number | null): string | null {
    if (maxPoints !== null && size.points > maxPoints) return fileTooLarge(maxPoints);
    if (size.cells > MAX_EXPORT_CELLS) {
        return `The table would have ${size.rows.toLocaleString('en')} rows, more than a browser can write with these pens: `
            + 'choose a shorter range or fewer pens.';
    }
    return null;
}

/**
 * Most bytes of an xlsx file's content a browser without CompressionStream writes, stored as it
 * comes (with it, each sheet is deflated as it is made and never held whole).
 */
export const MAX_XLSX_STORED = 256 * 1024 * 1024;

/** Why an xlsx file is refused where it cannot be compressed as it is written (see MAX_XLSX_STORED). */
export function xlsxTooLarge(): string {
    return 'This xlsx file would be larger than this browser can write: choose a shorter range or export CSV.';
}

/** Most characters an Excel cell holds: a longer text value makes a file Excel repairs or refuses. */
export const MAX_XLSX_CELL_TEXT = 32_767;

/**
 * Why an xlsx file of these pens is refused, or null: a text value in the range longer than an
 * Excel cell holds (the first one met, by pen then time), named by its pen and time in the zone.
 * A CSV file keeps it whole.
 */
export function xlsxRefusal(pens: ExportPen[], start: number, end: number, tz: string): string | null {
    for (const p of pens) {
        const { t, v } = p.data;
        for (let i = 0; i < t.length; i++) {
            const x = v[i];
            if (t[i] >= start && t[i] <= end && typeof x === 'string' && x.length > MAX_XLSX_CELL_TEXT) {
                return `${p.name} has a value of ${x.length.toLocaleString('en')} characters at ${formatIso(t[i], tz)}, `
                    + `more than the ${MAX_XLSX_CELL_TEXT.toLocaleString('en')} an Excel cell holds: export CSV to keep the whole value.`;
            }
        }
    }
    return null;
}

/**
 * Points of every pen on the union of their timestamps, within [start, end]. When a pen
 * has several points at one timestamp, that timestamp gets as many rows, so no stored
 * value is lost.
 */
export function buildTable(pens: ExportPen[], start: number, end: number): Table {
    const idx = pens.map(() => 0);
    const times: number[] = [];
    const values: Table['values'] = pens.map(() => []);
    const qualities: Table['qualities'] = pens.map(() => []);
    const quality = pens.map((p) => !!p.data.q && p.data.q.some((q) => q !== 0));
    pens.forEach((p, k) => {
        while (idx[k] < p.data.t.length && p.data.t[idx[k]] < start) idx[k]++;
    });
    for (;;) {
        let next = Infinity;
        pens.forEach((p, k) => {
            if (idx[k] < p.data.t.length && p.data.t[idx[k]] < next) next = p.data.t[idx[k]];
        });
        if (next === Infinity || next > end) {
            break;
        }
        // Points of each pen at this timestamp.
        const at = pens.map((p, k) => {
            let n = 0;
            while (idx[k] + n < p.data.t.length && p.data.t[idx[k] + n] === next) n++;
            return n;
        });
        const rows = Math.max(...at);
        for (let r = 0; r < rows; r++) {
            times.push(next);
            pens.forEach((p, k) => {
                if (r < at[k]) {
                    // A large integer goes as its exact digits (text), never rounded.
                    const digits = p.data.exact?.[idx[k] + r];
                    values[k].push(digits !== undefined ? { digits } : p.data.v[idx[k] + r]);
                    qualities[k].push(p.data.q ? p.data.q[idx[k] + r] : 0);
                } else {
                    values[k].push(undefined);
                    qualities[k].push(undefined);
                }
            });
        }
        pens.forEach((_, k) => { idx[k] += at[k]; });
    }
    const header = ['Timestamp'];
    pens.forEach((p, k) => {
        header.push(columnName(p));
        if (quality[k]) header.push(`${p.name} quality`);
    });
    return { header, quality, times, values, qualities };
}

export function qualityText(q: number | undefined): string {
    if (q === undefined) return '';
    return q === BAD || q === GAP ? 'Bad' : q === UNCERTAIN ? 'Uncertain' : 'Good';
}

/**
 * Text that a spreadsheet would run as a formula (starting with = + - @ or a control
 * character) gets a leading apostrophe; numbers are written as numbers and never touched.
 */
export function safeText(x: string): string {
    return /^[=+\-@\t\r]/.test(x) ? `'${x}` : x;
}

function csvCell(x: string): string {
    return /[",\r\n;]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x;
}

/**
 * A value's CSV cell: a number as a number, a number's exact digits too; a text value always quoted
 * as text (so a spreadsheet that takes quoted fields as text keeps "001" apart from 1), neutralised
 * as a formula would be.
 */
function valueCell(v: number | string | Exact | null | undefined): string {
    if (v === undefined || v === null) return '';
    if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
    if (typeof v === 'object') return /^-?\d+(\.\d+)?$/.test(v.digits) ? v.digits : valueCell(v.digits);
    return `"${safeText(v).replace(/"/g, '""')}"`;
}

/** Rows in one part of a CSV file (csvParts). */
export const CSV_PART_ROWS = 50_000;

/**
 * CSV with a UTF-8 BOM (so Excel reads accents), ISO timestamps with the zone's offset, in parts
 * of `rows` rows each (the header in the first): a Blob is made of the parts, since one string of
 * a file within the export's budgets can be longer than a browser allows a string to be.
 */
export function csvParts(table: Table, tz: string, rows = CSV_PART_ROWS): string[] {
    const parts: string[] = [];
    const header = table.header.slice();
    header[0] = `Timestamp (${tz})`;
    let lines: string[] = [header.map((h) => csvCell(safeText(h))).join(',')];
    for (let r = 0; r < table.times.length; r++) {
        const row = [formatIso(table.times[r], tz)];
        table.values.forEach((col, k) => {
            row.push(valueCell(col[r]));
            if (table.quality[k]) row.push(qualityText(table.qualities[k][r]));
        });
        lines.push(row.join(','));
        if (lines.length >= rows) {
            parts.push((parts.length ? '' : '\ufeff') + lines.join('\r\n') + '\r\n');
            lines = [];
        }
    }
    if (lines.length || !parts.length) parts.push((parts.length ? '' : '\ufeff') + lines.join('\r\n') + '\r\n');
    return parts;
}

// ----- xlsx -----

/** Excel's serial date for t as wall-clock time in the zone. */
export function excelDate(t: number, tz: string): number {
    return (t + offsetAt(t, tz)) / 86_400_000 + 25569;
}

function xml(s: string): string {
    return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!))
        // Characters XML 1.0 does not allow: control characters, U+FFFE and U+FFFF, and a half of a
        // surrogate pair without its other half (a pair, a character past U+FFFF, stays).
        // eslint-disable-next-line no-control-regex
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
        .replace(/[\ud800-\udbff][\udc00-\udfff]|[\ud800-\udfff\ufffe\uffff]/g, (c) => (c.length === 2 ? c : ''));
}

function colName(i: number): string {
    let s = '';
    let n = i + 1;
    while (n > 0) {
        const m = (n - 1) % 26;
        s = String.fromCharCode(65 + m) + s;
        n = Math.floor((n - 1) / 26);
    }
    return s;
}

function cell(ref: string, x: number | string | Exact | null | undefined, style?: number): string {
    // (A number's exact digits as text: a spreadsheet's number would round them.)
    const v = x !== null && typeof x === 'object' ? x.digits : x;
    if (v === undefined || v === null || v === '') return '';
    const s = style ? ` s="${style}"` : '';
    if (typeof v === 'number') {
        return Number.isFinite(v) ? `<c r="${ref}"${s}><v>${v}</v></c>` : '';
    }
    return `<c r="${ref}" t="inlineStr"${s}><is><t xml:space="preserve">${xml(v)}</t></is></c>`;
}

export const MAX_XLSX_ROWS = 1_048_575;

const enc = new TextEncoder();

/** Most characters of a sheet's XML made before they are encoded and handed on (see sheetXml). */
export const SHEET_CHUNK = 1 << 20;

/**
 * A sheet's XML, made row by row as it is read and handed on in chunks of about SHEET_CHUNK
 * characters: no sheet is held whole.
 */
function* sheetXml(rows: Iterable<string>, widths: number[]): Generator<Uint8Array> {
    let buf = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        + '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" '
        + 'state="frozen"/></sheetView></sheetViews><cols>'
        + widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')
        + '</cols><sheetData>';
    for (const r of rows) {
        buf += r;
        if (buf.length > SHEET_CHUNK) {
            yield enc.encode(buf);
            buf = '';
        }
    }
    buf += '</sheetData></worksheet>';
    yield enc.encode(buf);
}

function* dataRows(table: Table, tz: string, from: number, to: number): Generator<string> {
    // Local wall-clock time as an Excel date, and the instant in UTC as text: in the hour
    // that repeats when clocks go back, only the second column tells the two apart.
    const header = [`Timestamp (${tz})`, 'Timestamp (UTC)', ...table.header.slice(1)];
    yield `<row r="1">${header.map((h, i) => cell(`${colName(i)}1`, h, 2)).join('')}</row>`;
    for (let r = from; r < to; r++) {
        const rowNo = r - from + 2;
        let s = `<row r="${rowNo}">` + cell(`A${rowNo}`, excelDate(table.times[r], tz), 1)
            + cell(`B${rowNo}`, new Date(table.times[r]).toISOString());
        let c = 2;
        table.values.forEach((col, k) => {
            s += cell(`${colName(c++)}${rowNo}`, col[r]);
            if (table.quality[k]) s += cell(`${colName(c++)}${rowNo}`, qualityText(table.qualities[k][r]));
        });
        yield s + '</row>';
    }
}

function* infoRows(info: ExportInfo, pens: ExportPen[]): Generator<string> {
    const rows: Array<Array<string | number>> = [
        ['Chart', info.title || 'Unsaved chart'],
        ['From', formatIso(info.start, info.timeZone)],
        ['To', formatIso(info.end, info.timeZone)],
        ['Time zone', info.timeZone],
        ['Exported', formatIso(info.exportedAt, info.timeZone)],
        ['Exported by', info.exportedBy || 'Anonymous'],
        ['Data', 'Every stored point in the range (raw, not aggregated)'],
        [],
        ['Pen', 'Unit', 'Source', 'Points']
    ];
    pens.forEach((p) => {
        let n = 0;
        for (const t of p.data.t) if (t >= info.start && t <= info.end) n++;
        rows.push([p.name, p.unit, p.source, n]);
    });
    let r = 0;
    for (const row of rows) {
        r++;
        yield `<row r="${r}">${row.map((v, i) => cell(`${colName(i)}${r}`, v, r === 9 || i === 0 ? 2 : undefined))
            .join('')}</row>`;
    }
}

const CONTENT_TYPES = (sheets: number) => '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    + '<Default Extension="xml" ContentType="application/xml"/>'
    + '<Override PartName="/xl/workbook.xml" '
    + 'ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
    + '<Override PartName="/xl/styles.xml" '
    + 'ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
    + Array.from({ length: sheets }, (_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" `
        + 'ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>').join('')
    + '</Types>';

const ROOT_RELS = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" '
    + 'Target="xl/workbook.xml"/></Relationships>';

const STYLES = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
    + '<numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy-mm-dd hh:mm:ss.000"/></numFmts>'
    + '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font>'
    + '<font><b/><sz val="11"/><name val="Calibri"/></font></fonts>'
    + '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>'
    + '</fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
    + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
    + '<cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
    + '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>'
    + '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>'
    + '</styleSheet>';

/**
 * The xlsx parts: sheet "Chart" first, then "Data" (more sheets past Excel's row limit). Each
 * sheet's XML is made only as the zip writer reads it (zip.ts), so none is held whole.
 */
export function xlsxEntries(table: Table, pens: ExportPen[], info: ExportInfo): ZipEntry[] {
    const tz = info.timeZone;
    const widths = [24, 26, ...table.header.slice(1).map((h) => Math.min(60, Math.max(12, h.length + 2)))];
    const sheets: Array<{ name: string; chunks: () => Iterable<Uint8Array> }> = [
        { name: 'Chart', chunks: () => sheetXml(infoRows(info, pens), [18, 40, 40, 12]) }
    ];
    const total = table.times.length;
    for (let from = 0, n = 1; from < total || n === 1; from += MAX_XLSX_ROWS, n++) {
        const to = Math.min(total, from + MAX_XLSX_ROWS);
        const start = from;
        sheets.push({ name: n === 1 ? 'Data' : `Data ${n}`, chunks: () => sheetXml(dataRows(table, tz, start, to), widths) });
        if (to >= total) break;
    }
    const workbook = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        + '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
        + 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>'
        + sheets.map((s, i) => `<sheet name="${xml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')
        + '</sheets></workbook>';
    const wbRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        + sheets.map((_, i) => `<Relationship Id="rId${i + 1}" `
            + 'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" '
            + `Target="worksheets/sheet${i + 1}.xml"/>`).join('')
        + `<Relationship Id="rId${sheets.length + 1}" `
        + 'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
        + '</Relationships>';
    const text = (name: string, x: string): ZipEntry => ({ name, chunks: () => [enc.encode(x)] });
    return [
        text('[Content_Types].xml', CONTENT_TYPES(sheets.length)),
        text('_rels/.rels', ROOT_RELS),
        text('xl/workbook.xml', workbook),
        text('xl/_rels/workbook.xml.rels', wbRels),
        text('xl/styles.xml', STYLES),
        ...sheets.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, chunks: s.chunks }))
    ];
}

/** "Line 1 flows 2026-11-25 1400.xlsx": the title (or "trend") and the range start. */
export function fileName(title: string, start: number, tz: string, ext: 'csv' | 'xlsx'): string {
    const base = (title || 'trend').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'trend';
    const iso = formatIso(start, tz);
    return `${base} ${iso.slice(0, 10)} ${iso.slice(11, 13)}${iso.slice(14, 16)}.${ext}`;
}
