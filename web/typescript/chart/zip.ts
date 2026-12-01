/**
 * A minimal zip writer (for .xlsx): stored or deflated entries, CRC-32, no zip64, so each
 * file stays under 4 GB. Each entry's content is made as it is written, chunk by chunk, and each
 * chunk is counted and handed on (to the deflater) before the next is made, so no entry is held
 * uncompressed. Deflating is done by the caller (CompressionStream). Pure.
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

/** CRC-32 over chunks as they come. */
export class Crc32 {
    private c = 0xffffffff;

    update(chunk: Uint8Array): void {
        let c = this.c;
        for (let i = 0; i < chunk.length; i++) {
            c = CRC_TABLE[(c ^ chunk[i]) & 0xff] ^ (c >>> 8);
        }
        this.c = c;
    }

    value(): number {
        return (this.c ^ 0xffffffff) >>> 0;
    }
}

export function crc32(chunks: Uint8Array[]): number {
    const c = new Crc32();
    for (const chunk of chunks) c.update(chunk);
    return c.value();
}

export interface ZipEntry {
    name: string;
    /** Its uncompressed content, made as it is read: each chunk is written before the next is made. */
    chunks: () => Iterable<Uint8Array>;
}

/** What an entry's content is written through: deflated (raw deflate) or stored as it comes. */
export interface Deflater {
    write(chunk: Uint8Array): Promise<void>;
    /** The entry's body once all of it was written, and whether it is deflated. */
    end(): Promise<{ body: Uint8Array[]; deflated: boolean }>;
    /** Making the entry failed: what it holds goes, and nothing more is written through it. */
    abort?(reason: unknown): Promise<void>;
}

/** Stores an entry's content as it is (every chunk kept). */
export function stored(): Deflater {
    const body: Uint8Array[] = [];
    return {
        write: async (chunk) => { body.push(chunk); },
        end: async () => ({ body, deflated: false })
    };
}

function size(chunks: Uint8Array[]): number {
    return chunks.reduce((s, c) => s + c.length, 0);
}

function header(sig: number, fields: Array<[number, 2 | 4]>): Uint8Array {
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
    return b;
}

/** DOS date and time for 1 Jan 2026 00:00, a fixed stamp so output is reproducible. */
const DOS_TIME = 0;
const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;

/**
 * The zip file as chunks (pass them to a Blob): each entry's content written through its own
 * deflater (`deflater()` per entry, `stored` by default), counted as it goes.
 */
export async function zip(entries: ZipEntry[], deflater: () => Deflater = stored): Promise<Uint8Array[]> {
    const out: Uint8Array[] = [];
    const central: Uint8Array[] = [];
    let offset = 0;
    const enc = new TextEncoder();
    for (const e of entries) {
        const name = enc.encode(e.name);
        const crc = new Crc32();
        let raw = 0;
        const d = deflater();
        let made: { body: Uint8Array[]; deflated: boolean };
        try {
            for (const chunk of e.chunks()) {
                crc.update(chunk);
                raw += chunk.length;
                await d.write(chunk);
            }
            made = await d.end();
        } catch (err) {
            // (The deflater lets go of what it holds; the failure is the entry's, as it is.)
            await d.abort?.(err).catch(() => undefined);
            throw err;
        }
        const { body, deflated } = made;
        const method = deflated ? 8 : 0;
        const comp = size(body);
        const local = header(0x04034b50, [[20, 2], [0x0800, 2], [method, 2], [DOS_TIME, 2], [DOS_DATE, 2], [crc.value(), 4],
            [comp, 4], [raw, 4], [name.length, 2], [0, 2]]);
        out.push(local, name, ...body);
        central.push(header(0x02014b50, [[20, 2], [20, 2], [0x0800, 2], [method, 2], [DOS_TIME, 2], [DOS_DATE, 2],
            [crc.value(), 4], [comp, 4], [raw, 4], [name.length, 2], [0, 2], [0, 2], [0, 2], [0, 2], [0, 4], [offset, 4]]),
        name);
        offset += local.length + name.length + comp;
    }
    const cdSize = size(central);
    out.push(...central);
    out.push(header(0x06054b50, [[0, 2], [0, 2], [entries.length, 2], [entries.length, 2], [cdSize, 4], [offset, 4],
        [0, 2]]));
    return out;
}
