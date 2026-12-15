/**
 * The chart state in the URL, after "#pcu=", so an unsaved chart can be shared as a
 * link. Format: "<version>.<base64url of JSON>". A live chart stores its span, not its
 * edges, so the link opens on the present. Pure.
 */
import { ChartState, defaultState, normalizeState, sameChart, STATE_VERSION } from './state';

export const HASH_KEY = 'pcu';

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

export function base64urlEncode(bytes: Uint8Array): string {
    let out = '';
    for (let i = 0; i < bytes.length; i += 3) {
        const a = bytes[i];
        const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
        const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
        const n = (a << 16) | (b << 8) | c;
        out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63];
        if (i + 1 < bytes.length) {
            out += B64[(n >> 6) & 63];
        }
        if (i + 2 < bytes.length) {
            out += B64[n & 63];
        }
    }
    return out;
}

export function base64urlDecode(text: string): Uint8Array {
    const clean = text.replace(/=+$/, '');
    const out: number[] = [];
    let bits = 0;
    let acc = 0;
    for (const ch of clean) {
        const v = B64.indexOf(ch === '+' ? '-' : ch === '/' ? '_' : ch);
        if (v < 0) {
            throw new Error('not base64url');
        }
        acc = (acc << 6) | v;
        bits += 6;
        if (bits >= 8) {
            bits -= 8;
            out.push((acc >> bits) & 255);
        }
    }
    return new Uint8Array(out);
}

function utf8(text: string): Uint8Array {
    return new TextEncoder().encode(text);
}

function fromUtf8(bytes: Uint8Array): string {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

/** The state with defaults left out, so links stay short. */
export function compact(state: ChartState): Record<string, unknown> {
    const d = defaultState(0);
    const out: Record<string, unknown> = {
        pens: state.pens.map((p) => {
            const o: Record<string, unknown> = { id: p.id, kind: p.kind, color: p.color };
            if (p.path !== undefined) o.path = p.path;
            if (p.ref !== undefined) o.ref = p.ref;
            if (p.expr !== undefined) o.expr = p.expr;
            if (p.inputs !== undefined) o.inputs = p.inputs;
            if (p.minMs) o.minMs = p.minMs;
            if (p.bridgeMs) o.bridgeMs = p.bridgeMs;
            if (p.name !== undefined) o.name = p.name;
            if (p.unit !== undefined) o.unit = p.unit;
            if (p.format !== undefined) o.format = p.format;
            if (!p.visible) o.visible = false;
            if (p.axis !== 'auto') o.axis = p.axis;
            if (p.line !== 'linear') o.line = p.line;
            if (p.discrete !== undefined) o.discrete = p.discrete;
            if (p.style !== undefined) o.style = p.style;
            if (p.width !== undefined) o.width = p.width;
            if (p.dash !== undefined) o.dash = p.dash;
            if (p.bars !== undefined) o.bars = p.bars;
            if (p.stateColors !== undefined) o.stateColors = p.stateColors;
            if (p.plot !== undefined) o.plot = p.plot;
            if (p.limits !== undefined) o.limits = p.limits;
            return o;
        })
    };
    if (state.live) {
        out.live = true;
        out.span = state.end - state.start;

    } else {
        out.start = state.start;
        out.end = state.end;
    }
    for (const k of ['spanLock', 'stacked', 'compare', 'markers', 'band', 'alarms'] as const) {
        if (state[k] !== d[k]) {
            out[k] = state[k];
        }
    }
    if (state.compareShifts?.length) out.compareShifts = state.compareShifts;
    if (state.plotMode && state.plotMode !== 'unit') out.plotMode = state.plotMode;
    if (state.onePlot && !state.stacked) out.onePlot = true;
    if (state.expr) out.expr = state.expr;
    if (Object.keys(state.axes).length) out.axes = state.axes;
    if (state.traces.length) out.traces = state.traces;
    if (state.brushes?.length) out.brushes = state.brushes;
    if (state.brushColumns?.length) out.brushColumns = state.brushColumns;
    if (state.notes.length) out.notes = state.notes;
    if (state.view) out.view = state.view;
    if (state.capsuleColors) out.capsuleColors = state.capsuleColors;
    return out;
}

/**
 * Whether two states are the same as the address keeps them: the same chart (sameChart) with the
 * same pinned x-traces and range brushes, which a link carries though they never mark a chart Changed.
 */
export function sameInAddress(a: ChartState, b: ChartState): boolean {
    const traces = (s: ChartState) => [...s.traces].sort((x, y) => x - y).join(',');
    const brushes = (s: ChartState) => (s.brushes ?? []).map((x) => `${x.start}-${x.end}`).join(',');
    const columns = (s: ChartState) => (s.brushColumns ?? []).join(',');
    return sameChart(a, b) && traces(a) === traces(b) && brushes(a) === brushes(b) && columns(a) === columns(b);
}

/**
 * The state a chart keeps in the address, and its link carries: a saved chart's while it differs
 * from the saved one, its pinned x-traces too; an unsaved chart's when it has pens or differs
 * otherwise from the view's own empty chart (`blank`): chart notes, a range picked, a setting
 * changed, a trace pinned, a range brushed. Else none, so a page opened and left as it is keeps a clean address.
 */
export function keptState(chart: ChartState, saved: ChartState | null, blank: ChartState): ChartState | null {
    if (saved) return sameInAddress(chart, saved) ? null : chart;
    return chart.pens.length || !sameInAddress(chart, blank) ? chart : null;
}

export function encodeState(state: ChartState): string {
    return encodeRaw(compact(state));
}

function encodeRaw(raw: Record<string, unknown>): string {
    return `${STATE_VERSION}.${base64urlEncode(utf8(JSON.stringify(raw)))}`;
}

export type DecodeResult = { ok: true; state: ChartState } | { ok: false; reason: 'invalid' | 'newer' };

/**
 * A chart's entry in the address: its state (kept, see keptState) and, for a chart that does not
 * own the page's path, the saved chart on screen (`chartId`), which the path cannot name for it.
 * A saved chart left as saved has its id only (state null). `unsaved`: the state is of a chart
 * that is no saved chart, so it opens as one whatever saved chart the page or the path names.
 */
export interface LinkEntry {
    chartId: string | null;
    state: ChartState | null;
    unsaved: boolean;
}

/** The longest saved chart id an entry carries (the gateway's ids are much shorter). */
const MAX_CHART_ID = 200;

/**
 * An entry's text: the state as encodeState writes it, with the saved chart's id beside it as
 * `chart`, or for an unsaved chart's state the mark `new`; null for neither.
 */
export function encodeEntry(state: ChartState | null, chartId: string | null, unsaved = false): string | null {
    if (!chartId) return !state ? null : unsaved ? encodeRaw({ ...compact(state), new: 1 }) : encodeState(state);
    return encodeRaw({ ...(state ? compact(state) : {}), chart: chartId });
}

/**
 * An entry read back: a text without `chart` is a state, as decodeState reads it (marked `new`: an
 * unsaved chart's; a link made before the mark has none); with `chart`, that saved chart, with
 * the state on top when the entry lists pens (else as saved).
 */
export function decodeEntry(text: string, now: number): { ok: true; entry: LinkEntry } | { ok: false; reason: 'invalid' | 'newer' } {
    const r = decodeRaw(text);
    if (!r.ok) return r;
    const id = r.raw.chart;
    if (id === undefined) return { ok: true, entry: { chartId: null, state: stateOfRaw(r.raw, now), unsaved: r.raw.new === 1 } };
    if (typeof id !== 'string' || !id || id.length > MAX_CHART_ID) return { ok: false, reason: 'invalid' };
    return { ok: true, entry: { chartId: id, state: 'pens' in r.raw ? stateOfRaw(r.raw, now) : null, unsaved: false } };
}

/**
 * Upgrades of older link formats, by version. A version is never reused: a link made
 * today keeps opening after an upgrade.
 */
const MIGRATIONS: Record<number, (raw: Record<string, unknown>) => Record<string, unknown>> = {
    1: (raw) => raw
};

export function decodeState(text: string, now: number): DecodeResult {
    const r = decodeRaw(text);
    return r.ok ? { ok: true, state: stateOfRaw(r.raw, now) } : r;
}

/** An entry's JSON, upgraded to the current version. */
function decodeRaw(text: string): { ok: true; raw: Record<string, unknown> } | { ok: false; reason: 'invalid' | 'newer' } {
    const m = /^(\d+)\.([A-Za-z0-9_-]*)$/.exec(text.trim());
    if (!m) {
        return { ok: false, reason: 'invalid' };
    }
    const version = parseInt(m[1], 10);
    if (version > STATE_VERSION) {
        return { ok: false, reason: 'newer' };
    }
    const migrate = MIGRATIONS[version];
    if (!migrate) {
        return { ok: false, reason: 'invalid' };
    }
    let raw: unknown;
    try {
        raw = JSON.parse(fromUtf8(base64urlDecode(m[2])));
    } catch {
        return { ok: false, reason: 'invalid' };
    }
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
        return { ok: false, reason: 'invalid' };
    }
    return { ok: true, raw: migrate(raw as Record<string, unknown>) };
}

function stateOfRaw(raw: Record<string, unknown>, now: number): ChartState {
    const r = { ...raw };
    if (r.live === true && typeof r.span === 'number' && r.span > 0) {
        r.end = now;
        r.start = now - r.span;
    }
    return normalizeState(r, now);
}

/** The value of a fragment part without "=". */
const BARE = '\u0000';

function safeDecode(x: string): string {
    try {
        return decodeURIComponent(x);
    } catch {
        return x;
    }
}

/** The chart state entry of the fragment under this key; a bare part (#pcu) is none. */
export function stateOf(hash: string, key = HASH_KEY): string | undefined {
    const v = parseHash(hash).get(key);
    return v === undefined || v === BARE || v === '' ? undefined : v;
}

/** Reads "#a=1&pcu=..." into a map. */
export function parseHash(hash: string): Map<string, string> {
    const out = new Map<string, string>();
    const h = hash.startsWith('#') ? hash.slice(1) : hash;
    for (const part of h.split('&')) {
        if (!part) continue;
        const i = part.indexOf('=');
        // A damaged escape keeps its raw text: the state then fails to decode and the
        // chart says the link could not be read, instead of throwing.
        const k = safeDecode(i < 0 ? part : part.slice(0, i));
        // (A bare anchor such as #top keeps having no value when the fragment is written back.)
        const v = i < 0 ? BARE : safeDecode(part.slice(i + 1));
        out.set(k, v);
    }
    return out;
}

/** The hash with this chart's entry set (or removed when state is null), others kept. */
export function withStateInHash(hash: string, encoded: string | null, key = HASH_KEY): string {
    const map = parseHash(hash);
    if (encoded === null) {
        map.delete(key);
    } else {
        map.set(key, encoded);
    }
    const parts: string[] = [];
    map.forEach((v, k) => parts.push(v === BARE ? encodeURIComponent(k) : `${encodeURIComponent(k)}=${k === key ? v : encodeURIComponent(v)}`));
    return parts.length ? `#${parts.join('&')}` : '';
}

/**
 * The fragment of a link to a chart: only this chart's entry, never another chart's on the same
 * page (nor anything else in the page's fragment), so a link shares the chart it was copied from
 * and nothing more. A chart that stays out of the URL (`inUrl` false) adds no entry: its link
 * opens the page as the view sets it.
 */
export function linkHash(encoded: string | null, key: string, inUrl: boolean): string {
    return inUrl && encoded ? withStateInHash('', encoded, key) : '';
}
