import { barQualifier, fitLabel, fullLabel, LabelPen, labelModel, shortestLabel } from '../chart/names';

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

describe('bar qualifiers', () => {
    it('says what a bar is of, long and short', () => {
        expect(barQualifier({ every: 1, unit: 'hour', value: 'sum' })).toBe('sum per hour');
        expect(barQualifier({ every: 15, unit: 'minute', value: 'avg' })).toBe('average per 15 minutes');
        expect(barQualifier({ every: 1, unit: 'day', value: 'median' })).toBe('median per day');
        expect(barQualifier({ every: 1, unit: 'week', value: 'max' })).toBe('maximum per week');
        expect(barQualifier({ every: 8, unit: 'hour', value: 'count' })).toBe('count per 8 hours');
        expect(barQualifier({ every: 1, unit: 'hour', value: 'sum' }, true)).toBe('sum/h');
        expect(barQualifier({ every: 15, unit: 'minute', value: 'avg' }, true)).toBe('avg/15 min');
        expect(barQualifier({ every: 1, unit: 'day', value: 'median' }, true)).toBe('median/d');
        expect(barQualifier({ every: 1, unit: 'week', value: 'max' }, true)).toBe('max/w');
        expect(barQualifier({ every: 8, unit: 'hour', value: 'count' }, true)).toBe('count/8 h');
    });
});
