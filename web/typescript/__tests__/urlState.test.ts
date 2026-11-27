import { base64urlDecode, base64urlEncode, decodeState, encodeState, linkHash, parseHash, stateOf, withStateInHash } from '../chart/urlState';
import { defaultState, normalizeState } from '../chart/state';

const NOW = Date.UTC(2026, 10, 25, 12);

describe('URL state', () => {
    test('base64url round trip for all byte lengths', () => {
        for (let n = 0; n < 40; n++) {
            const bytes = new Uint8Array(n).map((_, i) => (i * 37 + n) & 255);
            expect(Array.from(base64urlDecode(base64urlEncode(bytes)))).toEqual(Array.from(bytes));
        }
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
    const page = '#pcu=1.first&line2=1.other';

    test('to this page: the page\'s fragment with this chart\'s entry', () => {
        expect(linkHash(page, '1.mine', 'pcu', true, true)).toBe('#pcu=1.mine&line2=1.other');
        expect(linkHash(page, null, 'pcu', true, true)).toBe('#line2=1.other');
    });

    test('to a saved chart\'s own page: only this chart\'s entry', () => {
        expect(linkHash(page, '1.mine', 'line2', false, true)).toBe('#line2=1.mine');
        expect(linkHash(page, null, 'line2', false, true)).toBe('');
    });

    test('from a chart out of the URL: never another chart\'s state on another page', () => {
        // (Its key is kept by the first chart: the link opens the saved chart as saved.)
        expect(linkHash(page, '1.mine', 'pcu', false, false)).toBe('');
        // To this page it is the page as it is.
        expect(linkHash(page, '1.mine', 'pcu', true, false)).toBe(page);
    });
});
