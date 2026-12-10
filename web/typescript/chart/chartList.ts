/**
 * The Charts tab's list: how saved charts are grouped (by person, by tag, or not), sorted (by name,
 * most viewed, most starred, least used), filtered (text over title, tags and owner; tag chips, all
 * of those picked), the tag chips themselves, which charts count as unused, and what a chart's
 * opens say. The gateway decides which charts are listed and counts their opens; this only orders
 * and words them. Pure.
 */

import { formatBoxTime } from './format';

/** A chart as the list knows it (the gateway's summary). */
export interface Listed {
    id: string;
    title: string;
    tags: string[];
    owner: string;
    mine: boolean;
    /** How many people starred it: a shared chart only. */
    stars?: number | null;
    /** Opens in the last 30 days, by how many people, and when it was last opened (absent: not counted). */
    opens30?: number;
    viewers30?: number;
    lastOpened?: number | null;
    createdAt?: number;
    updatedAt: number;
}

export type ChartGroup = 'person' | 'tag' | 'none';
export type ListSort = 'name' | 'viewed' | 'starred' | 'leastUsed';

export const GROUPS: ChartGroup[] = ['person', 'tag', 'none'];
export const SORTS: ListSort[] = ['name', 'viewed', 'starred', 'leastUsed'];
export const GROUP_LABEL: Record<ChartGroup, string> = { person: 'Person', tag: 'Tag', none: 'None' };
export const SORT_LABEL: Record<ListSort, string> = { name: 'Name', viewed: 'Most viewed', starred: 'Most starred', leastUsed: 'Least used' };

/** How long a chart goes unopened before the admins' quick filter lists it. */
export const UNUSED_DAYS = 90;
const DAY = 86_400_000;

const byTitle = (a: Listed, b: Listed) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }) || a.id.localeCompare(b.id);
const lower = (s: string) => s.toLocaleLowerCase();

/**
 * The charts in this order: by name; the most opened in 30 days first (then by name); the most
 * starred first; or the least used first (never opened before any that was, those by when they were
 * made, the oldest first; the others by when they were last opened, the oldest first).
 */
export function sortCharts<T extends Listed>(items: T[], sort: ListSort): T[] {
    const out = [...items];
    switch (sort) {
        case 'viewed':
            return out.sort((a, b) => (b.opens30 ?? 0) - (a.opens30 ?? 0) || byTitle(a, b));
        case 'starred':
            return out.sort((a, b) => (b.stars ?? 0) - (a.stars ?? 0) || byTitle(a, b));
        case 'leastUsed':
            return out.sort((a, b) => {
                const la = a.lastOpened ?? null;
                const lb = b.lastOpened ?? null;
                if (la === null && lb !== null) return -1;
                if (lb === null && la !== null) return 1;
                if (la === null && lb === null) return (a.createdAt ?? a.updatedAt) - (b.createdAt ?? b.updatedAt) || byTitle(a, b);
                return (la as number) - (lb as number) || byTitle(a, b);
            });
        default:
            return out.sort(byTitle);
    }
}

/** Whether the typed filter matches the chart's title, one of its tags or its owner (ignoring case). */
export function matchesText(c: Listed, filter: string): boolean {
    const f = lower(filter.trim());
    if (!f) return true;
    return lower(c.title).includes(f) || lower(c.owner).includes(f) || c.tags.some((t) => lower(t).includes(f));
}

/** Whether the chart carries every one of these tags (ignoring case); none picked: every chart. */
export function hasTags(c: Listed, picked: string[]): boolean {
    const own = new Set(c.tags.map(lower));
    return picked.every((t) => own.has(lower(t)));
}

/**
 * Whether a chart counts as unused: made more than `days` ago and not opened since then (opens are
 * counted from the version that counts them on).
 */
export function unused(c: Listed, now: number, days = UNUSED_DAYS): boolean {
    const since = now - days * DAY;
    if ((c.createdAt ?? c.updatedAt) > since) return false;
    return c.lastOpened == null || c.lastOpened < since;
}

/** A tag chip of the filter: the tag, how many listed charts carry it, and whether the configuration offers it. */
export interface TagChip {
    tag: string;
    count: number;
    offered: boolean;
}

/**
 * The filter's tag chips: the configuration's tags first in its order (also one no chart carries yet),
 * then the others by how many charts carry them, the most first, then by name. Two spellings of one
 * tag are one chip, the configuration's spelling or the first seen.
 */
export function tagChips(charts: Listed[], offered: string[]): TagChip[] {
    const chips = new Map<string, TagChip>();
    offered.forEach((t) => { if (!chips.has(lower(t))) chips.set(lower(t), { tag: t, count: 0, offered: true }); });
    charts.forEach((c) => new Set(c.tags.map(lower)).forEach((k) => {
        const chip = chips.get(k);
        if (chip) chip.count++;
        else chips.set(k, { tag: c.tags.find((t) => lower(t) === k)!, count: 1, offered: false });
    }));
    const all = [...chips.values()];
    return [...all.filter((c) => c.offered),
        ...all.filter((c) => !c.offered).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, undefined, { sensitivity: 'base' }))];
}

/** A heading of the list and its charts. */
export interface Section<T extends Listed> {
    key: string;
    title: string;
    /** `mine`: the user's own; `owner`: one person's; `tag`: one tag's; `untagged`; `all`. */
    kind: 'mine' | 'owner' | 'tag' | 'untagged' | 'all';
    charts: T[];
}

/**
 * The list's sections. By person: the user's own charts, then one heading per owner (each owner
 * once, by name), each sorted. By tag: a heading per tag (the configuration's first, in its order,
 * then the others by name), a chart under each of its tags, the untagged last. None: one list.
 * Empty sections are left out, but for the user's own.
 */
export function groupCharts<T extends Listed>(items: T[], group: ChartGroup, sort: ListSort, offered: string[] = []): Section<T>[] {
    if (group === 'none') return [{ key: 'all', title: 'All charts', kind: 'all', charts: sortCharts(items, sort) }];
    if (group === 'person') {
        const owners = new Map<string, { name: string; charts: T[] }>();
        items.filter((c) => !c.mine).forEach((c) => {
            const k = lower(c.owner);
            if (!owners.has(k)) owners.set(k, { name: c.owner, charts: [] });
            owners.get(k)!.charts.push(c);
        });
        return [
            { key: 'mine', title: 'My charts', kind: 'mine', charts: sortCharts(items.filter((c) => c.mine), sort) },
            ...[...owners.entries()].sort(([a], [b]) => a.localeCompare(b))
                .map(([k, o]) => ({ key: `owner:${k}`, title: o.name, kind: 'owner' as const, charts: sortCharts(o.charts, sort) }))
        ];
    }
    const chips = tagChips(items, offered);
    const order = [...chips.filter((c) => c.offered), ...chips.filter((c) => !c.offered)
        .sort((a, b) => a.tag.localeCompare(b.tag, undefined, { sensitivity: 'base' }))];
    const sections: Section<T>[] = order.map((chip) => ({
        key: `tag:${lower(chip.tag)}`, title: chip.tag, kind: 'tag' as const,
        charts: sortCharts(items.filter((c) => c.tags.some((t) => lower(t) === lower(chip.tag))), sort)
    })).filter((s) => s.charts.length > 0);
    const untagged = items.filter((c) => c.tags.length === 0);
    if (untagged.length) sections.push({ key: 'untagged', title: 'Untagged', kind: 'untagged', charts: sortCharts(untagged, sort) });
    return sections;
}

/** "12 opens by 3 people in the last 30 days, last opened Mon 7 Dec 10:12"; null when opens are not counted. */
export function opensText(c: Listed, tz: string, now: number): string | null {
    if (typeof c.opens30 !== 'number') return null;
    const opens = `${c.opens30.toLocaleString('en')} ${c.opens30 === 1 ? 'open' : 'opens'}`;
    const by = c.opens30 > 0 ? ` by ${(c.viewers30 ?? 0).toLocaleString('en')} ${c.viewers30 === 1 ? 'person' : 'people'}` : '';
    const last = c.lastOpened ? `, last opened ${formatBoxTime(c.lastOpened, tz, now)}` : ', not opened in the last 400 days';
    return `${opens}${by} in the last 30 days${last}`;
}

/** The list's choices a browser keeps: how it groups and sorts. */
export interface ListPrefs {
    group: ChartGroup;
    sort: ListSort;
}

export const LIST_PREFS_KEY = 'pcu-chart-list';
export const DEFAULT_PREFS: ListPrefs = { group: 'person', sort: 'name' };

/** The choices as stored (local storage), anything else the defaults. Never throws. */
export function readPrefs(raw: string | null | undefined): ListPrefs {
    try {
        const v = JSON.parse(raw ?? '{}');
        return {
            group: GROUPS.includes(v?.group) ? v.group : DEFAULT_PREFS.group,
            sort: SORTS.includes(v?.sort) ? v.sort : DEFAULT_PREFS.sort
        };
    } catch {
        return DEFAULT_PREFS;
    }
}
