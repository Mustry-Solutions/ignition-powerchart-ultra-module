import { configChange, configProblem, lostChart, LOST_STATUSES, openChartGone, openRefused, startNotice } from '../chart/actions';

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

describe('a saved chart that could not be opened', () => {
    test('only an answer that says why takes the link\'s state from the address', () => {
        const no = openRefused({ status: 'noAccess' }, true, 'new');
        expect(no).toEqual({ text: 'You do not have access to this chart. Ask its owner to share it with you. Showing a new chart instead.', clearLink: true });
        expect(openRefused({ status: 'removed' }, true, 'empty').clearLink).toBe(true);
        // Busy, timed out or not connected: the link stays, to open again.
        const busy = openRefused({ error: Object.assign(new Error('The gateway did not answer in time'), { code: 'timeout' }) }, true, 'new');
        expect(busy).toEqual({ text: 'This chart could not be opened: The gateway did not answer in time. Reload the page to try again.', clearLink: false });
    });
});

describe('what a chart says as it starts', () => {
    const link = { kind: 'error', text: 'The chart in this link could not be read.' };
    const config = { kind: 'error', text: "No configuration named 'gone'." };
    const chart = { kind: 'info', text: 'This chart has 4 pens and a chart here has at most 3: the first 3 are shown.' };

    test('a link refused, then a problem of the configuration, then what was cut of the chart it shows', () => {
        expect(startNotice({ link, config, chart }, false)).toBe(link);
        expect(startNotice({ link: null, config, chart }, false)).toBe(config);
        expect(startNotice({ link: null, config: null, chart }, false)).toBe(chart);
        expect(startNotice({ link: null, config: null, chart: null }, false)).toBeNull();
    });

    test('while a saved chart opens instead, nothing of the chart it replaces: its answer says what was cut, or why it cannot open', () => {
        // A switch to a configuration with lower limits on a saved chart's page: the chart on screen
        // is not kept, so the cut of it is not said, not even until the saved chart's answer comes
        // (which says that the configuration switched to has no such chart, or what was cut of it).
        expect(startNotice({ link: null, config: null, chart }, true)).toBeNull();
        expect(startNotice({ link: null, config, chart }, true)).toBe(config);
        expect(startNotice({ link, config, chart }, true)).toBe(link);
    });
});

describe('a configuration the gateway says changed', () => {
    const saves = { exists: true, savesCharts: true };
    test('settings changed in place are taken in place; a configuration that came or went, or another chart table, is a switch', () => {
        const t = (chartTable: string | null, savesCharts = true) => ({ exists: true, savesCharts, chartTable });
        expect(configChange(t('a1'), t('a1'))).toBe('apply');
        expect(configChange(t('a1'), t('b2'))).toBe('switch');
        // (Its table out of use for a moment, a database down: the same table, taken in place, and back.)
        expect(configChange(t('a1'), t('a1', false))).toBe('apply');
        expect(configChange(t('a1', false), t('a1'))).toBe('apply');
        // A database connection set or cleared: another table.
        expect(configChange(t(null, false), t('a1'))).toBe('switch');
        expect(configChange(t('a1'), t(null, false))).toBe('switch');
        expect(configChange(t(null, false), t(null, false))).toBe('apply');
        // Made or removed (no chart table said then).
        expect(configChange(t('a1'), { exists: false, savesCharts: false })).toBe('switch');
        expect(configChange({ exists: false, savesCharts: false }, t('a1'))).toBe('switch');
        expect(configChange(null, t('a1'))).toBe('switch');
        // A gateway that does not name the chart table: whether it saves charts decides.
        expect(configChange(saves, saves)).toBe('apply');
        expect(configChange(saves, { exists: true, savesCharts: false })).toBe('switch');
        expect(configChange({ exists: true, savesCharts: false }, saves)).toBe('switch');
    });

    test('what the chart says of its configuration', () => {
        expect(configProblem({ name: 'Plant', exists: true })).toBeNull();
        expect(configProblem({ name: 'Plant', exists: false })).toBe("No configuration named 'Plant'.");
        expect(configProblem({ name: 'Plant', exists: true, problem: 'Maximum Pens must be at least 1.' })).toBe('Maximum Pens must be at least 1.');
    });
});
