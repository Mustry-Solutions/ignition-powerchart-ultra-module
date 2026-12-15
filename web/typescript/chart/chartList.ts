/**
 * The Charts tab's list: how saved charts are grouped (by person, by tag, or not), sorted (by name,
 * most viewed, most starred, least used), filtered (text over title, tags and owner; tag chips, all
 * of those picked), the tag chips themselves, what the admins' unused chip says, and what a chart's
 * opens say. The gateway decides which charts are listed, which are unused (an admin's clean-up is a
 * read of its own, never a filter of this list) and counts their opens; this only orders and words
 * them. Pure.
 */

import { formatBoxDate, formatBoxMinute, formatBoxSecond, formatBoxTime } from './format';
import { squeeze } from './tagInput';
import { english, Translate } from './translation';

/** A chart as the list knows it (the gateway's summary). */
export interface Listed {
    id: string;
    title: string;
    tags: string[];
    owner: string;
    /** Who owns it, as the gateway's opaque key (charts of one owner share it); absent: by the name. */
    ownerKey?: string;
    /**
     * Who owns it as this user may keep it in the browser (`personKey`: the same over gateway restarts, unlike
     * `ownerKey`): the people the list hides and the groups it shows closed are kept by it. Absent: not kept.
     */
    personKey?: string;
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

/**
 * Why a sort cannot be used now: Most viewed and Least used order by the open counts, which a list that says
 * `usageProblem` does not have (the clean-up chip is disabled for the same reason); Most starred by the star
 * counts, which a list that says `favouritesProblem` does not have (the gateway sends none then). Null when it can.
 */
export function sortUnavailable(sort: ListSort, usageProblem: string | null | undefined,
    favouritesProblem?: string | null): string | null {
    if (usageProblem && (sort === 'viewed' || sort === 'leastUsed')) return `Unavailable: ${usageProblem}`;
    if (favouritesProblem && sort === 'starred') return `Unavailable: ${favouritesProblem}`;
    return null;
}

/** The sort the list uses: the one chosen, or by name while it cannot be used (the choice is kept for later). */
export function sortInUse(sort: ListSort, usageProblem: string | null | undefined,
    favouritesProblem?: string | null): ListSort {
    return sortUnavailable(sort, usageProblem, favouritesProblem) ? 'name' : sort;
}

/** The line under the filters that says why Most starred is disabled; null while it can be used. */
export function starSortWhy(favouritesProblem: string | null | undefined, tr: Translate = english): string | null {
    return favouritesProblem ? tr('Most starred is unavailable: {0}', favouritesProblem) : null;
}

/** How long a chart goes unopened before the admins' clean-up lists it (the gateway's `ChartUsage.UNUSED_DAYS`). */
export const UNUSED_DAYS = 90;
/** How long the gateway keeps a day's opens (its `ChartUsage.KEEP_DAYS`). */
export const KEEP_DAYS = 400;
const DAY = 86_400_000;

/**
 * The orders of names and of ids, made once: `localeCompare` with options makes a collator on every call, which
 * thousands of charts with many tags each feel.
 */
const BY_NAME = new Intl.Collator(undefined, { sensitivity: 'base' }).compare;
const BY_TEXT = new Intl.Collator().compare;
const byTitle = (a: Listed, b: Listed) => BY_NAME(a.title, b.title) || BY_TEXT(a.id, b.id);
const lower = (s: string) => s.toLowerCase();
/** A tag as tags are compared, as the gateway's `ChartTags.key`: its white space squeezed, ignoring case. */
export const tagKey = (t: string) => lower(squeeze(t));

/** Whether `tag` is one of those picked, as tags are compared (`tagKey`). */
export function isPicked(picked: string[], tag: string): boolean {
    const k = tagKey(tag);
    return picked.some((t) => tagKey(t) === k);
}

/** The tags picked once `tag` is picked, or taken off when it is (in any spelling of it, `tagKey`). */
export function togglePicked(picked: string[], tag: string): string[] {
    const k = tagKey(tag);
    return isPicked(picked, tag) ? picked.filter((t) => tagKey(t) !== k) : [...picked, tag];
}

/**
 * The charts in this order: by name; the most opened in 30 days first (then by name); the most
 * starred first; or the least used first (never opened before any that was, those by when they were
 * made, the oldest first; the others by when they were last opened, the oldest first). In the two orders
 * by opens a chart whose counts are not known (`countsUnknown`: saved or shared since the list last had
 * its counts) is neither much nor little used: last, by name.
 */
export function sortCharts<T extends Listed>(items: T[], sort: ListSort): T[] {
    const out = [...items];
    // (The charts with counts in the order asked, those without last by name.)
    const known = (order: (a: T, b: T) => number) => (a: T, b: T) => {
        const ua = countsUnknown(a);
        const ub = countsUnknown(b);
        return ua !== ub ? (ua ? 1 : -1) : ua ? byTitle(a, b) : order(a, b);
    };
    switch (sort) {
        case 'viewed':
            return out.sort(known((a, b) => (b.opens30 ?? 0) - (a.opens30 ?? 0) || byTitle(a, b)));
        case 'starred':
            return out.sort((a, b) => (b.stars ?? 0) - (a.stars ?? 0) || byTitle(a, b));
        case 'leastUsed':
            return out.sort(known((a, b) => {
                const la = a.lastOpened ?? null;
                const lb = b.lastOpened ?? null;
                if (la === null && lb !== null) return -1;
                if (lb === null && la !== null) return 1;
                if (la === null && lb === null) return (a.createdAt ?? a.updatedAt) - (b.createdAt ?? b.updatedAt) || byTitle(a, b);
                return (la as number) - (lb as number) || byTitle(a, b);
            }));
        default:
            return out.sort(byTitle);
    }
}

/** Whether the typed filter matches the chart's title, one of its tags or its owner (ignoring case). */
export function matchesText(c: Listed, filter: string): boolean {
    const f = lower(filter.trim());
    if (!f) return true;
    return lower(c.title).includes(f) || lower(c.owner ?? '').includes(f) || c.tags.some((t) => lower(t).includes(f));
}

/** Whether the chart carries every one of these tags (ignoring case); none picked: every chart. */
export function hasTags(c: Listed, picked: string[]): boolean {
    const own = new Set(c.tags.map(tagKey));
    return picked.every((t) => own.has(tagKey(t)));
}

/**
 * What the gateway's list says of the admins' clean-up, by its own clock (the one its refusal goes by, never
 * this one's): when its table started counting opens, the cut-off a clean-up list read now would use
 * (`unusedSince`: 90 days ago, or the counting start when later), from when it is offered (`unusedFrom`, 30
 * days of counting) and whether it is yet (`ready`).
 */
export interface CleanUpTimes {
    countingSince: number;
    since: number;
    from: number;
    ready: boolean;
}

/** The clean-up's times as a list answer says them, else null (no counting start, or a field missing). */
export function cleanUpOf(r: { countingSince?: unknown; unusedSince?: unknown; unusedFrom?: unknown; cleanUpReady?: unknown }): CleanUpTimes | null {
    const n = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v > 0;
    return n(r.countingSince) && n(r.unusedSince) && n(r.unusedFrom) && typeof r.cleanUpReady === 'boolean'
        ? { countingSince: r.countingSince as number, since: r.unusedSince as number, from: r.unusedFrom as number, ready: r.cleanUpReady }
        : null;
}

/**
 * Whether opens have been counted too short a time for the clean-up, as the gateway's list said; false when
 * it is not known, a list that could not read its counts this time.
 */
export function countingTooYoung(cleanUp: CleanUpTimes | null | undefined): boolean {
    return cleanUp?.ready === false;
}

/**
 * What the admins' unused chip says: "Not opened in 90 days", or while counting is younger than that,
 * "Not opened since <its start>", and its tooltip. Disabled with why when the opens are not counted, and
 * until the gateway says the clean-up is offered ("Available from <date>"). While a clean-up list is
 * shown, `shown` (its answer's cut-off) decides the words, whatever the regular list's counts say.
 */
export function unusedChip(cleanUp: CleanUpTimes | null | undefined, usageProblem: string | null | undefined, tz: string,
    now: number, shown?: CleanUpBasis | null, tr: Translate = english): { label: string; title: string; disabled: boolean } {
    if (shown && typeof shown.since === 'number') {
        // (The clean-up on screen says what it was read for: the cut-off the gateway used, never the list's.)
        return cleanUpWords(shown.since, shown.since === shown.countingSince, tz, now, tr);
    }
    // (The counts of the list failed: the clean-up is read on its own, so only a counting start not known
    // keeps it off.)
    if (!cleanUp) {
        return { label: tr('Not opened in {0} days', UNUSED_DAYS), disabled: true,
            title: usageProblem ? tr('Unavailable: {0}', usageProblem) : tr('Unavailable: the gateway did not say since when it counts opens.') };
    }
    if (!cleanUp.ready) {
        return { label: tr('Not opened in {0} days', UNUSED_DAYS), disabled: true,
            title: tr('Available from {0}: opens are counted since {1}.', formatBoxDate(cleanUp.from, tz, now), formatBoxDate(cleanUp.countingSince, tz, now)) };
    }
    return cleanUpWords(cleanUp.since, cleanUp.since === cleanUp.countingSince, tz, now, tr);
}

/** What a clean-up list answered for: the cut-off the gateway used (`unusedSince`) and its `countingSince`. */
export interface CleanUpBasis {
    since: number | null;
    countingSince: number | null;
}

/** The chip's words for a cut-off `since`: `young` when it is the counting start (counted fewer than 90 days). */
function cleanUpWords(since: number, young: boolean, tz: string, now: number, tr: Translate): { label: string; title: string; disabled: boolean } {
    const when = formatBoxDate(since, tz, now);
    return {
        label: young ? tr('Not opened since {0}', when) : tr('Not opened in {0} days', UNUSED_DAYS),
        title: tr('Charts made before {0} that nobody opened since, least recently opened first: a clean-up list read on the gateway.', when)
            + (young ? ' ' + tr('Opens are counted since {0}.', when) : ''),
        disabled: false
    };
}

/** A tag chip of the filter: the tag, how many listed charts carry it, and whether the configuration offers it. */
export interface TagChip {
    tag: string;
    count: number;
    offered: boolean;
}

/**
 * The filter's tag chips: the configuration's tags first in its order (also one no chart carries yet),
 * then the others by how many charts carry them, the most first, then by name. `charts` are those the
 * other filters leave (the text typed, the clean-up, the tags picked), so a chip counts the charts it
 * would show picked; a chip no such chart carries goes, but for the configuration's and those picked. Two spellings of one
 * tag are one chip, the configuration's spelling or the first seen. A tag picked stays a chip while it
 * is picked, also when no chart carries it any more (count 0), so it can be seen and taken off.
 */
export function tagChips(charts: Listed[], offered: string[], picked: string[] = []): TagChip[] {
    const chips = new Map<string, TagChip>();
    offered.forEach((t) => { if (!chips.has(tagKey(t))) chips.set(tagKey(t), { tag: t, count: 0, offered: true }); });
    charts.forEach((c) => new Set(c.tags.map(tagKey)).forEach((k) => {
        const chip = chips.get(k);
        if (chip) chip.count++;
        else chips.set(k, { tag: c.tags.find((t) => tagKey(t) === k)!, count: 1, offered: false });
    }));
    picked.forEach((t) => { if (!chips.has(tagKey(t))) chips.set(tagKey(t), { tag: t, count: 0, offered: false }); });
    const all = [...chips.values()];
    // (The configuration's own first, in its order, then the others, the most used first; and every tag no
    // chart shown carries after those that some do, so the first chips are of charts there.)
    const ordered = (cs: TagChip[]) => [...cs.filter((c) => c.offered),
        ...cs.filter((c) => !c.offered).sort((a, b) => b.count - a.count || BY_NAME(a.tag, b.tag))];
    return [...ordered(all.filter((c) => c.count > 0)), ...ordered(all.filter((c) => c.count === 0))];
}

/** Tag chips shown before "more": the rest stay a click away. */
export const CHIPS_SHOWN = 12;
/** Tag chips each "more" adds: a configuration with thousands of tags never draws them all at once. */
export const CHIPS_MORE = 50;

/**
 * The chips shown: the first `limit` (`CHIPS_SHOWN` at first, `CHIPS_MORE` more with each "more") and every
 * picked one after them (a picked tag is never hidden); `hidden` how many are left for "more".
 */
export function shownChips(chips: TagChip[], picked: string[], limit = CHIPS_SHOWN): { shown: TagChip[]; hidden: number } {
    if (chips.length <= limit) return { shown: chips, hidden: 0 };
    const on = new Set(picked.map(tagKey));
    const shown = chips.filter((c, i) => i < limit || on.has(tagKey(c.tag)));
    return { shown, hidden: chips.length - shown.length };
}

/**
 * The one button under the tag chips: while some are hidden, "N more" showing the next `CHIPS_MORE` of them
 * (its words say how many it adds, and of how many when more stay hidden); once all show past the first ones,
 * "Fewer", back to `CHIPS_SHOWN`. `expanded` (its `aria-expanded`) whether every chip shows, `limit` the limit
 * a click sets; null when there is nothing to show or put away (the picked ones always show).
 */
export function chipToggle(chips: TagChip[], picked: string[], limit = CHIPS_SHOWN, tr: Translate = english): { label: string; expanded: boolean; limit: number } | null {
    const { hidden } = shownChips(chips, picked, limit);
    if (hidden > 0) {
        const next = Math.min(hidden, CHIPS_MORE);
        const label = next < hidden ? tr('{0} more of {1}', next, hidden.toLocaleString('en')) : tr('{0} more', hidden.toLocaleString('en'));
        return { label, expanded: false, limit: limit + CHIPS_MORE };
    }
    if (limit <= CHIPS_SHOWN || shownChips(chips, picked, CHIPS_SHOWN).hidden === 0) return null;
    return { label: tr('Fewer'), expanded: true, limit: CHIPS_SHOWN };
}

/** A heading of the list and its charts. */
export interface Section<T extends Listed> {
    key: string;
    title: string;
    /** `mine`: the user's own; `owner`: one person's; `tag`: one tag's; `untagged`; `all`. */
    kind: 'mine' | 'owner' | 'tag' | 'untagged' | 'all';
    charts: T[];
    /** An owner's: who it is as the browser keeps people (`Listed.personKey`), when the gateway says. */
    person?: string;
}

/**
 * The list's sections. By person: the user's own charts, then one heading per owner (by the
 * gateway's owner key, so two people of one name stay apart and one person's charts stay together;
 * the heading the name of the owner's chart saved last), by name, each sorted. By tag: a heading per
 * tag (the configuration's first, in its order, then the others by name), a chart under each of its
 * tags, the untagged last, in one pass over the charts. None: one list. Empty sections are left out,
 * but for the user's own.
 */
export function groupCharts<T extends Listed>(items: T[], group: ChartGroup, sort: ListSort, offered: string[] = []): Section<T>[] {
    if (group === 'none') return [{ key: 'all', title: 'All charts', kind: 'all', charts: sortCharts(items, sort) }];
    if (group === 'person') {
        const owners = new Map<string, { name: string; at: number; charts: T[] }>();
        items.filter((c) => !c.mine).forEach((c) => {
            const k = c.ownerKey ?? `name:${lower(c.owner ?? '')}`;
            const o = owners.get(k);
            if (!o) owners.set(k, { name: c.owner, at: c.updatedAt, charts: [c] });
            else {
                o.charts.push(c);
                if (c.updatedAt > o.at) Object.assign(o, { name: c.owner, at: c.updatedAt });
            }
        });
        return [
            { key: 'mine', title: 'My charts', kind: 'mine', charts: sortCharts(items.filter((c) => c.mine), sort) },
            ...[...owners.entries()].sort(([ka, a], [kb, b]) => BY_NAME(a.name, b.name) || BY_TEXT(ka, kb))
                .map(([k, o]) => {
                    const person = o.charts.find((c) => c.personKey)?.personKey;
                    return { key: `owner:${k}`, title: o.name, kind: 'owner' as const, charts: sortCharts(o.charts, sort), ...(person ? { person } : {}) };
                })
        ];
    }
    const byTag = new Map<string, { title: string; offered: boolean; charts: T[] }>();
    offered.forEach((t) => { if (!byTag.has(tagKey(t))) byTag.set(tagKey(t), { title: t, offered: true, charts: [] }); });
    const untagged: T[] = [];
    items.forEach((c) => {
        if (c.tags.length === 0) untagged.push(c);
        new Set(c.tags.map(tagKey)).forEach((k) => {
            const g = byTag.get(k);
            if (g) g.charts.push(c);
            else byTag.set(k, { title: c.tags.find((t) => tagKey(t) === k)!, offered: false, charts: [c] });
        });
    });
    const groups = [...byTag.entries()];
    const order = [...groups.filter(([, g]) => g.offered),
        ...groups.filter(([, g]) => !g.offered).sort(([, a], [, b]) => BY_NAME(a.title, b.title))];
    const sections: Section<T>[] = order.filter(([, g]) => g.charts.length > 0)
        .map(([k, g]) => ({ key: `tag:${k}`, title: g.title, kind: 'tag' as const, charts: sortCharts(g.charts, sort) }));
    if (untagged.length) sections.push({ key: 'untagged', title: 'Untagged', kind: 'untagged', charts: sortCharts(untagged, sort) });
    return sections;
}

/**
 * Rows a group shows at first; `GROUP_STEP` more each "Show more" (grouped by person or tag, and a list of its own);
 * groups shown until "Show more groups".
 */
export const GROUP_ROWS = 20;
export const GROUP_STEP = 200;
export const GROUPS_SHOWN = 30;

/** A group as drawn: its first rows, and how many it holds beyond them. */
export interface ShownSection<T extends Listed> {
    section: Section<T>;
    rows: T[];
    hidden: number;
}

/**
 * The groups drawn of `sections`: the first `groups` of them, each with its first `GROUP_ROWS` rows, or as many as
 * `rows` holds for its key (`moreRows`), so a list of thousands of charts with many tags draws a bounded number of
 * rows, a group asked for more grows by `GROUP_STEP` a click; with how many groups are left out.
 */
export function shownSections<T extends Listed>(sections: Section<T>[], groups: number, rows: Readonly<Record<string, number>>): { sections: ShownSection<T>[]; hiddenGroups: number } {
    const shown = sections.slice(0, Math.max(0, groups)).map((section) => {
        const own = Object.prototype.hasOwnProperty.call(rows, section.key) ? rows[section.key] : GROUP_ROWS;
        const drawn = section.charts.slice(0, Math.max(GROUP_ROWS, own));
        return { section, rows: drawn, hidden: section.charts.length - drawn.length };
    });
    return { sections: shown, hiddenGroups: Math.max(0, sections.length - shown.length) };
}

/** The rows kept per group once "Show more" of `key` was clicked: `GROUP_STEP` more than it draws now. */
export function moreRows(rows: Readonly<Record<string, number>>, key: string): Record<string, number> {
    const now = Object.prototype.hasOwnProperty.call(rows, key) ? rows[key] : GROUP_ROWS;
    return { ...rows, [key]: Math.max(GROUP_ROWS, now) + GROUP_STEP };
}

/** What the "Show more" of a group says: how many it draws next of how many are left ("Show 200 more of 4,980"). */
export function moreRowsText(hidden: number, tr: Translate = english): string {
    return tr('Show {0} more of {1}', Math.min(GROUP_STEP, hidden).toLocaleString('en'), hidden.toLocaleString('en'));
}

/** What "the last 30 days" of the opens counted are: UTC dates, today's included. */
export const RECENT_DAYS_WORDS = 'today and the 29 days before, UTC dates';

/**
 * "12 opens by 3 people in the last 30 days (today and the 29 days before, UTC dates), last opened Mon 7 Dec
 * 10:12", the 30 days as the gateway counts them (`ChartList`, `ChartUsage.RECENT_DAYS`); null when opens are not
 * counted (the list said why). Not opened in the days kept: "not opened since <date>", from when the
 * chart table counts opens or the oldest day kept, whichever is later (`notOpenedSince`).
 */
export function opensText(c: Listed, tz: string, now: number, countingSince?: number | null, tr: Translate = english): string | null {
    if (typeof c.opens30 !== 'number') return null;
    const opens = tr(c.opens30 === 1 ? '{0} open' : '{0} opens', c.opens30.toLocaleString('en'));
    const by = tr(c.viewers30 === 1 ? '{0} person' : '{0} people', (c.viewers30 ?? 0).toLocaleString('en'));
    const last = c.lastOpened ? tr('last opened {0}', formatBoxTime(c.lastOpened, tz, now)) : notOpenedSince(countingSince, tz, now, tr);
    return tr('{0} in the last 30 days ({1}), {2}', c.opens30 > 0 ? tr('{0} by {1}', opens, by) : opens, tr(RECENT_DAYS_WORDS), last);
}

/**
 * Whether a row's open counts are not known: the list could not read them this time (`usageProblem`), or
 * they are being read again and the chart had none shown before (saved or shared meanwhile). Its usage eye
 * stays then, without a number, since a chart's usage is read on its own.
 */
export function countsUnknown(c: Pick<Listed, 'opens30'>): boolean {
    return typeof c.opens30 !== 'number';
}

/**
 * What is known of a chart no open was kept of: "not opened since <date>", from when the chart table
 * started counting opens, or the oldest day the gateway keeps (`KEEP_DAYS`) when that is later; "no open
 * counted" when the counting start is not known (the gateway could not read it), never a day guessed.
 */
export function notOpenedSince(countingSince: number | null | undefined, tz: string, now: number, tr: Translate = english): string {
    const from = knownFrom(countingSince, now);
    return from === null ? tr('no open counted') : tr('not opened since {0}', formatBoxDate(from, tz, now));
}

/**
 * From when the gateway's opens say whether a chart was opened: its counting start, or the oldest day kept
 * when later; null when the counting start is not known.
 */
function knownFrom(countingSince: number | null | undefined, now: number): number | null {
    if (typeof countingSince !== 'number' || !(countingSince > 0)) return null;
    return Math.max(countingSince, now - KEEP_DAYS * DAY);
}

/**
 * What a row of the admins' clean-up list says beside its title: whose it is, when it was last opened
 * ("Never opened since <date>": from when the chart table counts opens, or the oldest day kept when
 * that is later; "No open counted" without a counting start), and when it was last saved.
 */
export function unusedFacts(c: Listed, countingSince: number | null | undefined, tz: string, now: number, tr: Translate = english): string[] {
    const from = knownFrom(countingSince, now);
    const opened = c.lastOpened ? tr('Last opened {0}', formatBoxTime(c.lastOpened, tz, now))
        : from === null ? tr('No open counted') : tr('Never opened since {0}', formatBoxDate(from, tz, now));
    return [c.owner, opened, tr('Last saved {0}', formatBoxTime(c.updatedAt, tz, now))];
}

/** A chart deleted lately (`charts.deleted`), which its owner or an admin may restore for `restoreDays` after. */
export interface DeletedChart {
    id: string;
    title: string;
    tags: string[];
    owner: string;
    mine: boolean;
    /** The revision it was deleted at: a restore names it with `deletedAt`, the deletion the user saw. */
    revision: number;
    deletedAt: number;
    /** Whether the user deleted it. */
    deletedByYou?: boolean;
    /** Who deleted it, told to an admin only (anyone else: an admin did, when it was not them). */
    deletedBy?: string | null;
    /** Deleted before who deleted a chart was kept: whether it was the user is not known. */
    deleterUnknown?: boolean;
    canRestore: boolean;
    /**
     * The browser's own: when, on its monotonic clock, its restore days end, by the gateway's clock as it listed the
     * page (`restoreEndsAt`); none when the gateway said no time.
     */
    restoreEnds?: number;
}

/**
 * Who deleted a chart, in words: "you", the login name an admin is told, else "an admin"; of the
 * user's own chart deleted before who deleted it was kept, "you or an admin".
 */
export function deletedByText(c: DeletedChart, tr: Translate = english): string {
    if (c.deletedByYou) return tr('you');
    if (c.deletedBy) return c.deletedBy;
    return c.deleterUnknown && c.mine ? tr('you or an admin') : tr('an admin');
}

/**
 * What a row of the recently deleted list says beside its title: whose it is (not the user's own),
 * when it was deleted (to the second, as its Restore's name says it, so two deleted within a minute
 * differ) and by whom, and until when it can be restored (`restorableUntil`).
 */
export function deletedFacts(c: DeletedChart, restoreDays: number, tz: string, now: number, tr: Translate = english): string[] {
    return [...(c.mine ? [] : [c.owner]), tr('Deleted {0} by {1}', formatBoxSecond(c.deletedAt, tz, now), deletedByText(c, tr)),
        tr('Restorable until {0}', restorableUntil(c.deletedAt, restoreDays, tz, now))];
}

/**
 * Until when a chart deleted at `deletedAt` can be restored, with its time ("Sun 10 Jan 2027 09:00", the year when it
 * is not this year), and the offset where that time happens twice (`formatBoxMinute`).
 */
export function restorableUntil(deletedAt: number, restoreDays: number, tz: string, now: number): string {
    return formatBoxMinute(restorableEnd(deletedAt, restoreDays), tz, now);
}

/** When a chart deleted at `deletedAt` can no longer be restored, by the browser's clock (the gateway decides). */
export function restorableEnd(deletedAt: number, restoreDays: number): number {
    return deletedAt + restoreDays * 86_400_000;
}

/**
 * When, on the browser's monotonic clock (`performance.now()`), a row's restore days end: what the gateway's clock
 * said was left of them as it put the page together (`now`), counted from when the page came (`arrivedAt`, on that
 * same monotonic clock). The workstation's wall clock plays no part, so one that runs ahead or behind never moves
 * it. Undefined when the gateway said no time (a gateway from before), then nothing is disabled by time.
 */
export function restoreEndsAt(deletedAt: number, restoreDays: number, gatewayNow: unknown, arrivedAt: number): number | undefined {
    if (typeof gatewayNow !== 'number' || !Number.isFinite(gatewayNow)) return undefined;
    return arrivedAt + (restorableEnd(deletedAt, restoreDays) - gatewayNow);
}

/** The rows of a page with when each one's restore days end on the monotonic clock (`restoreEndsAt`). */
export function withRestoreEnds<T extends Pick<DeletedChart, 'deletedAt'>>(items: readonly T[], restoreDays: number,
    gatewayNow: unknown, arrivedAt: number): Array<T & { restoreEnds?: number }> {
    return items.map((c) => ({ ...c, restoreEnds: restoreEndsAt(c.deletedAt, restoreDays, gatewayNow, arrivedAt) }));
}

/**
 * Why a deleted chart's Restore is disabled, said in its row, else ''. Read only here, a user who may not restore it,
 * or its restore days ended: once the monotonic time since its page came (`mono`, `performance.now()`) reaches what
 * the gateway's clock said was left (`restoreEnds`), the panel left open overnight. The workstation's wall clock is
 * not asked, and the gateway stays the judge: a Restore it refuses says why.
 */
export function restoreWhy(c: Pick<DeletedChart, 'canRestore' | 'restoreEnds'>, restoreDays: number, mono: number,
    readOnly?: boolean, tr: Translate = english): string {
    if (readOnly) return tr('Read only here');
    if (!c.canRestore) return tr('Only its owner, while they may save charts, or an admin can restore it');
    if (typeof c.restoreEnds === 'number' && mono >= c.restoreEnds) return tr('Its {0} days ended: it can no longer be restored', restoreDays);
    return '';
}

/**
 * When the rows shown must be drawn again for a Restore to be disabled as its days end: in ms from `mono` (the
 * monotonic clock), at the next row's end (a second after it), at most `max`; null when no row's end is ahead.
 */
export function nextRestoreEnd(items: readonly Pick<DeletedChart, 'restoreEnds'>[], mono: number,
    max = 3_600_000): number | null {
    let next: number | null = null;
    for (const c of items) {
        const end = c.restoreEnds;
        if (typeof end === 'number' && end > mono && (next === null || end < next)) next = end;
    }
    return next === null ? null : Math.min(max, next - mono + 1_000);
}

/** How long Recently deleted, read once, is shown again as it was when it is opened: read again after that. */
export const DELETED_FRESH_MS = 5 * 60_000;

/**
 * Whether Recently deleted, read at `readAt`, is read again as it is opened: never read, or read too long ago (both on
 * the monotonic clock).
 */
export function deletedStale(readAt: number | undefined, now: number): boolean {
    return typeof readAt !== 'number' || now - readAt >= DELETED_FRESH_MS;
}

/**
 * Whether opening Recently deleted reads it again: once it was read too long ago (`deletedStale`), and never while a
 * read of it is on its way, the whole list's (`reading`: the first, or one after a failure) or a page of Show more
 * (`loadingMore`).
 */
export function readsOnOpen(d: { reading?: boolean; loadingMore?: boolean; readAt?: number } | null | undefined,
    mono: number): boolean {
    return !!d && !d.reading && !d.loadingMore && deletedStale(d.readAt, mono);
}

/**
 * The accessible name of a deleted chart's Restore: its title with its owner, tags and when it was deleted (in the
 * chart's zone, to the second, with the offset where that time happens twice, `formatBoxSecond`), so rows of one
 * title, owner and tags are told apart by a screen reader, also two deleted within a minute, and with
 * `restoreDays` until when it can be restored, as its row says it
 * (`Restore Shift report (alice; Line 1, Quality; deleted Fri 11 Dec 07:24:05, restorable until Sun 10 Jan 2027 07:24)`).
 */
export function restoreLabel(c: Pick<DeletedChart, 'title' | 'owner' | 'tags' | 'deletedAt'>, tz: string, now: number,
    restoreDays?: number, tr: Translate = english): string {
    const tags = Array.isArray(c.tags) ? c.tags.filter((t) => typeof t === 'string' && t !== '') : [];
    let when = '';
    if (typeof c.deletedAt === 'number' && Number.isFinite(c.deletedAt) && c.deletedAt > 0) {
        const deleted = formatBoxSecond(c.deletedAt, tz, now);
        when = restoreDays === undefined ? tr('deleted {0}', deleted)
            : tr('deleted {0}, restorable until {1}', deleted, restorableUntil(c.deletedAt, restoreDays, tz, now));
    }
    const about = [c.owner, ...(tags.length > 0 ? [tags.join(', ')] : []), when].filter((x) => !!x).join('; ');
    return about ? tr('Restore {0} ({1})', c.title, about) : tr('Restore {0}', c.title);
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

// ----- people: hidden and collapsed, as this browser keeps them -----

/**
 * The people the list hides and the groups it shows closed (Person grouping), by `Listed.personKey` (never a name;
 * `MINE` for the user's own charts, which can be closed but never hidden).
 */
export interface PeoplePrefs {
    hidden: string[];
    collapsed: string[];
}

/** The user's own group in `PeoplePrefs.collapsed`. */
export const MINE = 'mine';
/** At most this many keys of each kind are kept: a bound on storage, never reached by hand. */
export const MAX_PEOPLE_KEPT = 2000;
export const NO_PEOPLE: PeoplePrefs = { hidden: [], collapsed: [] };

/**
 * Where this browser keeps `PeoplePrefs`: one place per configuration (its name ignoring case, as the gateway
 * finds it) and per signed-in user (identity provider and username); every anonymous session of the browser one.
 */
export function peopleStorageKey(config: string, user: { authenticated: boolean; source?: string; userName?: string } | null): string {
    const who = user?.authenticated && user.userName
        ? `u:${encodeURIComponent(user.source ?? '')}/${encodeURIComponent(user.userName)}` : 'anonymous';
    return `pcu.people.v1:${encodeURIComponent(config.toLowerCase())}:${who}`;
}

/** What `peopleStorageKey` holds, read leniently: anything else is none hidden or closed. */
export function readPeople(raw: string | null | undefined): PeoplePrefs {
    if (!raw) return NO_PEOPLE;
    let v: unknown;
    try {
        v = JSON.parse(raw);
    } catch {
        return NO_PEOPLE;
    }
    const keys = (x: unknown) => Array.isArray(x)
        ? [...new Set(x.filter((k): k is string => typeof k === 'string' && k.length > 0 && k.length <= 64))].slice(0, MAX_PEOPLE_KEPT) : [];
    const o = (v && typeof v === 'object' ? v : {}) as { hidden?: unknown; collapsed?: unknown };
    return { hidden: keys(o.hidden).filter((k) => k !== MINE), collapsed: keys(o.collapsed) };
}

/** `PeoplePrefs` as `readPeople` reads them back. */
export function writePeople(p: PeoplePrefs): string {
    return JSON.stringify({ hidden: p.hidden, collapsed: p.collapsed });
}

/** The prefs with `person` hidden (`on`) or shown again; the same object when nothing changes. */
export function hidePerson(p: PeoplePrefs, person: string, on: boolean): PeoplePrefs {
    if (person === MINE || p.hidden.includes(person) === on) return p;
    return { ...p, hidden: on ? [...p.hidden, person] : p.hidden.filter((k) => k !== person) };
}

/** The prefs with the group `key` (`MINE` or a person) closed (`on`) or open; the same object when nothing changes. */
export function collapseGroup(p: PeoplePrefs, key: string, on: boolean): PeoplePrefs {
    if (p.collapsed.includes(key) === on) return p;
    return { ...p, collapsed: on ? [...p.collapsed, key] : p.collapsed.filter((k) => k !== key) };
}

/**
 * The prefs without the people no chart of the whole list (`all`, unfiltered) is of any more; the same object
 * when none goes. Only from a list the gateway sent whole: a cut one (`truncated`) may leave a person out.
 */
export function prunePeople(p: PeoplePrefs, all: readonly Listed[]): PeoplePrefs {
    const present = new Set<string>();
    all.forEach((c) => { if (c.personKey) present.add(c.personKey); });
    const hidden = p.hidden.filter((k) => present.has(k));
    const collapsed = p.collapsed.filter((k) => k === MINE || present.has(k));
    return hidden.length === p.hidden.length && collapsed.length === p.collapsed.length ? p : { hidden, collapsed };
}

/** Whether the chart is of a person the list hides (never the user's own). */
export function isHiddenChart(c: Listed, hidden: ReadonlySet<string>): boolean {
    return !c.mine && !!c.personKey && hidden.has(c.personKey);
}

/**
 * The charts the tag chips count: those the list shows (a hidden person's left out), and the favourites the list
 * does not show, as Favourites always shows them (a hidden person's starred chart too), each once.
 */
export function chipCharts<T extends Listed>(list: readonly T[], favourites: readonly T[], hidden: ReadonlySet<string>): T[] {
    const shown = list.filter((c) => !isHiddenChart(c, hidden));
    const ids = new Set(shown.map((c) => c.id));
    return [...shown, ...favourites.filter((c) => !ids.has(c.id))];
}

/**
 * The Person grouping's sections split by whether their person is hidden: `shown` (the user's own always) and
 * `hidden`; with how many charts of the hidden people match (`hiddenMatches`, the charts in `hidden`).
 */
export function splitPeople<T extends Listed>(sections: Section<T>[], hidden: ReadonlySet<string>): { shown: Section<T>[]; hidden: Section<T>[]; hiddenMatches: number } {
    const shown: Section<T>[] = [];
    const out: Section<T>[] = [];
    sections.forEach((s) => (s.kind === 'owner' && s.person && hidden.has(s.person) ? out : shown).push(s));
    return { shown, hidden: out, hiddenMatches: out.reduce((n, s) => n + s.charts.length, 0) };
}

/**
 * How many charts each group of the Person grouping holds unfiltered, by its section key (`mine`, `owner:<key>`),
 * so a filtered heading can say "1 of 2" (`groupCount`).
 */
export function groupTotals(all: readonly Listed[]): Map<string, number> {
    const totals = new Map<string, number>();
    all.forEach((c) => {
        const k = c.mine ? 'mine' : `owner:${c.ownerKey ?? `name:${lower(c.owner ?? '')}`}`;
        totals.set(k, (totals.get(k) ?? 0) + 1);
    });
    return totals;
}

/** What a group's heading counts: its charts, "1 of 2" while a filter leaves some out. */
export function groupCount(shown: number, total: number | undefined, tr: Translate = english): string {
    return typeof total === 'number' && total > shown ? tr('{0} of {1}', shown.toLocaleString('en'), total.toLocaleString('en')) : shown.toLocaleString('en');
}

/** The Hidden people disclosure's words: "Hidden people (2)", and while filtering " · 3 match". */
export function hiddenPeopleText(people: number, matches: number, filtering: boolean, tr: Translate = english): string {
    const label = tr('Hidden people ({0})', people.toLocaleString('en'));
    return filtering ? label + ' · ' + tr('{0} match', matches.toLocaleString('en')) : label;
}

/**
 * How many of a row's tags fit on its one line in `room` pixels (`width`: a tag's text), the rest said as "+n"
 * (`more`: its width for n): all when they fit, else as many as leave room for the "+n", at least one.
 */
export function fitTags(tags: readonly string[], room: number, width: (t: string) => number, more: (n: number) => number): number {
    const CHIP = 16;
    const GAP = 3;
    const w = tags.map((t) => width(t) + CHIP + GAP);
    if (w.reduce((a, b) => a + b, 0) <= room) return tags.length;
    let used = 0;
    let n = 0;
    while (n < tags.length && used + w[n] + more(tags.length - n - 1) + GAP <= room) used += w[n++];
    return Math.max(1, n);
}

/** A row's opens on its meta line: "6 opens", "1 open"; none at 0 or when not counted. */
export function opensWords(c: Pick<Listed, 'opens30'>, tr: Translate = english): string | null {
    const n = c.opens30;
    return typeof n === 'number' && n > 0 ? tr(n === 1 ? '{0} open' : '{0} opens', n.toLocaleString('en')) : null;
}
