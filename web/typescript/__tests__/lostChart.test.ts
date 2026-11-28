import { lostChart, LOST_STATUSES, openChartGone } from '../chart/actions';

describe('an open chart that someone else deleted', () => {
    test('says so as a deleted link does, and that the view stays as an unsaved chart', () => {
        expect(lostChart('removed')).toBe('This chart was deleted. What is on screen stays as an unsaved chart: Save keeps it as a new one.');
        expect(lostChart('noAccess')).toMatch(/^This chart is no longer shared with you\./);
        expect(lostChart('notFound')).toMatch(/^This chart no longer exists\./);
    });

    test('a status or error code that means the chart is gone for this user', () => {
        expect(LOST_STATUSES.has('removed')).toBe(true);
        expect(LOST_STATUSES.has('noAccess')).toBe(true);
        expect(LOST_STATUSES.has('notFound')).toBe(true);
        expect(LOST_STATUSES.has('conflict')).toBe(false);
        expect(LOST_STATUSES.has('storage')).toBe(false);
    });

    test('the list says it: missing from the charts, with its favourite saying why when it is starred', () => {
        const items = [{ id: 'a' }, { id: 'b' }];
        expect(openChartGone('a', items, [])).toBeNull();
        expect(openChartGone('c', items, [{ id: 'c', status: 'removed' }])).toBe('removed');
        expect(openChartGone('c', items, [{ id: 'c', status: 'noAccess' }])).toBe('noAccess');
        // Not in the list and not starred: the chart itself must be asked (it may be another reason).
        expect(openChartGone('c', items, [])).toBe('ask');
        // A starred one still open (shown in favourites, not the list, cannot happen, but is no loss).
        expect(openChartGone('c', items, [{ id: 'c', status: 'ok' }])).toBeNull();
    });
});
