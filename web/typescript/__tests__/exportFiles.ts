/**
 * Helpers for the export tests: what a file the chart makes holds, read back. Not shipped (only
 * the tests import it).
 */
import { csvParts, Table } from '../chart/exportData';
import { inflateRawSync } from 'zlib';
import { crc32 } from '../chart/zip';

/** The whole CSV as one string (csvParts joined): for a small table. */
export function toCsv(table: Table, tz: string): string {
    return csvParts(table, tz).join('');
}

/** Reads back the entries of a zip made by zip() (stored entries only). */
export function unzipStored(bytes: Uint8Array): Map<string, Uint8Array> {
    const out = new Map<string, Uint8Array>();
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let o = 0;
    const dec = new TextDecoder();
    while (o + 30 <= bytes.length && dv.getUint32(o, true) === 0x04034b50) {
        const method = dv.getUint16(o + 8, true);
        const crc = dv.getUint32(o + 14, true);
        const comp = dv.getUint32(o + 18, true);
        const nameLen = dv.getUint16(o + 26, true);
        const extraLen = dv.getUint16(o + 28, true);
        const name = dec.decode(bytes.subarray(o + 30, o + 30 + nameLen));
        const start = o + 30 + nameLen + extraLen;
        const data = bytes.subarray(start, start + comp);
        if (method !== 0) {
            throw new Error('only stored entries');
        }
        if (crc32([data]) !== crc) {
            throw new Error(`CRC mismatch for ${name}`);
        }
        out.set(name, data);
        o = start + comp;
    }
    return out;
}

/** Reads back the entries of a zip made by zip(), stored or deflated. */
export function unzipAll(bytes: Uint8Array): Map<string, Uint8Array> {
    const out = new Map<string, Uint8Array>();
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let o = 0;
    const dec = new TextDecoder();
    while (o + 30 <= bytes.length && dv.getUint32(o, true) === 0x04034b50) {
        const method = dv.getUint16(o + 8, true);
        const crc = dv.getUint32(o + 14, true);
        const comp = dv.getUint32(o + 18, true);
        const raw = dv.getUint32(o + 22, true);
        const nameLen = dv.getUint16(o + 26, true);
        const name = dec.decode(bytes.subarray(o + 30, o + 30 + nameLen));
        const start = o + 30 + nameLen + dv.getUint16(o + 28, true);
        const body = bytes.subarray(start, start + comp);
        const data = method === 8 ? new Uint8Array(inflateRawSync(body)) : body;
        if (data.length !== raw || crc32([data]) !== crc) throw new Error(`size or CRC mismatch for ${name}`);
        out.set(name, data);
        o = start + comp;
    }
    return out;
}
