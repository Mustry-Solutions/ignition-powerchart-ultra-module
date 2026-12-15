/**
 * The groups pens are listed in, the same in the Pens tab and in the phone's Pens sheet: the plot
 * a pen is drawn in (top first), then the step lanes, then the conditions, then the hidden pens. Pure.
 */

export interface PenGroup {
    key: string;
    /** "Plot 2", "Step lanes", "Conditions", "Hidden". */
    title: string;
    /** A plot's units, said after its title. */
    units: string;
    /** Place of the group in the list. */
    order: number;
}

/**
 * A pen's group: `plot` is the plot it is drawn in (1 = top), 0 for a step lane, a condition or a
 * hidden pen; a condition shown is drawn in its own lane at the top.
 */
export function penGroup(p: { discrete: boolean; plot: number; plotUnits?: string; condition?: { shown: boolean } }): PenGroup {
    if (p.condition) return p.condition.shown ? { key: 'conditions', title: 'Conditions', units: '', order: 1500 } : { key: 'hidden', title: 'Hidden', units: '', order: 2000 };
    if (p.discrete) return { key: 'lanes', title: 'Step lanes', units: '', order: 1000 };
    if (!p.plot) return { key: 'hidden', title: 'Hidden', units: '', order: 2000 };
    return { key: `plot${p.plot}`, title: `Plot ${p.plot}`, units: p.plotUnits ?? '', order: p.plot };
}

/** The items group by group, in the groups' order; within a group, in the order given. */
export function groupPens<T>(items: T[], groupOf: (item: T) => PenGroup): Array<{ group: PenGroup; items: T[] }> {
    const out: Array<{ group: PenGroup; items: T[] }> = [];
    for (const item of items) {
        const g = groupOf(item);
        let entry = out.find((x) => x.group.key === g.key);
        if (!entry) {
            entry = { group: g, items: [] };
            out.push(entry);
        }
        entry.items.push(item);
    }
    return out.sort((a, b) => a.group.order - b.group.order);
}

/** Headings are worth showing with more than one plot, or more than one group. */
export function showGroups(plotCount: number, groupCount: number): boolean {
    return plotCount > 1 || groupCount > 1;
}
