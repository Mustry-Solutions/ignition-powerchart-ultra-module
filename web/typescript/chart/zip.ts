/**
 * A minimal zip writer (for .xlsx): stored or deflated entries, CRC-32, no zip64, so each
 * file stays under 4 GB. Pure; deflating is done by the caller (CompressionStream). Pure.
 */

const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) {
            c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        }
        t[n] = c >>> 0;
    }
    return t;
})();

export function crc32(chunks: Uint8Array[]): number {
    let c = 0xffffffff;
    for (const chunk of chunks) {
        for (let i = 0; i < chunk.length; i++) {
            c = CRC_TABLE[(c ^ chunk[i]) & 0xff] ^ (c >>> 8);
        }
    }
    return (c ^ 0xffffffff) >>> 0;
}

export interface ZipEntry {
    name: string;
    /** Uncompressed content. */
    data: Uint8Array[];
    /** Deflated content (raw deflate), when the caller compressed it. */
    deflated?: Uint8Array[];
}

function size(chunks: Uint8Array[]): number {
    return chunks.reduce((s, c) => s + c.length, 0);
}

function header(sig: number, fields: Array<[number, 2 | 4]>, extra: Uint8Array[]): Uint8Array {
    const len = 4 + fields.reduce((s, [, w]) => s + w, 0);
    const b = new Uint8Array(len);
    const dv = new DataView(b.buffer);
    dv.setUint32(0, sig, true);
    let o = 4;
    for (const [v, w] of fields) {
        if (w === 2) dv.setUint16(o, v, true);
        else dv.setUint32(o, v >>> 0, true);
        o += w;
    }
    void extra;
    return b;
}

/** DOS date and time for 1 Jan 2026 00:00, a fixed stamp so output is reproducible. */
const DOS_TIME = 0;
const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;

/** The zip file as chunks (pass them to a Blob). */
export function zip(entries: ZipEntry[]): Uint8Array[] {
    const out: Uint8Array[] = [];
    const central: Uint8Array[] = [];
    let offset = 0;
    const enc = new TextEncoder();
    for (const e of entries) {
        const name = enc.encode(e.name);
        const crc = crc32(e.data);
        const raw = size(e.data);
        const body = e.deflated ?? e.data;
        const method = e.deflated ? 8 : 0;
        const comp = size(body);
        const local = header(0x04034b50, [[20, 2], [0x0800, 2], [method, 2], [DOS_TIME, 2], [DOS_DATE, 2], [crc, 4],
            [comp, 4], [raw, 4], [name.length, 2], [0, 2]], []);
        out.push(local, name, ...body);
        central.push(header(0x02014b50, [[20, 2], [20, 2], [0x0800, 2], [method, 2], [DOS_TIME, 2], [DOS_DATE, 2],
            [crc, 4], [comp, 4], [raw, 4], [name.length, 2], [0, 2], [0, 2], [0, 2], [0, 2], [0, 4], [offset, 4]], []),
        name);
        offset += local.length + name.length + comp;
    }
    const cdSize = size(central);
    out.push(...central);
    out.push(header(0x06054b50, [[0, 2], [0, 2], [entries.length, 2], [entries.length, 2], [cdSize, 4], [offset, 4],
        [0, 2]], []));
    return out;
}

/** Reads back the entries of a zip made by zip() (stored entries only): for tests. */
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
