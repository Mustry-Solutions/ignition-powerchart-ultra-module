import { PropertyTree } from '@inductiveautomation/perspective-client';
import { plainProp, readProps } from '../component/props';

/** A property tree as the props reducer reads it: every read a fresh plain copy, as Perspective's. */
function tree(values: Record<string, unknown>) {
    const reads = { count: 0 };
    const t = {
        read: (path: string, dflt?: unknown) => {
            reads.count++;
            return path in values ? JSON.parse(JSON.stringify(values[path])) : dflt;
        },
        readString: (path: string, dflt?: string) => (typeof values[path] === 'string' ? values[path] as string : dflt),
        readBoolean: (path: string, dflt: boolean) => (typeof values[path] === 'boolean' ? values[path] as boolean : dflt)
    };
    return { tree: t as unknown as PropertyTree, values };
}

test('clean navigation and responsive delivery are opt-in props', () => {
    const t = tree({ display: 'clean' });
    expect(readProps(t.tree)).toMatchObject({ cleanNavigation: false, liveDelivery: 'batched' });
    t.values.cleanNavigation = true;
    t.values.liveDelivery = 'responsive';
    expect(readProps(t.tree)).toMatchObject({
        cleanNavigation: true, liveDelivery: 'responsive', readOnly: true, urlState: false
    });
});

test('hideTagsWithoutHistory is true or false as set, anything else follows the configuration', () => {
    // (A view from before the prop, and a new component's null: the configuration's.)
    const t = tree({});
    expect(readProps(t.tree).hideTagsWithoutHistory).toBeNull();
    t.values.hideTagsWithoutHistory = null;
    expect(readProps(t.tree).hideTagsWithoutHistory).toBeNull();
    t.values.hideTagsWithoutHistory = 'true';
    expect(readProps(t.tree).hideTagsWithoutHistory).toBeNull();
    t.values.hideTagsWithoutHistory = 1;
    expect(readProps(t.tree).hideTagsWithoutHistory).toBeNull();
    t.values.hideTagsWithoutHistory = true;
    expect(readProps(t.tree).hideTagsWithoutHistory).toBe(true);
    t.values.hideTagsWithoutHistory = false;
    expect(readProps(t.tree).hideTagsWithoutHistory).toBe(false);
    // A clean display keeps it as set (it has no tag browser).
    t.values.display = 'clean';
    expect(readProps(t.tree).hideTagsWithoutHistory).toBe(false);
});

describe('props read again on every change', () => {
    test('bound pens, annotations and comparisons keep their copy while their content is the same', () => {
        const rows = Array.from({ length: 1000 }, (_, i) => ({ t: i * 1000, v: i }));
        const t = tree({ boundPens: [{ id: 'lab', name: 'Lab', data: rows }], annotations: [{ t: 5, text: 'x' }], compareTo: ['2026-11-01'],
            range: { from: 'now-1h', to: 'now' } });
        const a = readProps(t.tree);
        // Another prop changes (a followed range moves on): the same copies, nothing to parse again.
        t.values.range = { from: 'now-2h', to: 'now' };
        const b = readProps(t.tree);
        expect(b.range.from).toBe('now-2h');
        expect(b.boundPens).toBe(a.boundPens);
        expect(b.annotations).toBe(a.annotations);
        expect(b.compareTo).toBe(a.compareTo);
        // The binding gives other rows: a new copy.
        t.values.boundPens = [{ id: 'lab', name: 'Lab', data: [...rows, { t: 1e6, v: 1 }] }];
        const c = readProps(t.tree);
        expect(c.boundPens).not.toBe(a.boundPens);
        expect((c.boundPens as Array<{ data: unknown[] }>)[0].data).toHaveLength(1001);
        expect(c.annotations).toBe(a.annotations);
    });

    test('each component\'s tree keeps its own; a plain value is handed on as it is', () => {
        const one = tree({ boundPens: [{ id: 'a', data: [] }] });
        const two = tree({ boundPens: [{ id: 'a', data: [] }] });
        expect(readProps(one.tree).boundPens).not.toBe(readProps(two.tree).boundPens);
        expect(readProps(one.tree).boundPens).toEqual(readProps(two.tree).boundPens);
        const key = {};
        expect(plainProp(key, 'x', 5)).toBe(5);
        expect(plainProp(key, 'x', null)).toBeNull();
        const copy = plainProp(key, 'y', { a: 1 });
        expect(plainProp(key, 'y', { a: 1 })).toBe(copy);
        expect(plainProp(key, 'y', { a: 2 })).toEqual({ a: 2 });
    });
});

test('brushColumns names the brush table\'s columns for the view; none it knows is the default', () => {
    const t = tree({});
    expect(readProps(t.tree).brushColumns).toBeNull();
    t.values.brushColumns = ['ucl', 'Median', 'lcl', 'what'];
    expect(readProps(t.tree).brushColumns).toEqual(['median', 'lcl', 'ucl']);
    t.values.brushColumns = 'median';
    expect(readProps(t.tree).brushColumns).toBeNull();
});
