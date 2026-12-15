import { barSpecOf, canonical, defaultState, MAX_NOTES, MAX_OPEN_NOTES, MAX_PENS_IN_STATE, MAX_TIME, noteLimitRefusal, notesRefusal, penLimit, validColor, penLimitNotice, newNoteId, newPenId, nextColor, normalizeState, PALETTE, PEN_ID, penDash, sameChart,
    keptView, tagPath, viewPen, withinPenLimit } from '../chart/state';
import { resolveRange } from '../chart/timeRange';
import { adaptChart, adaptNotice } from '../chart/timeModel';
import { decodeState, encodeState } from '../chart/urlState';

const NOW = Date.UTC(2026, 10, 25, 12);

describe('chart state', () => {
    test('normalize fills defaults and drops junk', () => {
        const s = normalizeState({ pens: [{ kind: 'tag', path: '[default]A' }, { kind: 'tag' }, 'x', null], evil: 1 }, NOW);
        expect(s.pens).toHaveLength(1);
        expect(s.pens[0]).toMatchObject({ id: 'p1', kind: 'tag', path: '[default]A', visible: true, axis: 'auto' });
        expect((s as unknown as Record<string, unknown>).evil).toBeUndefined();
        expect(s.end - s.start).toBe(8 * 3600_000);
    });

    test('normalize never throws on garbage', () => {
        for (const raw of [null, 1, 'x', [], { pens: 'x' }, { start: 'a', end: {} }, { axes: { a: { min: 2, max: 1 } } }]) {
            expect(() => normalizeState(raw, NOW)).not.toThrow();
        }
        expect(normalizeState({ axes: { a: { min: 2, max: 1 } } }, NOW).axes).toEqual({});
    });

    test('a link\'s numbers too large for JSON (read as Infinity) are not kept', () => {
        const raw = JSON.parse('{"axes":{"a":{"min":0,"max":1e999},"b":{"min":-1e999,"max":5},"c":{"min":1,"max":2}},'
            + '"notes":[{"t":1000,"t2":1e999,"text":"x"},{"t":1000,"t2":9e15,"text":"y"},{"t":1000,"t2":2000,"text":"z"}]}');
        const s = normalizeState(raw, NOW);
        expect(s.axes).toEqual({ c: { min: 1, max: 2 } });
        expect(s.notes.map((n) => n.t2)).toEqual([undefined, undefined, 2000]);
        expect(9e15).toBeGreaterThan(MAX_TIME);
    });

    test('a link\'s "__proto__" axis is left out and never becomes the axes\' prototype', () => {
        const s = normalizeState(JSON.parse('{"axes":{"__proto__":{"min":0,"max":5},"c":{"min":1,"max":2}}}'), NOW);
        expect(Object.getPrototypeOf(s.axes)).toBe(Object.prototype);
        expect(Object.keys(s.axes)).toEqual(['c']);
        expect((s.axes as Record<string, unknown>).min).toBeUndefined();
    });

    test('a bar period is kept only within the gateway\'s bounds per unit', () => {
        expect(barSpecOf({ every: 1440, unit: 'minute', value: 'sum' })).toEqual({ every: 1440, unit: 'minute', value: 'sum' });
        expect(barSpecOf({ every: 1441, unit: 'minute', value: 'sum' })).toBeUndefined();
        expect(barSpecOf({ every: 24, unit: 'hour', value: 'avg' })).toBeDefined();
        expect(barSpecOf({ every: 48, unit: 'hour', value: 'avg' })).toBeUndefined();
        for (const unit of ['day', 'week', 'month']) {
            expect(barSpecOf({ every: 999, unit, value: 'max' })).toBeDefined();
            expect(barSpecOf({ every: 1000, unit, value: 'max' })).toBeUndefined();
        }
    });

    test('the pen limit: the gateway\'s word, else Maximum Pens, else as many as a state keeps', () => {
        expect(penLimit({ maxPens: null, penLimit: 200 })).toBe(200);
        expect(penLimit({ maxPens: 12, penLimit: 12 })).toBe(12);
        // (An older gateway sends no penLimit: an empty Maximum Pens is the gateway's 200, never no limit.)
        expect(penLimit({ maxPens: null })).toBe(MAX_PENS_IN_STATE);
        expect(penLimit({ maxPens: 30 })).toBe(30);
        expect(penLimit(null)).toBe(MAX_PENS_IN_STATE);
        expect(penLimit({ maxPens: 0, penLimit: Number.NaN })).toBe(MAX_PENS_IN_STATE);
        expect(penLimit({ penLimit: 5000 })).toBe(MAX_PENS_IN_STATE);
    });

    test('duplicate and unsafe pen ids are replaced', () => {
        const s = normalizeState({ pens: [{ id: 'p4', path: '[x]1' }, { id: 'p4', path: '[x]2' }, { id: 'b c', path: '[x]3' }] }, NOW);
        expect(new Set(s.pens.map((p) => p.id)).size).toBe(3);
        expect(s.pens[0].id).toBe('p4');
        expect(s.pens.every((p) => PEN_ID.test(p.id))).toBe(true);
    });

    test('only ids of newPenId\'s form: "__proto__" and the like never key a record, and a calculation follows a renamed pen', () => {
        const s = normalizeState({ pens: [
            { id: '__proto__', path: '[x]A' }, { id: 'data', path: '[x]B' }, { id: 'constructor', path: '[x]C' },
            { id: 'prototype', path: '[x]D' }, { id: 'p2', path: '[x]E' },
            { id: 'c1', kind: 'calc', expr: '{#__proto__} + {data} + {#p2}' }
        ] }, NOW);
        const ids = s.pens.map((p) => p.id);
        expect(ids.every((id) => PEN_ID.test(id))).toBe(true);
        expect(new Set(ids).size).toBe(6);
        expect(ids[4]).toBe('p2');
        expect(ids.slice(0, 4)).not.toContain('p2');
        // (The probe: data per pen id, as penData keeps it. Each pen reads its own series, none another's.)
        const rec: Record<string, { path: string }> = {};
        s.pens.forEach((p) => { rec[p.id] = { path: p.path ?? p.expr! }; });
        expect(Object.getPrototypeOf(rec)).toBe(Object.prototype);
        s.pens.forEach((p) => expect(rec[p.id].path).toBe(p.path ?? p.expr));
        // (A calculation stored before inputs had names gets them: its pens by the ids they have now.)
        expect(s.pens[5].inputs?.map((i) => i.pen)).toEqual([ids[0], ids[1], 'p2']);
        expect(s.pens[5].expr).toBe('{A} + {B} + {E}');
    });

    test('bad colours fall back to the palette', () => {
        const s = normalizeState({ pens: [{ path: '[x]1', color: 'url(javascript:alert(1))' }] }, NOW);
        expect(PALETTE).toContain(s.pens[0].color);
    });

    test('changed mark ignores the clock of a live chart', () => {
        const a = { ...defaultState(NOW), live: true };
        const b = { ...a, start: a.start + 5000, end: a.end + 5000 };
        expect(sameChart(a, b)).toBe(true);
        expect(sameChart(a, { ...b, start: b.start - 60_000 })).toBe(false);
        const fixed = { ...a, live: false };
        expect(sameChart(fixed, { ...fixed, end: fixed.end + 1 })).toBe(false);
    });

    test('changed mark does not depend on key order', () => {
        const a = normalizeState({ pens: [{ id: 'p1', path: '[x]1', name: 'A' }] }, NOW);
        const pen = { name: 'A', ...a.pens[0] };
        expect(canonical({ ...a, pens: [pen] })).toBe(canonical(a));
    });

    test('colours follow the palette order, then dash', () => {
        const pens = PALETTE.map((c, i) => ({ ...normalizeState({ pens: [{ path: `[x]${i}` }] }, NOW).pens[0], color: c, id: `p${i}` }));
        expect(nextColor([])).toBe(PALETTE[0]);
        expect(nextColor(pens.slice(0, 2))).toBe(PALETTE[2]);
        const ninth = { ...pens[0], id: 'p9' };
        expect(penDash([...pens, ninth], ninth)).toBe('dashed');
        expect(penDash([...pens, ninth], pens[0])).toBe('solid');
        expect(newPenId(pens)).toBe('p9');
    });

    test('new pen ids are unique per prefix', () => {
        const pens = [{ id: 'p1' }, { id: 'c2' }] as never[];
        expect(newPenId(pens)).toBe('p3');
        expect(newPenId(pens, 'c')).toBe('c3');
        // An id a calculation still has as an input is not given out again.
        const left = [{ id: 'p1' }, { id: 'c2', kind: 'calc', expr: 'derivative({X})', inputs: [{ pen: 'p3', name: 'X' }] }] as never[];
        expect(newPenId(left)).toBe('p4');
    });

    test('a saved calculation that named its pens by id gets inputs named as those pens', () => {
        const st = normalizeState({ pens: [{ id: 'p1', kind: 'tag', path: '[default]Area/A' },
            { id: 'c2', kind: 'calc', expr: '{p1} * 2 + {Other name}' }] }, 1e12);
        expect(st.pens[1].expr).toBe('{A} * 2 + {Other name}');
        expect(st.pens[1].inputs).toEqual([{ pen: 'p1', name: 'A' }]);
    });

    test('a calculation saved before inputs had names, whose tag names would outgrow an expression, gets short names', () => {
        const pens = Array.from({ length: 25 }, (_, i) => ({ id: `p${i + 1}`, path: `[x]Area/${'Long'.repeat(20)}${i + 1}` }));
        const expr = `sum(${pens.map((p) => `{${p.id}}`).join(', ')})`;
        const st = normalizeState({ pens: [...pens, { id: 'c1', kind: 'calc', expr }] }, 1e12);
        const c = st.pens[25];
        expect(c.inputs).toHaveLength(25);
        expect(c.inputs![0].name).toBe('In1');
        expect(c.expr).toBe(`sum(${pens.map((_, i) => `{In${i + 1}}`).join(', ')})`);
    });

    test('a calculation before 1.3 that named a pen, not its id, gets that pen as an input; a name two pens share gets none', () => {
        const st = normalizeState({ pens: [{ id: 'p1', path: '[x]Line1/Outlet flow', name: 'Line 1 outlet flow' }, { id: 'p2', path: '[x]Line2/Level' },
            { id: 'c1', kind: 'calc', expr: '{Line 1 outlet flow} - {level}' }] }, 1e12);
        expect(st.pens[2].inputs?.map((i) => i.pen)).toEqual(['p1', 'p2']);
        // (A name given to one reference is never taken for another: {Inlet} becomes {Flow}, {Flow} {TotalFlow}.)
        const swap = normalizeState({ pens: [{ id: 'p1', path: '[x]A/Flow', name: 'Inlet' }, { id: 'p2', path: '[x]B/TotalFlow', name: 'Flow' },
            { id: 'c1', kind: 'calc', expr: '{Inlet} - {Flow}' }] }, 1e12);
        const [i1, i2] = swap.pens[2].inputs!;
        expect(swap.pens[2].expr).toBe(`{${i1.name}} - {${i2.name}}`);
        expect([i1.pen, i2.pen]).toEqual(['p1', 'p2']);
        expect(i1.name).not.toBe(i2.name);
        // (One pen spelt two ways: one input, both renamed.)
        const both = normalizeState({ pens: [{ id: 'p1', path: '[x]A/Flow' }, { id: 'c1', kind: 'calc', expr: '{p1} + {#p1}' }] }, 1e12);
        expect(both.pens[1].inputs).toEqual([{ pen: 'p1', name: 'Flow' }]);
        expect(both.pens[1].expr).toBe('{Flow} + {Flow}');
        const two = normalizeState({ pens: [{ id: 'p1', path: '[x]A/Flow' }, { id: 'p2', path: '[x]B/Flow' },
            { id: 'c1', kind: 'calc', expr: '{Flow} * 2' }] }, 1e12);
        expect(two.pens[2].inputs).toBeUndefined();
    });

    test('a calculation keeps more inputs than the editor adds: one saved before inputs had names may use them', () => {
        const pens = Array.from({ length: 21 }, (_, i) => ({ id: `p${i + 1}`, path: `[x]T${i + 1}` }));
        const inputs = pens.map((p, i) => ({ pen: p.id, name: `T${i + 1}` }));
        const st = normalizeState({ pens: [...pens, { id: 'c1', kind: 'calc', expr: inputs.map((x) => `{${x.name}}`).join(' + '), inputs }] }, 1e12);
        expect(st.pens[21].inputs).toHaveLength(21);
    });

    test('a condition keeps its inputs, durations and a view of it; a view of no condition is dropped', () => {
        const st = normalizeState({ pens: [{ id: 'p1', path: '[default]Pump/Status' },
            { id: 'k1', kind: 'cond', expr: '{Status} = "Running"', inputs: [{ pen: 'p1', name: 'Status' }], minMs: 60_000, bridgeMs: -5 }],
        view: { mode: 'chain', cond: 'k1', pick: { last: 5 } } }, 1e12);
        expect(st.pens[1]).toMatchObject({ kind: 'cond', inputs: [{ pen: 'p1', name: 'Status' }], minMs: 60_000 });
        expect(st.pens[1].bridgeMs).toBeUndefined();
        expect(st.view).toEqual({ mode: 'chain', cond: 'k1', pick: { last: 5 } });
        expect(normalizeState({ pens: [{ id: 'p1', path: '[x]A' }], view: { mode: 'chain', cond: 'p1' } }, 1e12).view).toBeUndefined();
    });

    test('capsule colours by start: a colour each, anything else left out; kept without a view, never without a condition', () => {
        const pens = [{ id: 'p1', path: '[default]Pump/Status' }, { id: 'k1', kind: 'cond', expr: '{Status} = 1', inputs: [{ pen: 'p1', name: 'Status' }] }];
        const capsuleColors = { '1000': '#ff0000', '2000': 'not a colour!', '__proto__': '#00ff00', 'x': '#0000ff', '1.5': '#00ffff' };
        const st = normalizeState({ pens, capsuleColors }, 1e12);
        expect(st.capsuleColors).toEqual({ '1000': '#ff0000' });
        expect(st.view).toBeUndefined();
        expect(normalizeState({ pens, capsuleColors: { x: '#fff' } }, 1e12).capsuleColors).toBeUndefined();
        expect(normalizeState({ pens: [pens[0]], capsuleColors }, 1e12).capsuleColors).toBeUndefined();
        // (Its condition removed, its colours go.)
        expect(keptView({ ...st, pens: st.pens.slice(0, 1) }).capsuleColors).toBeUndefined();
        expect(keptView(st).capsuleColors).toEqual({ '1000': '#ff0000' });
    });
});

describe('a chart over the pen limit', () => {
    const chart = normalizeState({ pens: ['A', 'B', 'C', 'D', 'E'].map((x) => ({ kind: 'tag', path: `[default]${x}` })) }, NOW);

    test('keeps its first pens in their order and says how many were left out', () => {
        const r = withinPenLimit(chart, 3);
        expect(r.state.pens.map((p) => p.path)).toEqual(['[default]A', '[default]B', '[default]C']);
        expect(r.leftOut).toBe(2);
        expect(r.state.start).toBe(chart.start);
        // (Within the limit it is the same chart.)
        expect(withinPenLimit(chart, 5)).toEqual({ state: chart, leftOut: 0 });
        expect(withinPenLimit(chart, 5).state).toBe(chart);
    });

    test('says where the chart came from, how many pens it had and that the first are shown', () => {
        expect(penLimitNotice('link', 5, 3)).toBe('This link has 5 pens and a chart here has at most 3: the first 3 are shown.');
        expect(penLimitNotice('view', 30, 20)).toMatch(/^This view asks for 30 pens/);
        expect(penLimitNotice('saved', 30, 20)).toMatch(/^This saved chart has 30 pens/);
        expect(penLimitNotice('chart', 30, 20)).toMatch(/^This chart has 30 pens/);
    });
});

describe('chart note ids from a link or a saved state', () => {
    test('an id of a chart note\'s own form, used once, is kept; any other gets a new one', () => {
        const s = normalizeState({ notes: [
            { id: 'n1a', t: 1000, text: 'kept' },
            // (A historian note's and a bound note's forms: the chart would take it for one of those.)
            { id: 'h:x', t: 1000, text: 'historian form' },
            { id: 'bound0', t: 1000, text: 'bound form' },
            { id: 'n1a', t: 1000, text: 'used twice' },
            { t: 1000, text: 'none' }
        ] }, NOW);
        const ids = s.notes.map((n) => n.id);
        expect(ids[0]).toBe('n1a');
        expect(new Set(ids).size).toBe(5);
        for (const id of ids) expect(id).toMatch(/^n[0-9a-z]+$/);
    });

    test('a new note id is one no note has', () => {
        const notes = [{ id: 'n1', t: 0, text: '' }, { id: 'n2', t: 0, text: '' }];
        expect(newNoteId(notes, 1)).toBe('n3');
        expect(newNoteId(notes, 36)).toBe('n10');
    });
});

describe('the view\'s own pens (initial.pens)', () => {
    test('a name, unit, format or colour of another type never reaches the chart: the rules of a chart state\'s pens', () => {
        const pen = viewPen({ path: '[default]Plant/Flow', color: 123, name: 101, unit: true, format: { x: 1 } }, []);
        expect(pen).toEqual({ id: 'p1', kind: 'tag', path: '[default]Plant/Flow', color: PALETTE[0], visible: true, axis: 'auto', line: 'linear' });
        // (What drawing it asks of its colour works: a number there threw.)
        expect(() => penDash([pen!], pen!)).not.toThrow();
        // As a link or a saved chart gives the same pen.
        const linked = normalizeState({ pens: [{ id: 'p1', path: '[default]Plant/Flow', color: 123, name: 101 }] }, NOW).pens[0];
        expect(pen).toEqual(linked);
    });

    test('text and colours of their form are kept; a colour of no colour\'s form is the next free one; no path, no pen', () => {
        const first = viewPen({ path: ' [default]Plant/Flow ', color: ' #ff0000 ', name: 'Flow', unit: 'm³/h', format: '0.0' }, [])!;
        expect(first).toMatchObject({ path: '[default]Plant/Flow', color: '#ff0000', name: 'Flow', unit: 'm³/h', format: '0.0' });
        const second = viewPen({ path: '[default]Plant/Level', color: 'not a colour!', name: '' }, [first])!;
        expect(second.id).toBe('p2');
        expect(second.color).toBe(nextColor([first]));
        expect(second.name).toBeUndefined();
        for (const raw of [null, 5, 'x', {}, { path: 7 }, { path: '   ' }]) expect(viewPen(raw, [])).toBeNull();
    });
});

describe('tag paths as the gateway reads them', () => {
    test('trimmed, with the provider and each part trimmed (PathRules.parse)', () => {
        expect(tagPath('[default]Plant/Flow ')).toBe('[default]Plant/Flow');
        expect(tagPath(' [default] Plant / Flow')).toBe('[default]Plant/Flow');
        expect(tagPath('[ default ]Plant/Flow')).toBe('[default]Plant/Flow');
        expect(tagPath('[default]')).toBe('[default]');
        expect(tagPath('[default]Plant/Flow')).toBe('[default]Plant/Flow');
        // (Inner spaces of a name stay.)
        expect(tagPath('[default]Line 1/Flow rate ')).toBe('[default]Line 1/Flow rate');
        // A path the gateway refuses is only trimmed.
        expect(tagPath(' Plant/Flow ')).toBe('Plant/Flow');
        expect(tagPath('[default]Plant//Flow ')).toBe('[default]Plant//Flow');
        expect(tagPath('[ ]Plant')).toBe('[ ]Plant');
    });

    test('a chart from a link or a saved chart holds its tag paths as the gateway reads them', () => {
        const s = normalizeState({ pens: [{ id: 'p1', path: '[default] Plant/Flow ' }, { id: 'p2', path: '  ' }] }, NOW);
        expect(s.pens.map((p) => p.path)).toEqual(['[default]Plant/Flow']);
    });
});

describe('a kept range expression', () => {
    it('is kept when it means a time, dropped when it does not', () => {
        expect(normalizeState({ expr: { from: 'now-8h', to: 'now' } }, NOW).expr).toEqual({ from: 'now-8h', to: 'now' });
        expect(normalizeState({ expr: { from: 'now-300000y', to: 'now' } }, NOW).expr).toBeUndefined();
        expect(normalizeState({ expr: { from: 'now-1d', to: 'now+9999999999h' } }, NOW).expr).toBeUndefined();
        expect(normalizeState({ expr: { from: '2026-02-30', to: 'now' } }, NOW).expr).toBeUndefined();
    });
});

describe('every range expression the picker keeps', () => {
    // (A small seeded generator, so a failure is the same on every run.)
    let seed = 20;
    const rnd = (n: number) => {
        seed = (seed * 1103515245 + 12345) % 2147483648;
        return Math.floor(seed / 65536) % n;
    };
    const pad = (n: number, w = 2) => String(n).padStart(w, '0');
    // (A typed start before now, a typed end after it.)
    const typed = (later: boolean): string => {
        const y = later ? 2027 + rnd(4) : 2020 + rnd(6);
        const mo = 1 + rnd(12);
        const d = 1 + rnd(28);
        const h = rnd(24);
        const mi = rnd(60);
        const s = rnd(60);
        const month = rnd(2) ? pad(mo) : String(mo);
        const day = rnd(2) ? pad(d) : String(d);
        const hour = rnd(2) ? pad(h) : String(h);
        const date = `${y}-${month}-${day}`;
        switch (rnd(9)) {
            case 0: return date;
            case 1: return `${date} ${hour}:${pad(mi)}`;
            case 2: return `${date}T${hour}:${pad(mi)}:${pad(s)}`;
            case 3: return `${date}  ${hour}:${pad(mi)}:${pad(s)}.${rnd(1000)}`;
            case 4: return `${date} ${hour}:${pad(mi)}Z`;
            case 5: return `${date} ${hour}:${pad(mi)}:${pad(s)}+0${rnd(3)}:00`;
            case 6: return `${date} 24:00`;
            case 7: return later ? '2027-10-31 02:30 +01:00' : '2025-10-26 02:30 +01:00';
            default: return `${date} ${hour}:${pad(mi)} -05:00`;
        }
    };
    const relative = () => ['now', 'now-6h', 'now - 1d/d', 'now/w', 'now-1M/M+6h'][rnd(5)];

    it('survives a link, a reload and a saved chart with the range it stood for', () => {
        let checked = 0;
        for (const zone of ['Europe/Brussels', 'UTC', 'America/New_York', 'Asia/Kolkata']) {
            for (let i = 0; i < 400; i++) {
                const [from, to] = rnd(2) ? [typed(false), relative()] : [relative(), typed(true)];
                const res = resolveRange(from, to, zone, NOW);
                if (!res.ok) continue;
                checked++;
                expect(res.expr).toBeDefined();
                const kept = normalizeState({ expr: res.expr }, NOW).expr;
                expect({ from, to, zone, kept }).toEqual({ from, to, zone, kept: res.expr });
                const again = resolveRange(kept!.from, kept!.to, zone, NOW);
                expect({ from, to, zone, again }).toMatchObject({ from, to, zone, again: { ok: true, start: res.start, end: res.end, live: res.live } });
            }
        }
        expect(checked).toBeGreaterThan(500);
    });

    it('keeps a typed start of a range to now fixed', () => {
        const res = resolveRange('2026-11-5 8:00', 'now', 'Europe/Brussels', NOW);
        expect(res).toMatchObject({ ok: true, live: true, expr: { from: '2026-11-05 08:00:00', to: 'now' } });
        expect(normalizeState({ expr: res.ok && res.expr }, NOW).expr).toEqual({ from: '2026-11-05 08:00:00', to: 'now' });
        // As typed when it is in the kept form already.
        expect(resolveRange('2026-11-05 08:00', 'now', 'Europe/Brussels', NOW)).toMatchObject({ expr: { from: '2026-11-05 08:00' } });
        expect(resolveRange('2026-11-05', 'now', 'Europe/Brussels', NOW)).toMatchObject({ expr: { from: '2026-11-05' } });
    });
});

describe('a chart\'s own notes past what it saves (Sol, round 30)', () => {
    const withNotes = (n: number) => normalizeState({ notes: Array.from({ length: n }, (_, i) => ({ t: NOW - i * 1000, text: `note ${i}` })) }, NOW);
    const limits = { maxPens: 20, maxRange: Infinity, tz: 'UTC' };

    test('501 notes stay whole as stored and read back, through a link, and opening says Save needs one fewer', () => {
        const s = withNotes(MAX_NOTES + 1);
        expect(s.notes).toHaveLength(501);
        // As the gateway stores it and hands it back.
        const reopened = normalizeState(JSON.parse(JSON.stringify(s)), NOW);
        expect(reopened.notes).toHaveLength(501);
        expect(reopened.notes.map((n) => n.id)).toEqual(s.notes.map((n) => n.id));
        // As a copied link.
        const linked = decodeState(encodeState(s), NOW);
        expect(linked.ok && linked.state.notes).toHaveLength(501);
        const a = adaptChart(reopened, limits, NOW);
        expect(a.state.notes).toHaveLength(501);
        expect(adaptNotice('saved', reopened, a, limits)).toBe(
            'This saved chart has 501 notes, and a chart saves at most 500: remove 1 in the notes list to save it.');
        expect(adaptNotice('link', reopened, a, limits)).toMatch(/^This link has 501 notes/);
        expect(notesRefusal(s)).toBe('This chart has 501 notes and a chart saves at most 500: remove 1 in the notes list to save it.');
    });

    test('500 notes save and open without a word; the editor adds no 501st', () => {
        const s = withNotes(MAX_NOTES);
        expect(notesRefusal(s)).toBeNull();
        expect(adaptNotice('saved', s, adaptChart(s, limits, NOW), limits)).toBeNull();
        expect(noteLimitRefusal(s)).toBe('A chart keeps at most 500 notes: remove one in the notes list to add another.');
        expect(noteLimitRefusal(withNotes(MAX_NOTES - 1))).toBeNull();
    });

    test('only a link made by hand past what any stored chart holds is cut, and the chart says so', () => {
        const s = withNotes(MAX_OPEN_NOTES + 1000);
        expect(s.notes).toHaveLength(MAX_OPEN_NOTES);
        expect(adaptNotice('link', s, adaptChart(s, limits, NOW), limits)).toBe(
            `This link has ${MAX_OPEN_NOTES} notes or more (the first ${MAX_OPEN_NOTES} are shown), and a chart saves at most 500:`
            + ` remove ${MAX_OPEN_NOTES - 500} or more in the notes list to save it.`);
        // (A stored chart is at most 60 kB, and a note at least 18 bytes of it: every one opens whole.)
        expect(Math.floor(60_000 / JSON.stringify({ t: 0, text: '' }).length)).toBeLessThan(MAX_OPEN_NOTES);
    });
});

describe('a colour as a chart keeps one (Fable, round 30)', () => {
    test('hex of 3, 4, 6 or 8 digits only, as CSS reads it; 5 and 7 digits are no colour', () => {
        for (const c of ['#abc', '#abcd', '#a1b2c3', '#a1b2c3d4', 'rgb(1, 2, 3)', 'rgba(1,2,3,0.5)', 'teal']) expect(validColor(c)).toBe(c);
        for (const c of ['#ab', '#abcde', '#a1b2c3d', '#a1b2c3d4e', '#ggg', 'url(x)']) expect(validColor(c)).toBeUndefined();
        expect(normalizeState({ pens: [{ path: '[x]1', color: '#12345' }] }, NOW).pens[0].color).toBe(PALETTE[0]);
    });
});

describe('a view of a condition and the inputs a chart keeps', () => {
    const { normalizeState, keptView, withinPenLimit } = require('../chart/state') as typeof import('../chart/state');
    const raw = {
        pens: [{ id: 'p1', kind: 'tag', path: '[default]Line2/PumpStatus' },
            { id: 'k1', kind: 'cond', expr: '{S} = "Running"', inputs: [{ pen: 'p1', name: 'S' }, { pen: '__proto__', name: 'X' }] }],
        view: { mode: 'chain', cond: 'k1', pick: { last: 5 } }
    };

    test('an input names a pen by an id of the pen id form only', () => {
        const s = normalizeState(raw, 0);
        expect(s.pens[1].inputs).toEqual([{ pen: 'p1', name: 'S' }]);
        expect(s.view).toEqual({ mode: 'chain', cond: 'k1', pick: { last: 5 } });
    });

    test('a view ends with its condition: removed, or cut by the pen limit', () => {
        const s = normalizeState(raw, 0);
        expect(keptView({ ...s, pens: [s.pens[0]] }).view).toBeUndefined();
        expect(keptView(s)).toBe(s);
        expect(withinPenLimit(s, 1).state.view).toBeUndefined();
    });
});

describe('inputs named at once', () => {
    test('two tags of one name are both told apart by their folders, also in a chart saved before inputs were named', () => {
        const { inputNames } = require('../chart/state') as typeof import('../chart/state');
        const tag = (id: string, path: string) => ({ id, kind: 'tag' as const, path });
        expect(inputNames([tag('p1', '[default]Plant/Line1/Flow'), tag('p2', '[default]Plant/Line2/Flow'), tag('p3', '[default]Plant/Level')]))
            .toEqual(['Line1/Flow', 'Line2/Flow', 'Level']);
        const s = normalizeState({ v: 1, pens: [{ id: 'p1', path: '[default]A/Line1/Flow' }, { id: 'p2', path: '[default]A/Line2/Flow' },
            { id: 'c1', kind: 'calc', expr: '{#p1} - {#p2}' }] }, 1e12);
        const c = s.pens.find((p) => p.id === 'c1')!;
        expect(c.expr).toBe('{Line1/Flow} - {Line2/Flow}');
        expect(c.inputs).toEqual([{ pen: 'p1', name: 'Line1/Flow' }, { pen: 'p2', name: 'Line2/Flow' }]);
    });
});
