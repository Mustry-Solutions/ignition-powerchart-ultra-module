import { exprLabel, fitLabel, fullLabel, LabelPen, labelModel, linesOf, shortestLabel, wrapLabel } from '../chart/names';

// About the UI font at 12 px: 6.6 px a character, as the measurer without a canvas.
const measure = (s: string) => s.length * 6.6;
const tag = (id: string, path: string, name?: string): LabelPen => ({ id, kind: 'tag', path, name });

const AREA = '[default]Plant/Area2/';
const DEMO = [
    'Line1/Mixer/TIC101/PV', 'Line1/Mixer/TIC101/SP', 'Line1/Mixer/TIC101/OUT', 'Line1/Mixer/Motor/Speed',
    'Line1/Mixer/Motor/Current', 'Line1/Filler/FIC201/PV', 'Line1/Filler/FIC201/SP', 'Line1/Filler/FIC201/OUT',
    'Line2/Mixer/TIC101/PV', 'Line2/Mixer/TIC101/SP', 'Line2/Filler/FIC201/PV', 'Tank/T301/LIT301/PV',
    'Tank/T301/TT302/PV', 'Utilities/Steam/PIC501/PV', 'Utilities/Air/PIC502/PV', 'Line1/Mixer/Motor/Running',
    'Line1/Filler/State', 'Line2/Filler/Count', 'Line2/Filler/Rejects', 'Lab/pH'
].map((rel, i) => tag(`p${i + 1}`, `${AREA}${rel}`));

describe('the label model', () => {
    it('says the folders 20 pens share once and names each by the rest of its path', () => {
        const m = labelModel(DEMO);
        expect(m.prefix).toBe('[default]Plant/Area2/');
        expect(fullLabel(m.labels.get('p1')!)).toBe('Line1/Mixer/TIC101/PV');
        expect(fullLabel(m.labels.get('p12')!)).toBe('Tank/T301/LIT301/PV');
        expect(fullLabel(m.labels.get('p20')!)).toBe('Lab/pH');
        expect(m.labels.get('p1')!.full).toBe(`${AREA}Line1/Mixer/TIC101/PV`);
    });

    it('caps the prefix so every pen keeps its tag name and folder', () => {
        const base = '[default]Plant/Area2/Line1/Filler/';
        const m = labelModel([tag('a', `${base}FIC201/PV`), tag('b', `${base}FIC201/SP`), tag('c', `${base}FIC201/OUT`)]);
        expect(m.prefix).toBe(base);
        expect(['a', 'b', 'c'].map((id) => fullLabel(m.labels.get(id)!))).toEqual(['FIC201/PV', 'FIC201/SP', 'FIC201/OUT']);
    });

    it('keeps the folder that tells two pens apart whose tag and folder are the same', () => {
        const m = labelModel(DEMO);
        expect(shortestLabel(m.labels.get('p1')!)).toBe('Line1/…/TIC101/PV');
        expect(shortestLabel(m.labels.get('p9')!)).toBe('Line2/…/TIC101/PV');
        expect(shortestLabel(m.labels.get('p6')!)).toBe('Line1/…/FIC201/PV');
        // (Nothing else has LIT301/PV: only the tag and its folder.)
        expect(shortestLabel(m.labels.get('p12')!)).toBe('…/LIT301/PV');
        expect(shortestLabel(m.labels.get('p20')!)).toBe('Lab/pH');
    });

    it('makes the provider a segment of its own when pens come from two', () => {
        const m = labelModel([tag('a', '[default]Line1/Flow'), tag('b', '[timescale]Line1/Flow')]);
        expect(m.prefix).toBe('');
        expect(fullLabel(m.labels.get('a')!)).toBe('[default]/Line1/Flow');
        expect(shortestLabel(m.labels.get('b')!)).toBe('[timescale]/Line1/Flow');
    });

    it('names a single pen by its tag and folder', () => {
        const m = labelModel([tag('a', '[default]Plant/Area2/Line1/Filler/FIC201/PV')]);
        expect(m.prefix).toBe('[default]Plant/Area2/Line1/Filler/');
        expect(fullLabel(m.labels.get('a')!)).toBe('FIC201/PV');
        expect(labelModel([tag('a', '[default]Flow')]).prefix).toBe('[default]');
    });

    it('uses a name set on the chart as typed, and leaves it out of the prefix', () => {
        const m = labelModel([tag('a', `${AREA}Line1/Flow`, 'Mixer 1 jacket inlet'), tag('b', `${AREA}Line2/Flow`), tag('c', `${AREA}Line2/Level`)]);
        expect(m.labels.get('a')).toMatchObject({ kind: 'named', text: 'Mixer 1 jacket inlet', full: `${AREA}Line1/Flow` });
        expect(m.prefix).toBe(`${AREA}`);
        expect(fullLabel(m.labels.get('b')!)).toBe('Line2/Flow');
    });

    it('names bound pens by their binding and calculated pens by their inputs', () => {
        const pens: LabelPen[] = [...DEMO.slice(0, 2), DEMO[8], { id: 'lab', kind: 'bound', ref: 'labPh', boundName: 'Lab pH' },
            { id: 'c1', kind: 'calc', expr: 'derivative({#p1}, 1m)' }, { id: 'c2', kind: 'calc', expr: '{p1} - {p9}' },
            { id: 'c3', kind: 'calc', expr: '{Lab pH} * 2' }, { id: 'c4', kind: 'calc', expr: '{c2} + 1', name: 'Gap' }];
        const m = labelModel(pens, (ref) => (ref.startsWith('#') ? ref.slice(1) : ref === 'Lab pH' ? 'lab' : pens.some((p) => p.id === ref) ? ref : undefined));
        expect(m.labels.get('lab')).toMatchObject({ kind: 'bound', text: 'Lab pH' });
        expect(m.labels.get('c1')!.text).toBe('derivative(Line1/…/TIC101/PV, 1m)');
        expect(m.labels.get('c2')!.text).toBe('Line1/…/TIC101/PV - Line2/…/TIC101/PV');
        expect(m.labels.get('c3')!.text).toBe('Lab pH * 2');
        expect(m.labels.get('c4')).toMatchObject({ kind: 'calc', text: 'Gap' });
        // (A calculation in another: in brackets, unless it is a whole argument.)
        const n = labelModel([...DEMO.slice(0, 2), { id: 'd', kind: 'calc', expr: '{#p1} - {#p2}' }, { id: 'e', kind: 'calc', expr: 'abs({#d})' },
            { id: 'f', kind: 'calc', expr: '{#d} * 2' }]);
        expect(n.labels.get('e')!.text).toBe('abs(TIC101/PV - TIC101/SP)');
        expect(n.labels.get('f')!.text).toBe('(TIC101/PV - TIC101/SP) * 2');
    });
});

describe('fitting a label to a width', () => {
    const m = labelModel(DEMO);
    const fit = (id: string, px: number) => fitLabel(m.labels.get(id)!, px, measure).text;

    it('shows the whole relative path when it fits (260 px)', () => {
        expect(fit('p1', 260)).toBe('Line1/Mixer/TIC101/PV');
        expect(fit('p12', 260)).toBe('Tank/T301/LIT301/PV');
    });

    it('leaves out folders from the start, never the ones that must stay (120 px)', () => {
        expect(fit('p1', 120)).toBe('Line1/…/TIC101/PV');
        expect(fit('p12', 120)).toBe('…/T301/LIT301/PV');
        expect(fit('p14', 120)).toBe('…/Steam/PIC501/PV');
    });

    it('leaves out more folders when narrower (80 px), then cuts from the start', () => {
        expect(fit('p12', 80)).toBe('…/LIT301/PV');
        expect(fit('p1', 80)).toBe('…/TIC101/PV');
        // (Line1 must stay: only characters from the start can go, the tag name last.)
        expect(fit('p1', 80)).toMatch(/^…[^…]*TIC101\/PV$/);
        expect(fit('p1', 80).length * 6.6).toBeLessThanOrEqual(80);
    });

    it('fits 170 px trace boxes', () => {
        expect(fit('p5', 170)).toBe('Line1/Mixer/Motor/Current');
        expect(fit('p4', 170)).toBe('Line1/Mixer/Motor/Speed');
    });

    it('marks what was left out, to draw it lighter', () => {
        const f = fitLabel(m.labels.get('p1')!, 120, measure);
        expect(f.parts).toEqual([{ text: 'Line1', cut: false }, { text: '/…/', cut: true }, { text: 'TIC101/PV', cut: false }]);
        const g = fitLabel(m.labels.get('p12')!, 80, measure);
        expect(g.parts).toEqual([{ text: '…/', cut: true }, { text: 'LIT301/PV', cut: false }]);
    });

    it('cuts other labels at their end', () => {
        const n = labelModel([tag('a', '[default]X/Y', 'A rather long name set on the chart')]);
        const f = fitLabel(n.labels.get('a')!, 80, measure);
        expect(f.text.endsWith('…')).toBe(true);
        expect(f.text.length * 6.6).toBeLessThanOrEqual(80);
    });
});

describe('a legend label keeps its tag name whole', () => {
    const demo = labelModel([tag('t', '[default]PowerChartDemo/Line1/Temperature'), tag('f', '[default]PowerChartDemo/Line1/Flow'),
        tag('long', '[default]PowerChartDemo/Line1/ProductTemperatureAfterHeatExchanger')]);
    const whole = (id: string, px: number) => fitLabel(demo.labels.get(id)!, px, measure, true);
    const wholeDemo = (id: string, px: number) => fitLabel(labelModel(DEMO).labels.get(id)!, px, measure, true);

    it('is cut by whole folders only, the kept ones too, never inside the name', () => {
        expect(whole('t', 200)).toMatchObject({ text: 'Line1/Temperature', lines: 1 });
        expect(whole('t', 90)).toMatchObject({ text: '…/Temperature', lines: 1 });
        expect(wholeDemo('p1', 80)).toMatchObject({ text: '…/TIC101/PV', lines: 1 });
        expect(wholeDemo('p1', 50)).toMatchObject({ text: '…/PV', lines: 1 });
        expect(wholeDemo('p1', 120)).toMatchObject({ text: 'Line1/…/TIC101/PV', lines: 1 });
    });

    it('puts the name on a line of its own when even "…/name" does not fit (a 140 px chart)', () => {
        // (Never "…erature".)
        const f = whole('t', 80);
        expect(f.text).toBe('Line1/Temperature');
        expect(f.lines).toBe(2);
        // (Narrower than the name: it runs on, whole.)
        expect(whole('t', 40).lines).toBeGreaterThanOrEqual(2);
        expect(whole('t', 40).text).toBe('…/Temperature');
    });

    it('runs a name wider than a line on over the next, whole', () => {
        const f = whole('long', 100);
        // (Its folder on the first line costs no more lines: the name breaks over three either way.)
        expect(f.text).toBe('Line1/ProductTemperatureAfterHeatExchanger');
        expect(f.lines).toBe(4);
        expect(f.parts.map((x) => x.text).join('')).toContain('ProductTemperatureAfterHeatExchanger');
    });

    it('takes more lines for other labels too, rather than cutting them', () => {
        const n = labelModel([tag('a', '[default]X/Y', 'A rather long name set on the chart')]);
        const f = fitLabel(n.labels.get('a')!, 120, measure, true);
        expect(f.text).toBe('A rather long name set on the chart');
        expect(f.lines).toBeGreaterThanOrEqual(2);
    });
});

describe('a label over more lines', () => {
    const demo = labelModel([tag('t', '[default]PowerChartDemo/Line1/Temperature'), tag('f', '[default]PowerChartDemo/Line1/Flow')]);
    it('breaks after a "/" or a space, inside a word only when it is wider than a line', () => {
        expect(linesOf('Line1/Temperature', 200, measure)).toBe(1);
        expect(linesOf('Line1/Temperature', 90, measure)).toBe(2);
        expect(linesOf('Line1/Temperature', 90, measure, '°C')).toBe(3);
        expect(linesOf('Temperature', 40, measure)).toBe(2);
        expect(linesOf('A rather long name', 70, measure)).toBe(2);
    });

    it('with its unit after it, shows the folders that take the fewest lines (a 140 px chart)', () => {
        // ("Line1/" over "Temperature °C" rather than "…/" over "Temperatu" over "re".)
        const f = wrapLabel(demo.labels.get('t')!, 100, measure, '°C');
        expect(f.text).toBe('Line1/Temperature');
        expect(f.lines).toBe(2);
        expect(wrapLabel(demo.labels.get('t')!, 60, measure, '°C').text.endsWith('Temperature')).toBe(true);
    });
});

describe('review round 2: a named calculated pen\'s expression', () => {
    test('names its inputs by their legend labels, never by id or a tag\'s tooltip; the stored expression keeps its ids', () => {
        const pens: LabelPen[] = [
            { id: 'p1', kind: 'tag', path: '[default]PowerChartDemo/Line1/Flow' },
            { id: 'p2', kind: 'tag', path: '[default]PowerChartDemo/Line1/Pressure' },
            { id: 'p3', kind: 'calc', name: 'Derivative of Line1/Flow', expr: 'derivative({#p1}, 3600) + {#p9}' }
        ];
        const { labels } = labelModel(pens);
        expect(exprLabel(pens[2].expr!, 'p3', labels)).toBe('derivative(Line1/Flow, 3600) + {#p9}');
        expect(pens[2].expr).toBe('derivative({#p1}, 3600) + {#p9}');
        // (A name typed in braces, resolved as the chart resolves it.)
        expect(exprLabel('scale({Line 1 outlet flow}, 2)', 'p3', labels, (r) => (r === 'Line 1 outlet flow' ? 'p1' : undefined)))
            .toBe('scale(Line1/Flow, 2)');
    });
});
