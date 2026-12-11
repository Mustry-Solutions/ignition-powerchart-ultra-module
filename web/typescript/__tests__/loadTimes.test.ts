import { renderToStaticMarkup } from 'react-dom/server';
import { LOADING_SAID_MS, LoadingStatus } from '../component/Toolbar';
import { abandon, arrived, asking, ended, loadOf, loadText, loadTip, penLoading, queryMsOf, seconds } from '../chart/loadTimes';

describe('each pen\'s load', () => {
    test('asking keeps a pen\'s last times while it loads again, but not for another tag on the same id', () => {
        const done = { a: { loading: false, totalMs: 400, queryMs: 300, path: 'A' }, b: { loading: false, totalMs: 90, path: 'B' } };
        const next = asking(done, [{ id: 'a', path: 'A' }, { id: 'b', path: 'C' }], 'h2');
        expect(next).toEqual({ a: { loading: true, by: 'h2', totalMs: 400, queryMs: 300, path: 'A' }, b: { loading: true, by: 'h2', path: 'C' } });
        expect(asking(done, [], 'h2')).toBe(done);
        // (Only the tag a load was read for has it.)
        expect(loadOf(next, 'b', 'B')).toBeUndefined();
        expect(loadOf(next, 'b', 'C')).toBe(next.b);
        expect(loadOf(next, 'b', undefined)).toBeUndefined();
    });

    test('only the read a pen waits for ends its wait, with data or without', () => {
        const loads = asking({}, [{ id: 'a', path: 'A' }, { id: 'b', path: 'B' }], 'h3');
        // (A read it replaced changes nothing.)
        expect(arrived(loads, 'a', 'h2', 10, 1)).toBe(loads);
        expect(ended(loads, ['a', 'b'], 'h2')).toBe(loads);
        const a = arrived(loads, 'a', 'h3', 412.6, 300);
        expect(a.a).toEqual({ loading: false, totalMs: 413, queryMs: 300, path: 'A' });
        // (No query time from the gateway: the total alone.)
        expect(arrived(loads, 'b', 'h3', 5, undefined).b).toEqual({ loading: false, totalMs: 5, path: 'B' });
        expect(ended(a, ['a', 'b'], 'h3')).toEqual({ a: { loading: false, totalMs: 413, queryMs: 300, path: 'A' }, b: { loading: false, path: 'B' } });
    });

    test('a loader that gives up its reads stops their spinners at once, its times kept, the other loader\'s left', () => {
        const loads = { a: { loading: true, by: 'h4', totalMs: 50, path: 'A' }, b: { loading: true, by: 'b2', path: 'B' }, c: { loading: false, totalMs: 7 } };
        const next = abandon(loads, 'h');
        expect(next.a).toMatchObject({ loading: false, totalMs: 50, path: 'A' });
        expect(next.a.by).toBeUndefined();
        expect(next.b).toBe(loads.b);
        expect(next.c).toBe(loads.c);
        expect(abandon(next, 'h')).toBe(next);
    });

    test('a calculated pen loads while any pen it is worked out from does, at any depth', () => {
        const inputs: Record<string, string[]> = { c: ['d'], d: ['a', 'b'], loop: ['loop'] };
        const of = (id: string) => inputs[id] ?? [];
        const loads = { a: { loading: false }, b: { loading: true } };
        expect(penLoading(loads, 'c', of)).toBe(true);
        expect(penLoading(loads, 'a', of)).toBe(false);
        expect(penLoading({ b: { loading: false } }, 'c', of)).toBe(false);
        expect(penLoading(loads, 'loop', of)).toBe(false);
    });

    test('the gateway\'s query time is taken only as a number of ms', () => {
        expect(queryMsOf({ t: [], queryMs: 42.4 })).toBe(42);
        expect(queryMsOf({ queryMs: '42' })).toBeUndefined();
        expect(queryMsOf({ queryMs: -1 })).toBeUndefined();
        expect(queryMsOf(null)).toBeUndefined();
    });

    test('times in seconds, as precise as they are worth, and the words the legend says', () => {
        expect([40, 420, 3184, 12_440, 125_400].map(seconds)).toEqual(['0.04 s', '0.42 s', '3.18 s', '12.4 s', '125 s']);
        expect(loadText({ loading: false, totalMs: 420, queryMs: 350 })).toBe('0.42 s · query 0.35 s');
        expect(loadText({ loading: false, totalMs: 420 })).toBe('0.42 s');
        expect(loadText({ loading: true })).toBeNull();
        expect(loadTip({ loading: false, totalMs: 420, queryMs: 350 })).toBe(
            'Total wait 0.42 s: from asking the gateway to this pen\'s data in the browser.\nQuery 0.35 s: the historian\'s read on the gateway.');
        expect(loadTip(undefined)).toBe('');
    });

});

describe('the toolbar\'s status', () => {
    /** The status as React holds it, its props set by hand. */
    function status(loading: boolean, seen = false) {
        const st: any = new LoadingStatus({ loading, seen });
        st.setState = (u: any) => { st.state = { ...st.state, ...u }; };
        const html = () => renderToStaticMarkup(st.render());
        const text = () => html().replace(/<[^>]*>/g, '');
        return { st, text, html };
    }

    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    test('says Loading only once a read has run as long as the legend waits to spin, and clears when none runs', () => {
        const { st, text } = status(true);
        st.componentDidMount();
        jest.advanceTimersByTime(LOADING_SAID_MS - 1);
        expect(text()).toBe('');
        jest.advanceTimersByTime(1);
        expect(text()).toBe('Loading');
        st.props = { loading: false };
        st.componentDidUpdate({ loading: true });
        expect(text()).toBe('');
    });

    test('is seen, with a spinner, while no legend shows the pens\' spinners', () => {
        const { st, text, html } = status(true, true);
        expect(html()).toContain('class="pcu-loading"');
        st.componentDidMount();
        jest.advanceTimersByTime(LOADING_SAID_MS);
        expect(text()).toBe('Loading');
        expect(html()).toContain('pcu-spinner');
        expect(status(true).html()).toContain('class="pcu-sr"');
        st.componentWillUnmount();
    });

    test('a quick read (the clock\'s) is never said', () => {
        const { st, text } = status(true);
        st.componentDidMount();
        jest.advanceTimersByTime(100);
        st.props = { loading: false };
        st.componentDidUpdate({ loading: true });
        jest.advanceTimersByTime(1000);
        expect(text()).toBe('');
        st.componentWillUnmount();
    });
});
