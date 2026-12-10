import {
    groupCharts, hasTags, Listed, matchesText, opensText, readPrefs, sortCharts, tagChips, unused, UNUSED_DAYS
} from '../chart/chartList';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 10, 12);
const chart = (id: string, over: Partial<Listed> = {}): Listed =>
    ({ id, title: id, tags: [], owner: 'alice', mine: false, updatedAt: NOW - 200 * DAY, createdAt: NOW - 200 * DAY, ...over });

describe('chartList', () => {
    it('groups by person: the user\'s own first, then each owner once, whatever the spelling', () => {
        const list = [chart('a', { mine: true, owner: 'me' }), chart('b', { owner: 'bob' }), chart('c', { owner: 'carol' }),
            chart('d', { owner: 'Bob' }), chart('e', { owner: 'bob' })];
        const s = groupCharts(list, 'person', 'name');
        expect(s.map((x) => [x.kind, x.title, x.charts.map((c) => c.id)])).toEqual([
            ['mine', 'My charts', ['a']], ['owner', 'bob', ['b', 'd', 'e']], ['owner', 'carol', ['c']]]);
    });

    it('keeps the user\'s own section when it is empty', () => {
        expect(groupCharts([chart('b')], 'person', 'name').map((x) => x.kind)).toEqual(['mine', 'owner']);
    });

    it('groups by tag: the configuration\'s tags first in its order, a chart under each tag, the untagged last', () => {
        const list = [chart('a', { tags: ['Zone', 'Kiln'] }), chart('b', { tags: ['kiln'] }), chart('c'), chart('d', { tags: ['Alpha'] })];
        const s = groupCharts(list, 'tag', 'name', ['Kiln', 'Unused']);
        expect(s.map((x) => [x.title, x.charts.map((c) => c.id)])).toEqual([
            ['Kiln', ['a', 'b']], ['Alpha', ['d']], ['Zone', ['a']], ['Untagged', ['c']]]);
    });

    it('lists everything in one section without grouping', () => {
        const s = groupCharts([chart('b'), chart('a', { mine: true })], 'none', 'name');
        expect(s).toHaveLength(1);
        expect(s[0].charts.map((c) => c.id)).toEqual(['a', 'b']);
    });

    it('sorts by name, most viewed, most starred and least used', () => {
        const list = [
            chart('b', { opens30: 5, stars: 1, lastOpened: NOW - 2 * DAY }),
            chart('a', { opens30: 5, stars: 3, lastOpened: NOW - 50 * DAY }),
            chart('c', { opens30: 9, lastOpened: null, createdAt: NOW - 100 * DAY }),
            chart('d', { opens30: 0, lastOpened: null, createdAt: NOW - 300 * DAY })
        ];
        const ids = (s: Parameters<typeof sortCharts>[1]) => sortCharts(list, s).map((c) => c.id);
        expect(ids('name')).toEqual(['a', 'b', 'c', 'd']);
        expect(ids('viewed')).toEqual(['c', 'a', 'b', 'd']);
        expect(ids('starred')).toEqual(['a', 'b', 'c', 'd']);
        // (Never opened first, the oldest made first; then by when they were last opened.)
        expect(ids('leastUsed')).toEqual(['d', 'c', 'a', 'b']);
    });

    it('filters by text over title, tags and owner', () => {
        const c = chart('x', { title: 'Kiln 3 temperatures', tags: ['Energy'], owner: 'carol' });
        expect(matchesText(c, '  kiln ')).toBe(true);
        expect(matchesText(c, 'ENER')).toBe(true);
        expect(matchesText(c, 'caro')).toBe(true);
        expect(matchesText(c, 'bob')).toBe(false);
        expect(matchesText(c, '')).toBe(true);
    });

    it('filters on several tags at once: a chart must carry them all', () => {
        const c = chart('x', { tags: ['Kiln', 'Energy'] });
        expect(hasTags(c, [])).toBe(true);
        expect(hasTags(c, ['kiln'])).toBe(true);
        expect(hasTags(c, ['Kiln', 'energy'])).toBe(true);
        expect(hasTags(c, ['Kiln', 'Quality'])).toBe(false);
    });

    it('offers the configuration\'s tags first, then the others by how many charts carry them', () => {
        const list = [chart('a', { tags: ['b-tag', 'Kiln'] }), chart('b', { tags: ['B-Tag'] }), chart('c', { tags: ['a-tag'] })];
        expect(tagChips(list, ['Shift', 'kiln'])).toEqual([
            { tag: 'Shift', count: 0, offered: true }, { tag: 'kiln', count: 1, offered: true },
            { tag: 'b-tag', count: 2, offered: false }, { tag: 'a-tag', count: 1, offered: false }]);
    });

    it('counts a chart unused once made more than 90 days ago and not opened since', () => {
        expect(UNUSED_DAYS).toBe(90);
        expect(unused(chart('a', { lastOpened: null }), NOW)).toBe(true);
        expect(unused(chart('a', { lastOpened: NOW - 91 * DAY }), NOW)).toBe(true);
        expect(unused(chart('a', { lastOpened: NOW - 10 * DAY }), NOW)).toBe(false);
        expect(unused(chart('a', { lastOpened: null, createdAt: NOW - 10 * DAY }), NOW)).toBe(false);
    });

    it('says how often a chart was opened', () => {
        expect(opensText(chart('a'), 'UTC', NOW)).toBeNull();
        expect(opensText(chart('a', { opens30: 0, lastOpened: null }), 'UTC', NOW))
            .toBe('0 opens in the last 30 days, not opened in the last 400 days');
        expect(opensText(chart('a', { opens30: 1, viewers30: 1, lastOpened: NOW - 3_600_000 }), 'UTC', NOW))
            .toMatch(/^1 open by 1 person in the last 30 days, last opened .+11:00/);
        expect(opensText(chart('a', { opens30: 12, viewers30: 3, lastOpened: NOW }), 'UTC', NOW)).toMatch(/^12 opens by 3 people/);
    });

    it('reads the kept choices, anything else as the defaults', () => {
        expect(readPrefs(null)).toEqual({ group: 'person', sort: 'name' });
        expect(readPrefs('{"group":"tag","sort":"viewed"}')).toEqual({ group: 'tag', sort: 'viewed' });
        expect(readPrefs('{"group":"folder","sort":"stars"}')).toEqual({ group: 'person', sort: 'name' });
        expect(readPrefs('not json')).toEqual({ group: 'person', sort: 'name' });
    });
});
