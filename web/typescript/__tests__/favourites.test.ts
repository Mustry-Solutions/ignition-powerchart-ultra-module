import { applyStar, byStars, Favourite, favouriteRows, starAction, Starred, starsText, unavailable } from '../chart/favourites';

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

    test('most starred first, then by title; private charts count as none', () => {
        const list = [c('a', 'beta', 1), c('b', 'Alpha', 1), c('c', 'gamma', 5), c('d', 'delta', null)];
        expect(byStars(list).map((x) => x.id)).toEqual(['c', 'b', 'a', 'd']);
    });

    test('favourites: open ones by title or stars, then the unavailable ones as they came', () => {
        const favs: Favourite<Starred>[] = [
            { id: 'x', status: 'removed', starredAt: 3 },
            { id: 'a', status: 'ok', starredAt: 2, chart: c('a', 'Zulu', 9, true) },
            { id: 'y', status: 'noAccess', starredAt: 1 },
            { id: 'b', status: 'ok', starredAt: 1, chart: c('b', 'alpha', 2, true) }
        ];
        expect(favouriteRows(favs, 'name').map((f) => f.id)).toEqual(['b', 'a', 'x', 'y']);
        expect(favouriteRows(favs, 'stars').map((f) => f.id)).toEqual(['a', 'b', 'x', 'y']);
        // A filter matches by text, which only the open ones have.
        expect(favouriteRows(favs, 'name', (x) => x.title === 'Zulu', true).map((f) => f.id)).toEqual(['a']);
    });

    test('a star given or taken off shows at once, with the count moved by one', () => {
        const charts = [c('a', 'A', 2), c('b', 'B', null), c('d', 'D', 1, true)];
        const favs: Favourite<Starred>[] = [{ id: 'd', status: 'ok', starredAt: 1, chart: charts[2] },
            { id: 'gone', status: 'removed', starredAt: 0 }];
        const on = applyStar(charts, favs, 'a', true);
        expect(on.charts[0]).toEqual({ id: 'a', title: 'A', stars: 3, starred: true });
        expect(on.favourites.map((f) => f.id)).toEqual(['a', 'd', 'gone']);
        // Twice: no second count.
        expect(applyStar(on.charts, on.favourites, 'a', true).charts[0].stars).toBe(3);
        // A private chart has no count to move.
        expect(applyStar(charts, favs, 'b', true).charts[1].stars).toBeNull();
        const off = applyStar(charts, favs, 'd', false);
        expect(off.charts[2]).toEqual({ id: 'd', title: 'D', stars: 0, starred: false });
        expect(off.favourites.map((f) => f.id)).toEqual(['gone']);
        // A star off a chart that is gone, which is in no list.
        expect(applyStar(charts, favs, 'gone', false).favourites.map((f) => f.id)).toEqual(['d']);
        // The gateway's count wins.
        expect(applyStar(charts, favs, 'a', true, 7).charts[0].stars).toBe(7);
    });
});
