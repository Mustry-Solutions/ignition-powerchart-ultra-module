import {
    CHIPS_MORE, CHIPS_SHOWN, deletedFacts, DELETED_FRESH_MS, deletedStale, nextRestoreEnd, readsOnOpen, restorableUntil, restoreLabel, restoreWhy, withRestoreEnds, GROUP_ROWS, GROUP_STEP, groupCharts, moreRows, moreRowsText, GROUPS_SHOWN, shownSections, sortInUse, sortUnavailable, starSortWhy, hasTags, isPicked, Listed, matchesText, notOpenedSince, opensText, readPrefs, shownChips, chipToggle, sortCharts, tagChips, togglePicked,
    unusedChip, unusedFacts, UNUSED_DAYS, cleanUpOf, countingTooYoung, countsUnknown, type CleanUpTimes,
    chipCharts, collapseGroup, fitTags, groupCount, groupTotals, hiddenPeopleText, hidePerson, isHiddenChart, MINE, NO_PEOPLE, opensWords,
    peopleStorageKey, prunePeople, readPeople, splitPeople, writePeople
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

    it('groups by the gateway\'s owner key, headed by the name of the owner\'s chart saved last', () => {
        // (Two people called Sam stay apart; one person renamed shows the newest name.)
        const list = [chart('a', { owner: 'Sam', ownerKey: 'k1', updatedAt: NOW - 3 * DAY }),
            chart('b', { owner: 'Sam', ownerKey: 'k2' }),
            chart('c', { owner: 'Sam Peeters', ownerKey: 'k1', updatedAt: NOW - DAY })];
        const s = groupCharts(list, 'person', 'name').filter((x) => x.kind === 'owner');
        expect(s.map((x) => [x.key, x.title, x.charts.map((c) => c.id)])).toEqual([
            ['owner:k2', 'Sam', ['b']], ['owner:k1', 'Sam Peeters', ['a', 'c']]]);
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
        // (Most starred first, then by title ignoring case; a chart without stars counts as none.)
        expect(sortCharts([chart('x', { title: 'beta', stars: 1 }), chart('y', { title: 'Alpha', stars: 1 }),
            chart('z', { title: 'gamma', stars: 5 }), chart('w', { title: 'delta', stars: null })], 'starred').map((c) => c.id))
            .toEqual(['z', 'y', 'x', 'w']);
        // (Never opened first, the oldest made first; then by when they were last opened.)
        expect(ids('leastUsed')).toEqual(['d', 'c', 'a', 'b']);
    });

    it('sorts a chart whose counts are not known last in both orders by opens, by name', () => {
        // (Saved or shared since the list last had its counts: neither much nor little used.)
        const list = [
            chart('Zeta'),
            chart('b', { opens30: 5, lastOpened: NOW - 2 * DAY }),
            chart('Alpha'),
            chart('d', { opens30: 0, lastOpened: null }),
            chart('c', { opens30: 9, lastOpened: NOW - 50 * DAY })
        ];
        const ids = (s: Parameters<typeof sortCharts>[1]) => sortCharts(list, s).map((c) => c.id);
        expect(ids('viewed')).toEqual(['c', 'b', 'd', 'Alpha', 'Zeta']);
        expect(ids('leastUsed')).toEqual(['d', 'c', 'b', 'Alpha', 'Zeta']);
        // (By name and by stars it is one chart like any other.)
        expect(ids('name')).toEqual(['Alpha', 'b', 'c', 'd', 'Zeta']);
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
            { tag: 'kiln', count: 1, offered: true }, { tag: 'b-tag', count: 2, offered: false },
            { tag: 'a-tag', count: 1, offered: false }, { tag: 'Shift', count: 0, offered: true }]);
        // (A tag no chart shown carries comes after every tag in use, so it never crowds them behind "more".)
    });

    it('keeps a picked tag as a chip while it is picked, also once no chart carries it', () => {
        const chips = tagChips([chart('a', { tags: ['Kiln'] })], [], ['Gone', 'kiln']);
        expect(chips).toEqual([{ tag: 'Kiln', count: 1, offered: false }, { tag: 'Gone', count: 0, offered: false }]);
    });

    it('compares the tags picked as tags are compared: white space squeezed, ignoring case', () => {
        expect(isPicked(['Line\u00a01'], ' line  1')).toBe(true);
        expect(togglePicked(['Line 1'], 'LINE\u00a01')).toEqual([]);
        expect(togglePicked(['Line 1'], 'Kiln')).toEqual(['Line 1', 'Kiln']);
        const chips = Array.from({ length: CHIPS_SHOWN + 2 }, (_, i) => ({ tag: `Area ${i}`, count: 1, offered: false }));
        expect(shownChips(chips, ['area\u00a0' + (CHIPS_SHOWN + 1)]).shown.map((c) => c.tag))
            .toContain(`Area ${CHIPS_SHOWN + 1}`);
    });

    it('shows the first chips and every picked one, the rest behind "more"', () => {
        const chips = Array.from({ length: 20 }, (_, i) => ({ tag: `T${i}`, count: 20 - i, offered: false }));
        expect(CHIPS_SHOWN).toBe(12);
        const few = shownChips(chips, ['t18']);
        expect(few.shown.map((c) => c.tag)).toEqual([...chips.slice(0, 12).map((c) => c.tag), 'T18']);
        expect(few.hidden).toBe(7);
        expect(shownChips(chips, [], 20)).toEqual({ shown: chips, hidden: 0 });
        expect(shownChips(chips.slice(0, 5), []).hidden).toBe(0);
    });

    it('shows and puts away the rest with one button that says whether they are shown', () => {
        const chips = Array.from({ length: 20 }, (_, i) => ({ tag: `T${i}`, count: 20 - i, offered: false }));
        expect(chipToggle(chips, ['t18'])).toEqual({ label: '7 more', expanded: false, limit: CHIPS_SHOWN + CHIPS_MORE });
        expect(chipToggle(chips, ['t18'], CHIPS_SHOWN + CHIPS_MORE)).toEqual({ label: 'Fewer', expanded: true, limit: CHIPS_SHOWN });
        // Nothing behind it: no button, shown or not.
        expect(chipToggle(chips.slice(0, 5), [])).toBeNull();
        expect(chipToggle(chips.slice(0, 5), [], CHIPS_SHOWN + CHIPS_MORE)).toBeNull();
        // (Every chip past the first ones picked: none left to show.)
        expect(chipToggle(chips.slice(0, 14), ['T12', 'T13'], CHIPS_SHOWN + CHIPS_MORE)).toBeNull();
    });

    it('draws a bounded number of chips however many tags there are, each "more" adding a batch', () => {
        const chips = Array.from({ length: 5_000 }, (_, i) => ({ tag: `T${i}`, count: 1, offered: false }));
        const picked = ['T4999', 'T3000'];
        let limit = CHIPS_SHOWN;
        const first = shownChips(chips, picked, limit);
        expect(first.shown.length).toBe(CHIPS_SHOWN + picked.length);
        expect(first.shown.map((c) => c.tag)).toEqual(expect.arrayContaining(['T4999', 'T3000']));
        const button = chipToggle(chips, picked, limit);
        expect(button).toEqual({ label: `${CHIPS_MORE} more of ${(5_000 - CHIPS_SHOWN - 2).toLocaleString('en')}`, expanded: false, limit: CHIPS_SHOWN + CHIPS_MORE });
        limit = button!.limit;
        const second = shownChips(chips, picked, limit);
        expect(second.shown.length).toBe(CHIPS_SHOWN + CHIPS_MORE + picked.length);
        expect(second.shown.map((c) => c.tag)).toEqual(expect.arrayContaining(['T4999', 'T3000']));
        // Click after click until every chip shows, never more than a batch at a time.
        let clicks = 1;
        for (let b = chipToggle(chips, picked, limit); b && !b.expanded; b = chipToggle(chips, picked, limit)) {
            const before = shownChips(chips, picked, limit).shown.length;
            limit = b.limit;
            expect(shownChips(chips, picked, limit).shown.length - before).toBeLessThanOrEqual(CHIPS_MORE);
            clicks++;
        }
        expect(clicks).toBe(Math.ceil((5_000 - CHIPS_SHOWN) / CHIPS_MORE));
        expect(chipToggle(chips, picked, limit)).toEqual({ label: 'Fewer', expanded: true, limit: CHIPS_SHOWN });
    });

    // (What the gateway's list says of the clean-up by its clock, here the gateway's clock at `at`.)
    const said = (countingSince: number, at = NOW): CleanUpTimes => ({ countingSince, since: Math.max(countingSince, at - 90 * DAY),
        from: countingSince + 30 * DAY, ready: at >= countingSince + 30 * DAY });

    it('judges unused charts by the cut-off the gateway says: 90 days ago, or from when counting started when later', () => {
        expect(UNUSED_DAYS).toBe(90);
        expect(unusedChip(said(NOW - 400 * DAY), null, 'UTC', NOW)).toMatchObject({ label: 'Not opened in 90 days', disabled: false });
        expect(unusedChip(said(NOW - 40 * DAY), null, 'UTC', NOW)).toMatchObject({ label: 'Not opened since Sat 31 Oct', disabled: false });
        // Without counted opens no chart is called unused: the chip says why and does nothing.
        expect(unusedChip(null, 'Usage counts are unavailable: no table', 'UTC', NOW))
            .toEqual({ label: 'Not opened in 90 days', title: 'Unavailable: Usage counts are unavailable: no table', disabled: true });
        // (The counts failed, but the gateway said since when it counts: the clean-up is read on its own.)
        expect(unusedChip(said(NOW - 400 * DAY), 'Usage counts are unavailable: busy', 'UTC', NOW).disabled).toBe(false);
        expect(unusedChip(null, null, 'UTC', NOW).disabled).toBe(true);
    });

    it('reads the clean-up\'s times from a list answer, all of them or none', () => {
        expect(cleanUpOf({ countingSince: 5, unusedSince: 6, unusedFrom: 7, cleanUpReady: false }))
            .toEqual({ countingSince: 5, since: 6, from: 7, ready: false });
        expect(cleanUpOf({ countingSince: 5, unusedSince: 6, unusedFrom: 7 })).toBeNull();
        expect(cleanUpOf({ unusedSince: 6, unusedFrom: 7, cleanUpReady: true })).toBeNull();
        expect(cleanUpOf({})).toBeNull();
    });

    it('says the cut-off the clean-up on screen was read for, whatever the list\'s counts say', () => {
        // (The list's counts failed this time, or say another start: the clean-up's own answer decides.)
        const shown = { since: NOW - 40 * DAY, countingSince: NOW - 40 * DAY };
        expect(unusedChip(null, 'Usage counts are unavailable: busy', 'UTC', NOW, shown))
            .toMatchObject({ label: 'Not opened since Sat 31 Oct', disabled: false });
        expect(unusedChip(said(NOW - 400 * DAY), null, 'UTC', NOW, shown).label).toBe('Not opened since Sat 31 Oct');
        expect(unusedChip(said(NOW - 40 * DAY), null, 'UTC', NOW, { since: NOW - 90 * DAY, countingSince: NOW - 400 * DAY }).label)
            .toBe('Not opened in 90 days');
        // (Not answered yet: the list's words.)
        expect(unusedChip(said(NOW - 400 * DAY), null, 'UTC', NOW, { since: null, countingSince: null }).label).toBe('Not opened in 90 days');
    });

    it('offers the clean-up only once the gateway says opens have been counted 30 days, saying from when before', () => {
        expect(unusedChip(said(NOW - 10 * DAY), null, 'UTC', NOW)).toEqual({ label: 'Not opened in 90 days', disabled: true,
            title: 'Available from Wed 30 Dec: opens are counted since Mon 30 Nov.' });
        expect(unusedChip(said(NOW - 30 * DAY), null, 'UTC', NOW)).toMatchObject({ label: 'Not opened since Tue 10 Nov', disabled: false });
        expect(unusedChip(said(NOW - 30 * DAY + 1), null, 'UTC', NOW).disabled).toBe(true);
        expect(countingTooYoung(said(NOW - 30 * DAY + 1))).toBe(true);
        expect(countingTooYoung(said(NOW - 30 * DAY))).toBe(false);
        expect(countingTooYoung(null)).toBe(false);
    });

    it('keeps a row\'s usage eye while its counts are not known', () => {
        // (The list's read of them failed or is busy, or they are read again while the chart had none shown.)
        expect(countsUnknown(chart('a'))).toBe(true);
        expect(countsUnknown(chart('a', { opens30: 0 }))).toBe(false);
        expect(countsUnknown(chart('a', { opens30: 4 }))).toBe(false);
    });

    it('goes by the gateway\'s word, never this workstation\'s clock', () => {
        // (This clock two days ahead of the gateway's, which says not yet: not offered.)
        const notYet = said(NOW - 29 * DAY);
        expect(unusedChip(notYet, null, 'UTC', NOW + 2 * DAY).disabled).toBe(true);
        expect(countingTooYoung(notYet)).toBe(true);
        // (This clock two days behind, the gateway's says it is: offered.)
        const ready = said(NOW - 30 * DAY);
        expect(unusedChip(ready, null, 'UTC', NOW - 2 * DAY).disabled).toBe(false);
        expect(countingTooYoung(ready)).toBe(false);
    });

    it('compares tags and owners by their letters alone, whatever the browser\'s language', () => {
        // (As the gateway's Locale.ROOT: a dotted capital I is not an i in every language.)
        const spy = jest.spyOn(String.prototype, 'toLocaleLowerCase').mockImplementation(function (this: string) {
            return this.replace(/I/g, 'ı').toLowerCase();
        });
        try {
            expect(hasTags(chart('a', { tags: ['KILN'] }), ['kiln'])).toBe(true);
            expect(matchesText(chart('a', { title: 'MIXING' }), 'mixing')).toBe(true);
        } finally {
            spy.mockRestore();
        }
    });

    it('says how often a chart was opened', () => {
        expect(opensText(chart('a'), 'UTC', NOW)).toBeNull();
        // (Not opened: since counting started, or the oldest day kept.)
        expect(opensText(chart('a', { opens30: 0, lastOpened: null }), 'UTC', NOW, NOW - 20 * DAY))
            .toBe('0 opens in the last 30 days (today and the 29 days before, UTC dates), not opened since Fri 20 Nov');
        expect(notOpenedSince(NOW - 900 * DAY, 'UTC', NOW)).toBe('not opened since Wed 5 Nov 2025');
        // (The counting start not known, the gateway could not read it: no day guessed.)
        expect(notOpenedSince(undefined, 'UTC', NOW)).toBe('no open counted');
        expect(notOpenedSince(null, 'UTC', NOW)).toBe('no open counted');
        expect(opensText(chart('a', { opens30: 0, lastOpened: null }), 'UTC', NOW))
            .toBe('0 opens in the last 30 days (today and the 29 days before, UTC dates), no open counted');
        expect(opensText(chart('a', { opens30: 1, viewers30: 1, lastOpened: NOW - 3_600_000 }), 'UTC', NOW))
            .toMatch(/^1 open by 1 person in the last 30 days \(today and the 29 days before, UTC dates\), last opened .+11:00/);
        expect(opensText(chart('a', { opens30: 12, viewers30: 3, lastOpened: NOW }), 'UTC', NOW)).toMatch(/^12 opens by 3 people/);
    });

    it('reads the kept choices, anything else as the defaults', () => {
        expect(readPrefs(null)).toEqual({ group: 'person', sort: 'name' });
        expect(readPrefs('{"group":"tag","sort":"viewed"}')).toEqual({ group: 'tag', sort: 'viewed' });
        expect(readPrefs('{"group":"folder","sort":"stars"}')).toEqual({ group: 'person', sort: 'name' });
        expect(readPrefs('not json')).toEqual({ group: 'person', sort: 'name' });
    });
    it('counts each tag chip within what the other filters leave, keeping the configuration\'s and the picked ones', () => {
        const all = [chart('a', { title: 'Kiln', tags: ['Line 1', 'Energy'] }), chart('b', { title: 'Kiln 2', tags: ['Line 1'] }),
            chart('c', { title: 'Boiler', tags: ['Line 1', 'Energy', 'Water'] })];
        const picked = ['Energy'];
        const shown = all.filter((c) => matchesText(c, 'kiln') && hasTags(c, picked));
        expect(tagChips(shown, ['Quality'], picked)).toEqual([
            { tag: 'Energy', count: 1, offered: false },
            { tag: 'Line 1', count: 1, offered: false },
            { tag: 'Quality', count: 0, offered: true }
        ]);
    });

    it('takes a tag with other white space for the same tag, as the gateway does', () => {
        const a = chart('a', { tags: ['Line  1'] });
        const b = chart('b', { tags: ['Line\u00a01'] });
        expect(hasTags(a, ['line 1'])).toBe(true);
        expect(tagChips([a, b], [], []).map((c) => [c.tag, c.count])).toEqual([['Line  1', 2]]);
    });

    it('says of a recently deleted row whose it is, when and by whom it was deleted, and until when it can be restored', () => {
        const row = { id: 'a', title: 'A', tags: [], owner: 'Bob', mine: false, revision: 3, deletedAt: NOW - 2 * DAY, deletedBy: 'root',
            canRestore: true };
        // (An admin is told who; the owner is told "you" for their own delete and "an admin" for anyone else's.)
        // (When to the second, until when with its time.)
        expect(deletedFacts(row, 30, 'UTC', NOW)).toEqual(['Bob', 'Deleted Tue 8 Dec 12:00:00 by root',
            'Restorable until Thu 7 Jan 2027 12:00']);
        expect(deletedFacts({ ...row, deletedAt: NOW - 2 * DAY + 5_000 }, 30, 'UTC', NOW)[1]).toBe('Deleted Tue 8 Dec 12:00:05 by root');
        expect(deletedFacts({ ...row, mine: true, deletedBy: null, deletedByYou: true }, 30, 'UTC', NOW)[0]).toMatch(/^Deleted .* by you$/);
        expect(deletedFacts({ ...row, mine: true, deletedBy: undefined }, 30, 'UTC', NOW)[0]).toMatch(/^Deleted .* by an admin$/);
        // (Deleted before who deleted it was kept: the owner is not told an admin did.)
        expect(deletedFacts({ ...row, mine: true, deletedBy: undefined, deleterUnknown: true }, 30, 'UTC', NOW)[0]).toMatch(/^Deleted .* by you or an admin$/);
        expect(deletedFacts({ ...row, mine: false, deletedBy: undefined, deleterUnknown: true }, 30, 'UTC', NOW)[1]).toMatch(/^Deleted .* by an admin$/);
    });

    it('says of a clean-up row whose it is, when it was last opened or never since counting started, and when saved', () => {
        expect(unusedFacts(chart('a', { owner: 'Bob', lastOpened: NOW - 100 * DAY, updatedAt: NOW - 120 * DAY }), NOW - 300 * DAY, 'UTC', NOW))
            .toEqual(['Bob', expect.stringMatching(/^Last opened /), expect.stringMatching(/^Last saved /)]);
        const never = unusedFacts(chart('a', { lastOpened: null }), NOW - 300 * DAY, 'UTC', NOW);
        expect(never[1]).toBe(`Never opened since ${notOpenedSince(NOW - 300 * DAY, 'UTC', NOW).replace('not opened since ', '')}`);
        // (Counting older than the days kept: since the oldest day kept.)
        expect(unusedFacts(chart('a'), NOW - 900 * DAY, 'UTC', NOW)[1]).toBe('Never opened since Wed 5 Nov 2025');
        expect(unusedFacts(chart('a'), undefined, 'UTC', NOW)[1]).toBe('No open counted');
    });

    it('draws a bounded number of rows grouped by tag, at 5,000 charts with 10 tags each, quickly', () => {
        for (const distinct of [200, 50_000]) {
            const list = Array.from({ length: 5_000 }, (_, i) =>
                chart(`c${i}`, { tags: Array.from({ length: 10 }, (_, j) => `Tag ${(i * 10 + j) % distinct}`) }));
            const started = Date.now();
            const sections = groupCharts(list, 'tag', 'name');
            const shown = shownSections(sections, GROUPS_SHOWN, {});
            expect(Date.now() - started).toBeLessThan(5_000);
            const rows = shown.sections.reduce((n, x) => n + x.rows.length, 0);
            expect(shown.sections.length).toBeLessThanOrEqual(GROUPS_SHOWN);
            expect(rows).toBeLessThanOrEqual(GROUPS_SHOWN * GROUP_ROWS);
            expect(shown.hiddenGroups).toBe(sections.length - shown.sections.length);
            // ("Show more" of one group draws GROUP_STEP more of it; the others stay bounded.)
            const one = shownSections(sections, GROUPS_SHOWN, moreRows({}, sections[0].key));
            expect(one.sections[0].rows).toHaveLength(Math.min(sections[0].charts.length, GROUP_ROWS + GROUP_STEP));
            expect(one.sections[1].hidden).toBe(Math.max(0, sections[1].charts.length - GROUP_ROWS));
        }
    });

    it('draws My charts and All charts a group\'s first rows too, the rest on asking', () => {
        const list = Array.from({ length: 5_000 }, (_, i) => chart(`c${i}`, { mine: true }));
        for (const group of ['person', 'none'] as const) {
            const own = groupCharts(list, group, 'name')[0];
            expect(own.charts).toHaveLength(5_000);
            const shown = shownSections([own], 1, {}).sections[0];
            expect(shown.rows).toHaveLength(GROUP_ROWS);
            expect(shown.hidden).toBe(5_000 - GROUP_ROWS);
            let rows: Record<string, number> = {};
            for (let i = 0; i < 30; i++) rows = moreRows(rows, own.key);
            expect(shownSections([own], 1, rows).sections[0].rows).toHaveLength(5_000);
        }
    });

    it('grows a group by GROUP_STEP rows a "Show more", so groups asked for more stay bounded together', () => {
        const list = Array.from({ length: 5_000 }, (_, i) =>
            chart(`c${i}`, { tags: Array.from({ length: 10 }, (_, j) => `Tag ${j}`) }));
        const sections = groupCharts(list, 'tag', 'name');
        expect(sections).toHaveLength(10);
        // (Every group asked for more once: each draws GROUP_ROWS + GROUP_STEP, never its 5,000.)
        const once = sections.reduce((r, x) => moreRows(r, x.key), {} as Record<string, number>);
        const shown = shownSections(sections, GROUPS_SHOWN, once);
        expect(shown.sections.every((x) => x.rows.length === GROUP_ROWS + GROUP_STEP)).toBe(true);
        expect(shown.sections.reduce((n, x) => n + x.rows.length, 0)).toBe(10 * (GROUP_ROWS + GROUP_STEP));
        expect(shown.sections[0].hidden).toBe(5_000 - GROUP_ROWS - GROUP_STEP);
        // (Its button says how many come next of how many are left.)
        expect(moreRowsText(4_980)).toBe('Show 200 more of 4,980');
        expect(moreRowsText(37)).toBe('Show 37 more of 37');
        // (A twice-asked group grows again; its last click draws what is left.)
        const twice = moreRows(once, sections[0].key);
        expect(twice[sections[0].key]).toBe(GROUP_ROWS + 2 * GROUP_STEP);
        expect(twice[sections[1].key]).toBe(GROUP_ROWS + GROUP_STEP);
        // (A key named like an Object property is no row count.)
        expect(shownSections([{ ...sections[0], key: 'constructor' }], 1, {}).sections[0].rows).toHaveLength(GROUP_ROWS);
    });

    it('takes Most viewed and Least used away while the open counts are unavailable, saying why', () => {
        expect(sortUnavailable('viewed', 'Usage counts are unavailable: busy')).toBe('Unavailable: Usage counts are unavailable: busy');
        expect(sortUnavailable('leastUsed', 'x')).not.toBeNull();
        expect(sortUnavailable('starred', 'x')).toBeNull();
        expect(sortUnavailable('viewed', null)).toBeNull();
        expect(sortInUse('viewed', 'x')).toBe('name');
        expect(sortInUse('starred', 'x')).toBe('starred');
        expect(sortInUse('leastUsed', null)).toBe('leastUsed');
    });

    it('takes Most starred away while the stars could not be read, saying why under the filters', () => {
        // (The gateway sends no star counts with a favourites problem: the sort would order by nothing.)
        expect(sortUnavailable('starred', null, 'The stars could not be read')).toBe('Unavailable: The stars could not be read');
        expect(sortUnavailable('viewed', null, 'x')).toBeNull();
        expect(sortUnavailable('name', 'y', 'x')).toBeNull();
        expect(sortInUse('starred', null, 'x')).toBe('name');
        expect(sortInUse('starred', null, null)).toBe('starred');
        expect(starSortWhy('The stars could not be read')).toBe('Most starred is unavailable: The stars could not be read');
        expect(starSortWhy(null)).toBeNull();
    });
});

describe('a deleted chart\'s Restore', () => {
    test('is named by its title, owner, tags and deletion time, so two rows of one title are told apart', () => {
        const tz = 'UTC';
        const now = Date.UTC(2026, 11, 11, 12, 0);
        const at = Date.UTC(2026, 11, 11, 7, 24);
        const first = restoreLabel({ title: 'Shift report', owner: 'alice', tags: ['Line 1', 'Quality'], deletedAt: at }, tz, now);
        expect(first).toMatch(/^Restore Shift report \(alice; Line 1, Quality; deleted .*07:24:00\)$/);
        // (Two deleted copies of one title, owner and tags: their times tell them apart, also within one minute.)
        expect(restoreLabel({ title: 'Shift report', owner: 'alice', tags: ['Line 1', 'Quality'], deletedAt: at + 3_600_000 },
            tz, now)).not.toBe(first);
        const second = restoreLabel({ title: 'Shift report', owner: 'alice', tags: ['Line 1', 'Quality'], deletedAt: at + 5_000 }, tz, now);
        expect(second).toMatch(/deleted .*07:24:05\)$/);
        expect(second).not.toBe(first);
        // (The hour clocks go back: the same wall time twice, told apart by its offset.)
        const fold = Date.UTC(2026, 9, 25, 0, 30);
        const a = restoreLabel({ title: 'Kiln', owner: 'bob', tags: [], deletedAt: fold }, 'Europe/Brussels', fold);
        const b = restoreLabel({ title: 'Kiln', owner: 'bob', tags: [], deletedAt: fold + 3_600_000 }, 'Europe/Brussels', fold);
        expect(a).toBe('Restore Kiln (bob; deleted Sun 25 Oct 02:30:00 +02:00)');
        expect(b).toBe('Restore Kiln (bob; deleted Sun 25 Oct 02:30:00 +01:00)');
        expect(restoreLabel({ title: 'Kiln', owner: 'bob', tags: [], deletedAt: fold + 7_200_000 }, 'Europe/Brussels', fold))
            .toBe('Restore Kiln (bob; deleted Sun 25 Oct 03:30:00)');
        expect(restoreLabel({ title: 'Shift report', owner: 'bob', tags: [], deletedAt: 0 }, tz, now)).toBe('Restore Shift report (bob)');
        // (With the days a deleted chart can be restored: until when, as its row says it.)
        expect(restoreLabel({ title: 'Shift report', owner: 'alice', tags: [], deletedAt: at }, tz, now, 30))
            .toBe('Restore Shift report (alice; deleted Fri 11 Dec 07:24:00, restorable until Sun 10 Jan 2027 07:24)');
        expect(restoreLabel({ title: 'Shift report', owner: '', tags: [], deletedAt: 0 }, tz, now)).toBe('Restore Shift report');
    });
    test('says until when with the offset where that time happens twice, in the row and in its name', () => {
        const fold = Date.UTC(2026, 9, 25, 0, 30);
        const tz = 'Europe/Brussels';
        const early = fold - 30 * DAY;
        const late = fold + 3_600_000 - 30 * DAY;
        expect(restorableUntil(early, 30, tz, fold)).toBe('Sun 25 Oct 02:30 +02:00');
        expect(restorableUntil(late, 30, tz, fold)).toBe('Sun 25 Oct 02:30 +01:00');
        expect(restorableUntil(fold + 7_200_000 - 30 * DAY, 30, tz, fold)).toBe('Sun 25 Oct 03:30');
        const row = { id: 'a', title: 'Kiln', tags: [], owner: 'bob', mine: true, revision: 1, deletedAt: late, deletedByYou: true, canRestore: true };
        expect(deletedFacts(row, 30, tz, fold)[1]).toBe('Restorable until Sun 25 Oct 02:30 +01:00');
        expect(restoreLabel(row, tz, fold, 30)).toMatch(/, restorable until Sun 25 Oct 02:30 \+01:00\)$/);
    });

    test('is disabled with why once its days end by the gateway\'s clock, counted on the monotonic clock', () => {
        const at = Date.UTC(2026, 11, 11, 7, 24);
        const end = at + 30 * DAY;
        // (The gateway put the page together an hour before the end; it came at 5,000 on the monotonic clock.)
        const gatewayNow = end - 3_600_000;
        const arrived = 5_000;
        const [row] = withRestoreEnds([{ deletedAt: at, canRestore: true }], 30, gatewayNow, arrived);
        expect(row.restoreEnds).toBe(arrived + 3_600_000);
        // (The workstation's wall clock 10 minutes ahead, right or 10 minutes behind: it is never asked, so Restore
        // stays until the hour the gateway said is left has passed on the monotonic clock, and not a minute before.)
        for (const skew of [10 * 60_000, 0, -10 * 60_000]) {
            const wall = gatewayNow + skew;
            expect(restorableUntil(at, 30, 'UTC', wall)).toBe('Sun 10 Jan 07:24');
            expect(restoreWhy(row, 30, arrived + 3_600_000 - 50 * 60_000)).toBe('');
            expect(restoreWhy(row, 30, arrived + 3_600_000 - 1)).toBe('');
            expect(restoreWhy(row, 30, arrived + 3_600_000)).toBe('Its 30 days ended: it can no longer be restored');
        }
        // (Left open overnight: disabled, with why.)
        expect(restoreWhy(row, 30, arrived + DAY)).toBe('Its 30 days ended: it can no longer be restored');
        // (A gateway that said no time: nothing disabled by time.)
        const [old] = withRestoreEnds([{ deletedAt: at, canRestore: true }], 30, undefined, arrived);
        expect(old.restoreEnds).toBeUndefined();
        expect(restoreWhy(old, 30, arrived + 400 * DAY)).toBe('');
        // (Read only and a user who may not restore it say so first.)
        expect(restoreWhy(row, 30, arrived, true)).toBe('Read only here');
        expect(restoreWhy({ ...row, canRestore: false }, 30, arrived)).toMatch(/^Only its owner/);
    });

    test('takes each page\'s own time from the gateway, and draws the panel again at the next end', () => {
        const at = Date.UTC(2026, 11, 11, 7, 24);
        const end = at + 30 * DAY;
        // (A first page answered at 1,000 an hour before the end; a Show more page of the same row's neighbour, its
        // own gateway time ten minutes later, answered at 601,000.)
        const [a] = withRestoreEnds([{ deletedAt: at }], 30, end - 3_600_000, 1_000);
        const [b] = withRestoreEnds([{ deletedAt: at + 60_000 }], 30, end - 3_000_000, 601_000);
        expect(a.restoreEnds).toBe(3_601_000);
        expect(b.restoreEnds).toBe(601_000 + 3_060_000);
        // (A second after the next end, an hour at most at a time.)
        expect(nextRestoreEnd([a, b], 3_591_000)).toBe(11_000);
        expect(nextRestoreEnd([a, b], 1_000)).toBe(3_600_000);
        expect(nextRestoreEnd([a, b], 3_601_000)).toBe(60_000 + 1_000);
        expect(nextRestoreEnd([a, b], 4_000_000)).toBeNull();
        expect(nextRestoreEnd([{}], 0)).toBeNull();
        expect(nextRestoreEnd([], 0)).toBeNull();
    });

    test('opening it again reads it only when stale and no read of it, a page of Show more too, is on its way', () => {
        const mono = 10 * DELETED_FRESH_MS;
        const stale = { readAt: mono - DELETED_FRESH_MS };
        expect(readsOnOpen(stale, mono)).toBe(true);
        expect(readsOnOpen({ readAt: mono - 1_000 }, mono)).toBe(false);
        expect(readsOnOpen({ ...stale, reading: true }, mono)).toBe(false);
        expect(readsOnOpen({ ...stale, loadingMore: true }, mono)).toBe(false);
        // (After a failure, nothing read whole: read again, unless that read is on its way.)
        expect(readsOnOpen({}, mono)).toBe(true);
        expect(readsOnOpen({ reading: true }, mono)).toBe(false);
        expect(readsOnOpen(null, mono)).toBe(false);
    });

    test('Recently deleted opened again a while after it was read is read again', () => {
        const now = Date.UTC(2026, 11, 11, 12, 0);
        expect(deletedStale(now - 60_000, now)).toBe(false);
        expect(deletedStale(now - DELETED_FRESH_MS, now)).toBe(true);
        expect(deletedStale(now - 12 * 3_600_000, now)).toBe(true);
        expect(deletedStale(undefined, now)).toBe(true);
    });

    describe('people hidden and groups closed', () => {
        const bob = (id: string, over: Partial<Listed> = {}) => chart(id, { owner: 'Bob Janssens', ownerKey: 'kb', personKey: 'pb', ...over });
        const carol = (id: string, over: Partial<Listed> = {}) => chart(id, { owner: 'Carol', ownerKey: 'kc', personKey: 'pc', ...over });
        const mine = (id: string, over: Partial<Listed> = {}) => chart(id, { owner: 'Alice', ownerKey: 'ka', personKey: 'pa', mine: true, ...over });

        it('keeps them per configuration (ignoring case) and per signed-in user; every anonymous session one place', () => {
            const alice = { authenticated: true, source: 'default', userName: 'alice' };
            expect(peopleStorageKey('Plant', alice)).toBe(peopleStorageKey('plant', alice));
            expect(peopleStorageKey('Plant', alice)).not.toBe(peopleStorageKey('Other', alice));
            expect(peopleStorageKey('Plant', alice)).not.toBe(peopleStorageKey('Plant', { ...alice, userName: 'bob' }));
            expect(peopleStorageKey('Plant', alice)).not.toBe(peopleStorageKey('Plant', { ...alice, source: 'other' }));
            expect(peopleStorageKey('Plant', { authenticated: false, userName: '' })).toBe(peopleStorageKey('Plant', null));
            expect(peopleStorageKey('Plant', null)).not.toBe(peopleStorageKey('Plant', alice));
            // (A name with the separators in it cannot pass for another user.)
            expect(peopleStorageKey('a:b', alice)).not.toBe(peopleStorageKey('a', { ...alice, source: 'b:default' }));
        });

        it('reads back what it wrote, keys only, and anything else as none', () => {
            const p = collapseGroup(hidePerson(NO_PEOPLE, 'pb', true), MINE, true);
            expect(readPeople(writePeople(p))).toEqual({ hidden: ['pb'], collapsed: [MINE] });
            expect(JSON.parse(writePeople(p))).toEqual({ hidden: ['pb'], collapsed: ['mine'] });
            for (const raw of [null, '', 'nonsense', '[]', '{"hidden":"pb"}', '{"hidden":[1,null]}']) expect(readPeople(raw)).toEqual(NO_PEOPLE);
            // (The user's own group is never hidden; a key past 64 characters is no key.)
            expect(readPeople(JSON.stringify({ hidden: ['mine', 'x'.repeat(65), 'pb', 'pb'], collapsed: [] }))).toEqual({ hidden: ['pb'], collapsed: [] });
        });

        it('hides, shows, closes and opens, the same prefs when nothing changes', () => {
            const p = hidePerson(NO_PEOPLE, 'pb', true);
            expect(hidePerson(p, 'pb', true)).toBe(p);
            expect(hidePerson(p, 'pb', false)).toEqual(NO_PEOPLE);
            expect(hidePerson(NO_PEOPLE, MINE, true)).toBe(NO_PEOPLE);
            const c = collapseGroup(p, 'pc', true);
            expect(c.collapsed).toEqual(['pc']);
            expect(collapseGroup(c, 'pc', true)).toBe(c);
            expect(collapseGroup(c, 'pc', false).collapsed).toEqual([]);
        });

        it('drops the people no chart of the whole list is of any more, keeping its own group closed', () => {
            const p = { hidden: ['pb', 'gone'], collapsed: ['pc', MINE, 'gone too'] };
            expect(prunePeople(p, [bob('1'), carol('2')])).toEqual({ hidden: ['pb'], collapsed: ['pc', MINE] });
            const kept = { hidden: ['pb'], collapsed: [MINE] };
            expect(prunePeople(kept, [bob('1')])).toBe(kept);
        });

        it('splits the Person grouping: a hidden person\'s group apart, with how many of its charts match', () => {
            const sections = groupCharts([mine('m'), bob('b1'), bob('b2'), carol('c1')], 'person', 'name');
            expect(sections.find((x) => x.title === 'Bob Janssens')?.person).toBe('pb');
            const split = splitPeople(sections, new Set(['pb']));
            expect(split.shown.map((x) => x.title)).toEqual(['My charts', 'Carol']);
            expect(split.hidden.map((x) => x.title)).toEqual(['Bob Janssens']);
            expect(split.hiddenMatches).toBe(2);
            expect(isHiddenChart(bob('b1'), new Set(['pb']))).toBe(true);
            // (Never the user's own, whatever is kept.)
            expect(isHiddenChart(mine('m', { personKey: 'pb' }), new Set(['pb']))).toBe(false);
        });

        it('counts tag chips over what the visible list shows: not a hidden person\'s, but their starred chart in Favourites once', () => {
            const list = [mine('m', { tags: ['Energy'] }), bob('b1', { tags: ['Energy'] }), bob('b2', { tags: ['Energy', 'Quality'] }),
                carol('c1', { tags: ['Quality'] })];
            const hidden = new Set(['pb']);
            const count = (favs: Listed[]) => Object.fromEntries(tagChips(chipCharts(list, favs, hidden), []).map((c) => [c.tag, c.count]));
            expect(count([])).toEqual({ Energy: 1, Quality: 1 });
            // (Bob's starred chart shows under Favourites: counted once, as shown there.)
            expect(count([list[2]])).toEqual({ Energy: 2, Quality: 2 });
            // (A visible chart starred too: once.)
            expect(count([list[3]])).toEqual({ Energy: 1, Quality: 1 });
            // (Nothing hidden: every chart.)
            expect(Object.fromEntries(tagChips(chipCharts(list, [], new Set()), []).map((c) => [c.tag, c.count]))).toEqual({ Energy: 3, Quality: 2 });
        });

        it('says a filtered group as "1 of 2", and Hidden people with what matches while filtering', () => {
            const totals = groupTotals([mine('m1'), mine('m2'), bob('b1'), bob('b2'), carol('c1')]);
            expect(totals.get('mine')).toBe(2);
            expect(totals.get('owner:kb')).toBe(2);
            expect(groupCount(1, totals.get('owner:kb'))).toBe('1 of 2');
            expect(groupCount(2, totals.get('owner:kb'))).toBe('2');
            expect(groupCount(3, undefined)).toBe('3');
            expect(hiddenPeopleText(2, 3, true)).toBe('Hidden people (2) · 3 match');
            expect(hiddenPeopleText(2, 3, false)).toBe('Hidden people (2)');
        });

        it('fits a row\'s tags on one line, the rest as "+n", at least one', () => {
            const w = (t: string) => t.length * 6;
            const m = (n: number) => w(`+${n}`);
            // (Each chip: its text, 16 px of padding and border, a 3 px gap.)
            expect(fitTags(['ab', 'cd'], 100, w, m)).toBe(2);
            expect(fitTags(['abcdef', 'abcdef', 'abcdef'], 80, w, m)).toBe(1);
            expect(fitTags(['abcdefghijklmnop', 'x'], 20, w, m)).toBe(1);
            expect(fitTags([], 20, w, m)).toBe(0);
        });

        it('says a row\'s opens briefly, none at 0 or when not counted', () => {
            expect(opensWords({ opens30: 6 })).toBe('6 opens');
            expect(opensWords({ opens30: 1 })).toBe('1 open');
            expect(opensWords({ opens30: 1200 })).toBe('1,200 opens');
            expect(opensWords({ opens30: 0 })).toBeNull();
            expect(opensWords({})).toBeNull();
        });
    });
});
