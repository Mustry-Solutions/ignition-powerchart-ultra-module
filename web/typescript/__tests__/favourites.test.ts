import {
    applyStar, Favourite, favouriteRows, readWishes, STAR_WISH_TTL, starAction, Starred, StarOutcome, StarQueue, StarReply, starsText,
    unavailable, wishesFor, withoutWish, withWish
} from '../chart/favourites';

const c = (id: string, title: string, stars: number | null = null, starred = false): Starred => ({ id, title, stars, starred });

describe('favourites', () => {
    test('a favourite that cannot be opened says why, the same words whatever its title', () => {
        expect(unavailable('removed').title).toBe('Removed chart');
        expect(unavailable('noAccess')).toEqual({ title: 'No access', why: 'It is no longer shared with you.' });
        expect(unavailable('notFound').title).toBe('Chart not found');
        expect(unavailable('anything').title).toBe('Chart not found');
    });

    test('the count says people, never who; none for a private chart', () => {
        expect(starsText(null)).toBeNull();
        expect(starsText(undefined)).toBeNull();
        expect(starsText(0)).toBeNull();
        expect(starsText(1)).toBe('Starred by 1 person');
        expect(starsText(1200)).toBe('Starred by 1,200 people');
    });

    test('the star says what it does, or that it needs a sign-in', () => {
        expect(starAction(false, true)).toBe('Add to favourites');
        expect(starAction(true, true)).toBe('Remove from favourites');
        expect(starAction(false, false)).toBe('Sign in to star charts');
    });

    test('favourites: open ones by title or stars, then the unavailable ones as they came', () => {
        const favs: Favourite<Starred>[] = [
            { id: 'x', status: 'removed', starredAt: 3 },
            { id: 'a', status: 'ok', starredAt: 2, chart: c('a', 'Zulu', 9, true) },
            { id: 'y', status: 'noAccess', starredAt: 1 },
            { id: 'b', status: 'ok', starredAt: 1, chart: c('b', 'alpha', 2, true) }
        ];
        expect(favouriteRows(favs).map((f) => f.id)).toEqual(['b', 'a', 'x', 'y']);
        expect(favouriteRows(favs, (xs) => [...xs].sort((p, q) => (q.stars ?? 0) - (p.stars ?? 0))).map((f) => f.id)).toEqual(['a', 'b', 'x', 'y']);
        // A filter matches by text, which only the open ones have.
        expect(favouriteRows(favs, undefined, (x) => x.title === 'Zulu', true).map((f) => f.id)).toEqual(['a']);
    });

    test('a star given or taken off shows at once, with the count moved by one', () => {
        const NOW = Date.UTC(2026, 10, 30, 9);
        const charts = [c('a', 'A', 2), c('b', 'B', null), c('d', 'D', 1, true)];
        const favs: Favourite<Starred>[] = [{ id: 'd', status: 'ok', starredAt: 1, chart: charts[2] },
            { id: 'gone', status: 'removed', starredAt: 0 }];
        const on = applyStar(charts, favs, 'a', true, NOW);
        expect(on.charts[0]).toEqual({ id: 'a', title: 'A', stars: 3, starred: true });
        expect(on.favourites.map((f) => f.id)).toEqual(['a', 'd', 'gone']);
        // (Starred at the time handed in.)
        expect(on.favourites[0].starredAt).toBe(NOW);
        // Twice: no second count.
        expect(applyStar(on.charts, on.favourites, 'a', true, NOW).charts[0].stars).toBe(3);
        // A private chart has no count to move.
        expect(applyStar(charts, favs, 'b', true, NOW).charts[1].stars).toBeNull();
        const off = applyStar(charts, favs, 'd', false, NOW);
        expect(off.charts[2]).toEqual({ id: 'd', title: 'D', stars: 0, starred: false });
        expect(off.favourites.map((f) => f.id)).toEqual(['gone']);
        // A star off a chart that is gone, which is in no list.
        expect(applyStar(charts, favs, 'gone', false, NOW).favourites.map((f) => f.id)).toEqual(['d']);
        // The gateway's count wins.
        expect(applyStar(charts, favs, 'a', true, NOW, 7).charts[0].stars).toBe(7);
    });
});

describe('star queue', () => {
    /** A gateway whose answers arrive when the test says so. */
    function gateway() {
        const calls: Array<{ id: string; on: boolean; answer(r: StarReply): void; fail(e: Error): void }> = [];
        const send = (id: string, on: boolean) => new Promise<StarReply>((resolve, reject) => {
            calls.push({ id, on, answer: resolve, fail: reject });
        });
        return { calls, send };
    }
    const flush = () => new Promise((r) => setTimeout(r, 0));

    test('star, unstar, then a late answer to the star: the unstar is sent and only its answer is shown', async () => {
        const g = gateway();
        const settled: Array<[string, StarOutcome]> = [];
        const q = new StarQueue(g.send, (id, o) => settled.push([id, o]));
        q.set('a', true);
        q.set('a', false);
        // One request at a time for a chart.
        expect(g.calls.map((c) => c.on)).toEqual([true]);
        expect(q.busy).toBe(true);
        g.calls[0].answer({ starred: true, stars: 3 });
        await flush();
        // The star's answer is old: nothing shown, the unstar goes now.
        expect(settled).toEqual([]);
        expect(g.calls.map((c) => c.on)).toEqual([true, false]);
        g.calls[1].answer({ starred: false, stars: 2 });
        await flush();
        expect(settled).toEqual([['a', { reply: { starred: false, stars: 2 } }]]);
        expect(q.busy).toBe(false);
    });

    test('back to the wish on its way: its answer stands, nothing more is sent', async () => {
        const g = gateway();
        const settled: Array<[string, StarOutcome]> = [];
        const q = new StarQueue(g.send, (id, o) => settled.push([id, o]));
        q.set('a', true);
        q.set('a', false);
        q.set('a', true);
        g.calls[0].answer({ starred: true, stars: 1 });
        await flush();
        expect(g.calls).toHaveLength(1);
        expect(settled).toEqual([['a', { reply: { starred: true, stars: 1 } }]]);
    });

    test('a failure is told with what was asked, unless a newer wish replaced it', async () => {
        const g = gateway();
        const settled: Array<[string, StarOutcome]> = [];
        const q = new StarQueue(g.send, (id, o) => settled.push([id, o]));
        q.set('a', true);
        q.set('b', true);
        // Charts are independent.
        expect(g.calls.map((c) => c.id)).toEqual(['a', 'b']);
        const e = new Error('No access');
        g.calls[1].fail(e);
        await flush();
        expect(settled).toEqual([['b', { error: e, on: true }]]);
        q.set('a', false);
        g.calls[0].fail(new Error('late'));
        await flush();
        expect(settled).toHaveLength(1);
        expect(g.calls[2]).toMatchObject({ id: 'a', on: false });
    });

    test('the revision moves with every wish and answer, so an older list read is told apart', async () => {
        const g = gateway();
        const q = new StarQueue(g.send, () => undefined);
        const before = q.revision;
        q.set('a', true);
        const during = q.revision;
        expect(during).not.toBe(before);
        g.calls[0].answer({ starred: true, stars: null });
        await flush();
        expect(q.revision).not.toBe(during);
    });
});

describe('review round 2: a star until the gateway answers', () => {
    test('the star says a change is on its way, or that it was not saved and why', () => {
        expect(starAction(true, true, { pending: true })).toBe('Adding to your favourites…');
        expect(starAction(false, true, { pending: true })).toBe('Removing from your favourites…');
        expect(starAction(false, true, { failed: 'The gateway did not answer in time.' }))
            .toBe('Not saved: The gateway did not answer in time. Click to try again.');
        expect(starAction(true, false, { pending: true })).toBe('Sign in to star charts');
    });

    test('wishes not answered are kept per user, configuration and chart, the last one winning, for two minutes', () => {
        const now = 1_000_000;
        const bob = { source: 'default', user: 'bob' };
        let list = withWish([], { ...bob, config: 'default', id: 'c1', on: true, at: now });
        list = withWish(list, { ...bob, config: 'default', id: 'c1', on: false, at: now + 5 });
        list = withWish(list, { source: 'default', user: 'alice', config: 'default', id: 'c1', on: true, at: now });
        list = withWish(list, { ...bob, config: 'restricted', id: 'c2', on: true, at: now });
        expect(wishesFor(list, bob, 'default')).toEqual([{ ...bob, config: 'default', id: 'c1', on: false, at: now + 5 }]);
        const raw = JSON.stringify(list);
        expect(readWishes(raw, now + 1000)).toHaveLength(3);
        expect(readWishes(raw, now + STAR_WISH_TTL + 10)).toEqual([]);
        expect(withoutWish(list, bob, 'default', 'c1').map((w) => w.user)).toEqual(['alice', 'bob']);
        // (Anything else in the storage is no wish.)
        expect(readWishes('{', now)).toEqual([]);
        expect(readWishes('[{"user":"bob"}]', now)).toEqual([]);
        expect(readWishes(null, now)).toEqual([]);
    });

    test('a wish is the user\'s of one identity source: another source with the same username does not get it', () => {
        const now = 1_000_000;
        const list = withWish([], { source: 'corp-ad', user: 'bob', config: 'default', id: 'c1', on: true, at: now });
        expect(wishesFor(list, { source: 'default', user: 'bob' }, 'default')).toEqual([]);
        expect(wishesFor(list, { source: 'corp-ad', user: 'bob' }, 'default')).toHaveLength(1);
        // Same source, same name: one wish per chart; another source's wish for it stays.
        const two = withWish(list, { source: 'default', user: 'bob', config: 'default', id: 'c1', on: false, at: now });
        expect(two).toHaveLength(2);
        // A wish kept before wishes named their source is dropped.
        expect(readWishes(JSON.stringify([{ user: 'bob', config: 'default', id: 'c1', on: true, at: now }]), now)).toEqual([]);
    });

    test('the queue says a chart\'s change is pending until its answer', async () => {
        let answer: (r: { starred: boolean; stars: number | null }) => void = () => undefined;
        const q = new StarQueue(() => new Promise((r) => { answer = r; }), () => undefined);
        q.set('c1', true);
        expect(q.pending('c1')).toBe(true);
        expect(q.pending('c2')).toBe(false);
        answer({ starred: true, stars: 1 });
        await new Promise((r) => setTimeout(r, 0));
        expect(q.pending('c1')).toBe(false);
    });
});

describe('stars that cannot be opened, told apart', () => {
    const { goneWhen, clearable } = require('../chart/favourites') as typeof import('../chart/favourites');
    const tz = 'Europe/Brussels';
    const now = Date.UTC(2026, 10, 28, 12);
    test('a removed chart says when it was deleted and when it was starred, never its title', () => {
        const a = goneWhen({ id: 'a', status: 'removed', starredAt: Date.UTC(2026, 10, 23, 9, 12), removedAt: Date.UTC(2026, 10, 27, 20, 30) }, tz, now);
        const b = goneWhen({ id: 'b', status: 'removed', starredAt: Date.UTC(2026, 10, 24, 9, 12), removedAt: Date.UTC(2026, 10, 27, 20, 31) }, tz, now);
        expect(a).toBe('Deleted Fri 27 Nov 21:30. Starred Mon 23 Nov 10:12.');
        // Deleted in the same minute: the seconds tell them apart.
        const c = goneWhen({ id: 'c', status: 'removed', starredAt: 0, removedAt: Date.UTC(2026, 10, 27, 20, 30, 7) }, tz, now);
        expect(c).toBe('Deleted Fri 27 Nov 21:30:07.');
        expect(b).not.toBe(a);
        // Without access: only when it was starred (nothing of the chart).
        expect(goneWhen({ id: 'c', status: 'noAccess', starredAt: Date.UTC(2026, 10, 23, 9, 12) }, tz, now)).toBe('Starred Mon 23 Nov 10:12.');
    });

    test('Clear removed takes the stars the gateway says it would, not of charts that may be shared again', () => {
        const favs = [
            { id: 'ok', status: 'ok' as const, starredAt: 1, chart: { id: 'ok', title: 'A' } },
            { id: 'r1', status: 'removed' as const, starredAt: 2, clearable: true },
            { id: 'r2', status: 'removed' as const, starredAt: 3, clearable: true },
            { id: 'na', status: 'noAccess' as const, starredAt: 4, clearable: false },
            { id: 'nf', status: 'notFound' as const, starredAt: 5, clearable: true },
            // (Deleted here a moment ago, not said by the gateway yet: kept.)
            { id: 'now', status: 'removed' as const, starredAt: 6 }
        ];
        expect(clearable(favs)).toEqual(['r1', 'r2', 'nf']);
    });

    test('Clear removed goes by the gateway\'s clock, never this workstation\'s, ahead or behind', () => {
        const day = 86_400_000;
        // (The gateway says: the one deleted 31 days ago goes, the one 29 days ago stays.)
        const favs = [
            { id: 'old', status: 'removed' as const, starredAt: 1, removedAt: now - 31 * day, clearable: true },
            { id: 'late', status: 'removed' as const, starredAt: 2, removedAt: now - 29 * day, clearable: false },
            { id: 'nf', status: 'notFound' as const, starredAt: 5, clearable: true }
        ];
        for (const skew of [-10 * day, 0, 10 * day]) {
            const spy = jest.spyOn(Date, 'now').mockReturnValue(now + skew);
            try {
                expect(clearable(favs)).toEqual(['old', 'nf']);
            } finally {
                spy.mockRestore();
            }
        }
    });
});

describe('a long chart title in a narrow list', () => {
    const { cutMiddle } = require('../chart/names') as typeof import('../chart/names');
    const measure = (s: string) => s.length * 7;
    test('keeps its start and its end, so similar titles stay apart', () => {
        const a = 'mwznpwsy6779 Packing Hall / Line 4 / Quality Assurance / Temperature and Pressure of Reactor A';
        const b = 'mwznpwsy6779 Packing Hall / Line 4 / Quality Assurance / Temperature and Pressure of Reactor B';
        const ca = cutMiddle(a, 400, measure);
        const cb = cutMiddle(b, 400, measure);
        expect(ca).not.toBe(cb);
        expect(ca.endsWith('Reactor A')).toBe(true);
        expect(ca.startsWith('mwznpwsy6779 Packing')).toBe(true);
        expect(ca).toContain('…');
        expect(measure(ca)).toBeLessThanOrEqual(400);
    });

    test('a title that fits is left whole', () => {
        expect(cutMiddle('Line 1 flows', 400, measure)).toBe('Line 1 flows');
    });
});
