import { base64urlDecode, base64urlEncode, decodeEntry, decodeState, encodeEntry, encodeState, keptState, linkHash, parseHash, sameInAddress, stateOf, withStateInHash } from '../chart/urlState';
import { defaultState, normalizeState, sameChart } from '../chart/state';
import { adaptChart, emptyChart, viewBlank } from '../chart/timeModel';

const NOW = Date.UTC(2026, 10, 25, 12);

describe('URL state', () => {
    test('base64url round trip for all byte lengths', () => {
        for (let n = 0; n < 40; n++) {
            const bytes = new Uint8Array(n).map((_, i) => (i * 37 + n) & 255);
            expect(Array.from(base64urlDecode(base64urlEncode(bytes)))).toEqual(Array.from(bytes));
        }
    });

    test('capsule colours travel in the link, and mark the chart changed', () => {
        const base = normalizeState({ pens: [{ id: 'p1', path: '[default]Pump/Status' },
            { id: 'k1', kind: 'cond', expr: '{Status} = 1', inputs: [{ pen: 'p1', name: 'Status' }] }] }, NOW);
        const coloured = { ...base, capsuleColors: { '1000': '#123456' } };
        const back = decodeState(encodeState(coloured), NOW);
        expect(back.ok && back.state.capsuleColors).toEqual({ '1000': '#123456' });
        expect(sameChart(base, coloured)).toBe(false);
    });

    test('one plot picked by hand travels in the link, and only while not stacked', () => {
        const one = { ...defaultState(NOW), onePlot: true as const };
        const back = decodeState(encodeState(one), NOW);
        expect(back.ok && back.state.onePlot).toBe(true);
        expect(normalizeState({ ...one, stacked: true }, NOW).onePlot).toBeUndefined();
        expect(normalizeState(defaultState(NOW), NOW).onePlot).toBeUndefined();
    });

    test('a fixed chart round trips exactly', () => {
        const s = normalizeState({
            pens: [{ id: 'p1', kind: 'tag', path: '[default]Line 1/Flow é', color: '#2a78d6', name: 'Flow', unit: 'm³/h' },
                { id: 'c1', kind: 'calc', expr: 'derivative({p1})', color: '#eb6834', visible: false }],
            start: NOW - 3600_000, end: NOW, stacked: true, compare: 'week', traces: [NOW - 60_000],
            notes: [{ id: 'n1', t: NOW - 1000, text: 'Pump & valve <check>' }]
        }, NOW);
        const d = decodeState(encodeState(s), NOW + 999_999);
        expect(d.ok).toBe(true);
        if (d.ok) expect(d.state).toEqual(s);
    });

    test('a live chart stores its span and opens on the present', () => {
        const s = { ...defaultState(NOW, 3600_000), live: true };
        const later = NOW + 86_400_000;
        const d = decodeState(encodeState(s), later);
        expect(d.ok && d.state.end).toBe(later);
        expect(d.ok && d.state.end - d.state.start).toBe(3600_000);
        expect(d.ok && d.state.live).toBe(true);
    });

    test('version prefix: newer versions and junk are refused, not guessed', () => {
        const enc = encodeState(defaultState(NOW));
        expect(enc.startsWith('1.')).toBe(true);
        expect(decodeState('2.' + enc.slice(2), NOW)).toEqual({ ok: false, reason: 'newer' });
        expect(decodeState('0.' + enc.slice(2), NOW)).toEqual({ ok: false, reason: 'invalid' });
        expect(decodeState('hello', NOW)).toEqual({ ok: false, reason: 'invalid' });
        expect(decodeState('1.!!!', NOW)).toEqual({ ok: false, reason: 'invalid' });
        expect(decodeState('1.' + base64urlEncode(new TextEncoder().encode('[1,2]')), NOW)).toEqual({ ok: false, reason: 'invalid' });
        expect(decodeState('1.' + base64urlEncode(new Uint8Array([0xff, 0xfe])), NOW)).toEqual({ ok: false, reason: 'invalid' });
    });

    test('defaults are left out so links stay short', () => {
        const enc = encodeState(defaultState(NOW));
        const json = new TextDecoder().decode(base64urlDecode(enc.slice(2)));
        expect(JSON.parse(json)).toEqual({ pens: [], live: true, span: 8 * 3600_000 });
    });

    test('hash keeps other entries', () => {
        const h = withStateInHash('#foo=bar', '1.abc');
        expect(parseHash(h).get('pcu')).toBe('1.abc');
        expect(parseHash(h).get('foo')).toBe('bar');
        expect(withStateInHash(h, null)).toBe('#foo=bar');
        expect(withStateInHash('#pcu=1.x', null)).toBe('');
    });

    test('a damaged percent escape does not throw and the state is refused', () => {
        const h = parseHash('#pcu=1.abc%E0%A4%A');
        expect(h.get('pcu')).toBe('1.abc%E0%A4%A');
        expect(decodeState(h.get('pcu')!, Date.now()).ok).toBe(false);
    });

    test('a bare anchor and the entry of another chart survive a write', () => {
        const h = withStateInHash('#top&line2=1.abc', '1.xyz', 'line1');
        expect(h).toBe('#top&line2=1.abc&line1=1.xyz');
        expect(withStateInHash(h, null, 'line1')).toBe('#top&line2=1.abc');
    });

    test('a bare part named like the key is no state', () => {
        expect(stateOf('#pcu', 'pcu')).toBeUndefined();
        expect(stateOf('#pcu=1.abc&x', 'pcu')).toBe('1.abc');
    });
});

describe('a link\'s fragment', () => {
    test('holds only this chart\'s entry, never another chart\'s on the page', () => {
        expect(linkHash('1.mine', 'pcu', true)).toBe('#pcu=1.mine');
        expect(linkHash('1.mine', 'line2', true)).toBe('#line2=1.mine');
        // (A saved chart as saved: no entry at all.)
        expect(linkHash(null, 'line2', true)).toBe('');
    });

    test('from a chart out of the URL: nothing, so the link opens the page as the view sets it', () => {
        // (Its key is kept by another chart, whose state is in the page's fragment.)
        expect(linkHash('1.mine', 'pcu', false)).toBe('');
    });
});

describe('the state a chart keeps in the address', () => {
    const blank = defaultState(NOW);
    const pen = { id: 'p1', kind: 'tag' as const, path: '[default]A', color: '#2a78d6', visible: true, axis: 'auto' as const, line: 'linear' as const };

    test('an unsaved chart: with pens, or anything beyond the view\'s empty chart', () => {
        expect(keptState(defaultState(NOW), null, blank)).toBeNull();
        const notes = { ...blank, notes: [{ id: 'n1', t: NOW - 1000, text: 'x' }] };
        expect(keptState(notes, null, blank)).toBe(notes);
        const range = { ...blank, start: NOW - 2000_000, end: NOW - 1000_000, live: false };
        expect(keptState(range, null, blank)).toBe(range);
        const pens = { ...blank, pens: [pen] };
        expect(keptState(pens, null, blank)).toBe(pens);
    });

    test('a view with a fixed range and no pens: left as it opened, a clean address at any later time', () => {
        const initial = { span: '8h', live: false, stacked: false };
        const limits = { maxPens: 10, maxRange: Infinity, tz: 'Europe/Brussels' };
        // The chart on screen, made from the view when the page opened.
        const opened = adaptChart(emptyChart(initial, NOW), limits, NOW).state;
        expect(opened.live).toBe(false);
        // Its empty chart is the one of that time, whenever the address is written.
        expect(keptState(opened, null, viewBlank(initial, limits, NOW))).toBeNull();
        // (Worked out again at the time of a write, a minute later, it would be another range.)
        expect(keptState(opened, null, viewBlank(initial, limits, NOW + 60_000))).toBe(opened);
        // A range picked, or notes, still go in the address.
        const moved = { ...opened, start: opened.start - 3600_000, end: opened.end - 3600_000 };
        expect(keptState(moved, null, viewBlank(initial, limits, NOW))).toBe(moved);
        // A live view's empty chart is its span, the same at any time.
        const live = { ...initial, live: true };
        const shown = adaptChart(emptyChart(live, NOW), limits, NOW).state;
        expect(keptState(shown, null, viewBlank(live, limits, NOW + 60_000))).toBeNull();
    });

    test('a saved chart: only while it differs from the saved one, also without pens', () => {
        expect(keptState(blank, blank, blank)).toBeNull();
        const notes = { ...blank, notes: [{ id: 'n1', t: NOW - 1000, text: 'x' }] };
        expect(keptState(notes, blank, blank)).toBe(notes);
        expect(keptState(blank, notes, blank)).toBe(blank);
    });

    test('pinned x-traces go in the address and the link, though they never mark the chart Changed', () => {
        const saved = { ...blank, pens: [pen] };
        const traced = { ...saved, traces: [NOW - 60_000] };
        expect(sameChart(traced, saved)).toBe(true);
        expect(keptState(traced, saved, blank)).toBe(traced);
        expect(decodeState(encodeState(keptState(traced, saved, blank)!), NOW)).toMatchObject({ ok: true, state: { traces: [NOW - 60_000] } });
        // (The same traces in another order are the same.)
        const two = { ...saved, traces: [NOW - 1000, NOW - 2000] };
        expect(keptState({ ...saved, traces: [NOW - 2000, NOW - 1000] }, two, blank)).toBeNull();
        expect(keptState({ ...saved, traces: [] }, two, blank)).not.toBeNull();
        // An unsaved chart without pens: a pinned trace is kept too.
        const bare = { ...blank, traces: [NOW - 1000] };
        expect(keptState(bare, null, blank)).toBe(bare);
        expect(sameInAddress(bare, blank)).toBe(false);
    });
});

describe('an entry with a saved chart in it (a chart that does not own the page\'s path)', () => {
    test('its id alone, or with the state on top; without one, the state as before', () => {
        const state = normalizeState({ pens: [{ id: 'p1', kind: 'tag', path: '[default]A', color: '#2a78d6' }], live: true, span: 3_600_000 }, NOW);
        expect(encodeEntry(null, null)).toBeNull();
        expect(encodeEntry(state, null)).toBe(encodeState(state));
        expect(decodeEntry(encodeEntry(state, null)!, NOW)).toEqual({ ok: true, entry: { chartId: null, state, unsaved: false } });
        expect(decodeEntry(encodeEntry(null, 'abc')!, NOW)).toEqual({ ok: true, entry: { chartId: 'abc', state: null, unsaved: false } });
        const both = decodeEntry(encodeEntry(state, 'abc')!, NOW);
        expect(both).toEqual({ ok: true, entry: { chartId: 'abc', state, unsaved: false } });
        // (An older reader takes it for the state alone.)
        const plain = decodeState(encodeEntry(state, 'abc')!, NOW);
        expect(plain.ok && plain.state).toEqual(state);
    });

    test('an unsaved chart\'s state is marked so; a link made before the mark reads as before', () => {
        const state = normalizeState({ pens: [{ id: 'p1', kind: 'tag', path: '[default]A', color: '#2a78d6' }], live: true, span: 3_600_000 }, NOW);
        const marked = encodeEntry(state, null, true)!;
        expect(decodeEntry(marked, NOW)).toEqual({ ok: true, entry: { chartId: null, state, unsaved: true } });
        // (Nothing to mark without a state; a saved chart's id is never marked.)
        expect(encodeEntry(null, null, true)).toBeNull();
        expect(decodeEntry(encodeEntry(state, 'abc', true)!, NOW)).toEqual({ ok: true, entry: { chartId: 'abc', state, unsaved: false } });
        // (Its state is the same chart for a reader that knows no mark.)
        const plain = decodeState(marked, NOW);
        expect(plain.ok && plain.state).toEqual(state);
    });

    test('a chart id that is no text, empty or too long: the entry cannot be read', () => {
        const raw = (o: unknown) => `1.${Buffer.from(JSON.stringify(o)).toString('base64url')}`;
        for (const chart of [5, '', 'x'.repeat(201), null]) {
            expect(decodeEntry(raw({ chart }), NOW)).toEqual({ ok: false, reason: 'invalid' });
        }
        expect(decodeEntry('2.e30', NOW)).toEqual({ ok: false, reason: 'newer' });
    });
});
