import { groupPens, penGroup, showGroups } from '../chart/penGroups';

describe('pen groups (the Pens tab and the phone\'s Pens sheet)', () => {
    type Row = { id: string; discrete: boolean; plot: number; plotUnits?: string; condition?: { shown: boolean } };
    const rows: Row[] = [
        { id: 'a', discrete: false, plot: 2, plotUnits: 'bar' },
        { id: 'lane', discrete: true, plot: 0 },
        { id: 'b', discrete: false, plot: 1, plotUnits: 'm³/h, °C' },
        { id: 'off', discrete: false, plot: 0 },
        { id: 'c', discrete: false, plot: 1, plotUnits: 'm³/h, °C' },
        { id: 'run', discrete: false, plot: 0, condition: { shown: true } },
        { id: 'run2', discrete: false, plot: 0, condition: { shown: false } }
    ];

    test('plot by plot from the top, then step lanes, conditions, then hidden pens; in the given order within a group', () => {
        const groups = groupPens(rows, penGroup);
        expect(groups.map((g) => g.group.title)).toEqual(['Plot 1', 'Plot 2', 'Step lanes', 'Conditions', 'Hidden']);
        expect(groups[3].items.map((r) => r.id)).toEqual(['run']);
        expect(groups[4].items.map((r) => r.id)).toEqual(['off', 'run2']);
        expect(groups[0].items.map((r) => r.id)).toEqual(['b', 'c']);
        expect(groups[0].group.units).toBe('m³/h, °C');
        expect(groups[2].group.units).toBe('');
    });

    test('line pens are never headed "Plots"', () => {
        expect(rows.map((r) => penGroup(r).title)).not.toContain('Plots');
    });

    test('headings only when there is more than one plot or group', () => {
        expect(showGroups(1, 1)).toBe(false);
        expect(showGroups(1, 2)).toBe(true);
        expect(showGroups(3, 1)).toBe(true);
    });
});
