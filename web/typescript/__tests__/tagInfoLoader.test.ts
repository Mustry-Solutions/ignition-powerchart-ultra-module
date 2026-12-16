import { TagNodeInfo } from '../chart/penFacts';
import { TagInfoHost, TagInfoLoader, TagInfoState } from '../component/TagInfoLoader';

interface Sent {
    op: string;
    payload: Record<string, any>;
    resolve(data?: unknown): void;
    reject(e: unknown): void;
}

const info = (path: string, unit = 'degC'): TagNodeInfo => ({ path, name: path.split('/').pop()!, friendlyName: '', unit, format: '#,##0.0',
    dataType: 'Float8', discrete: false, history: true, historyProvider: 'Core' });

/** The tag info of a chart, with the reads it made and how often its state changed. */
function harness() {
    const state: TagInfoState = { tagInfo: {}, tagLimits: {} };
    const sent: Sent[] = [];
    let updates = 0;
    const host: TagInfoHost = {
        request: <T>(op: string, payload: Record<string, unknown>) => new Promise<T>((resolve, reject) => {
            sent.push({ op, payload: payload as Record<string, any>, resolve: resolve as (d?: unknown) => void, reject });
        }),
        state: () => state,
        update: (fn) => { const p = fn(state); if (p) { Object.assign(state, p); updates++; } },
        mounted: () => true
    };
    return { state, sent, tags: new TagInfoLoader(host), updates: () => updates };
}

const settle = async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve();
};

describe('tag info', () => {
    test('checking a typed path refreshes its info and limits and passes on a gateway refusal', async () => {
        const h = harness();
        const check = h.tags.checkPath('[p]A');
        expect(h.sent[0].payload).toEqual({ paths: ['[p]A'], limits: ['[p]A'], fresh: true });
        h.sent[0].resolve({ items: { '[p]A': { ...info('[p]A', 'bar'), limits: { hi: { value: 5, alarm: 'High' } } } } });
        expect(await check).toBeNull();
        expect(h.state.tagInfo['[p]a']).toEqual(info('[p]A', 'bar'));
        expect(h.state.tagLimits['[p]a'].levels?.hi?.value).toBe(5);
        const refused = h.tags.checkPath('[p]B');
        h.sent[1].resolve({ items: { '[p]B': { error: 'forbidden', message: 'Not allowed.' } } });
        expect(await refused).toBe('Not allowed.');
        const stale = h.tags.checkPath('[p]C');
        h.tags.reset();
        h.sent[2].resolve({ items: { '[p]C': info('[p]C') } });
        expect(await stale).toMatch(/could not verify/);
        const failed = h.tags.checkPath('[p]D');
        h.sent[3].reject(new Error('offline'));
        expect(await failed).toMatch(/could not verify/);
    });

    test('what is not known or asked yet is read once; a tag that answered with an error is not asked for its limits', async () => {
        const h = harness();
        void h.tags.read(['[p]A', '[p]B'], ['[p]A']);
        void h.tags.read(['[p]A', '[p]B'], ['[p]A']);
        expect(h.sent).toHaveLength(1);
        expect(h.sent[0].payload).toEqual({ paths: ['[p]A', '[p]B'], limits: ['[p]A'] });
        h.sent[0].resolve({ items: { '[p]A': { ...info('[p]A'), limits: {} }, '[p]B': { error: 'not_found', message: 'No tag [p]B.' } } });
        await settle();
        expect(h.state.tagInfo['[p]a']).toEqual(info('[p]A'));
        expect(h.state.tagLimits['[p]a']).toEqual({ levels: {} });
        expect(h.state.tagInfo['[p]b']).toEqual({ error: 'No tag [p]B.' });
        void h.tags.read(['[p]A', '[p]B'], ['[p]A', '[p]B']);
        expect(h.sent).toHaveLength(1);
    });

    test('a slow older reply never puts back what a newer read replaced', async () => {
        const h = harness();
        void h.tags.readAgain(['[p]A']);
        void h.tags.readAgain(['[p]A']);
        expect(h.sent).toHaveLength(2);
        expect(h.sent[1].payload.fresh).toBe(true);
        h.sent[1].resolve({ items: { '[p]A': { ...info('[p]A', 'bar'), limits: { hi: { value: 5, alarm: 'High' } } } } });
        await settle();
        h.sent[0].resolve({ items: { '[p]A': { ...info('[p]A', 'psi'), limits: {} } } });
        await settle();
        expect((h.state.tagInfo['[p]a'] as TagNodeInfo).unit).toBe('bar');
        expect(h.state.tagLimits['[p]a'].levels).toEqual({ hi: { value: 5, alarm: 'High' } });
    });

    test('a read again that says the same changes nothing on screen', async () => {
        const h = harness();
        void h.tags.read(['[p]A'], []);
        h.sent[0].resolve({ items: { '[p]A': info('[p]A') } });
        await settle();
        const before = h.state.tagInfo;
        const n = h.updates();
        void h.tags.readAgain(['[p]A']);
        h.sent[1].resolve({ items: { '[p]A': info('[p]A') } });
        await settle();
        expect(h.updates()).toBe(n);
        expect(h.state.tagInfo).toBe(before);
    });

    test('what a browse answer says of a tag is kept unless the chart knows it already', async () => {
        const h = harness();
        h.tags.learned('[p]A', info('[p]A', 'bar'));
        expect((h.state.tagInfo['[p]a'] as TagNodeInfo).unit).toBe('bar');
        h.tags.learned('[p]A', info('[p]A', 'psi'));
        expect((h.state.tagInfo['[p]a'] as TagNodeInfo).unit).toBe('bar');
        // (Known: no read for its info.)
        void h.tags.read(['[p]A'], []);
        expect(h.sent).toHaveLength(0);
    });

    test('a failed read is asked again next time', async () => {
        const h = harness();
        void h.tags.read(['[p]A'], []);
        h.sent[0].reject(new Error('offline'));
        await settle();
        expect(h.state.tagInfo).toEqual({});
        void h.tags.read(['[p]A'], []);
        expect(h.sent).toHaveLength(2);
    });
});

describe('a switch of configuration', () => {
    test('what was read goes, and a reply asked before it never lands, also after the new configuration\'s own', async () => {
        const h = harness();
        void h.tags.read(['[p]A'], ['[p]A']);
        h.sent[0].resolve({ items: { '[p]A': { ...info('[p]A'), limits: {} } } });
        await settle();
        void h.tags.read(['[p]B'], []);
        h.tags.reset();
        expect(h.state).toEqual({ tagInfo: {}, tagLimits: {} });
        // The new configuration reads its own (B again: asked before, but not under this one).
        void h.tags.read(['[p]A', '[p]B'], []);
        expect(h.sent).toHaveLength(3);
        expect(h.sent[2].payload.paths).toEqual(['[p]A', '[p]B']);
        h.sent[2].resolve({ items: { '[p]A': info('[p]A', 'bar'), '[p]B': info('[p]B', 'bar') } });
        await settle();
        h.sent[1].resolve({ items: { '[p]B': info('[p]B', 'psi') } });
        await settle();
        expect((h.state.tagInfo['[p]b'] as TagNodeInfo).unit).toBe('bar');
    });

    test('an old reply landing first is dropped, and leaves the new configuration\'s read marked as asked', async () => {
        const h = harness();
        void h.tags.read(['[p]A'], []);
        h.tags.reset();
        void h.tags.read(['[p]A'], []);
        expect(h.sent).toHaveLength(2);
        h.sent[0].resolve({ items: { '[p]A': info('[p]A', 'psi') } });
        await settle();
        expect(h.state.tagInfo).toEqual({});
        // (Still asked under the new configuration: not asked a third time meanwhile.)
        void h.tags.read(['[p]A'], []);
        expect(h.sent).toHaveLength(2);
        h.sent[1].resolve({ items: { '[p]A': info('[p]A', 'bar') } });
        await settle();
        expect((h.state.tagInfo['[p]a'] as TagNodeInfo).unit).toBe('bar');
    });
});

describe('a configuration changed in place', () => {
    test('every tag is read again, one whose read failed too; what is known stays until its answer replaces it', async () => {
        const h = harness();
        void h.tags.read(['[p]A', '[p]B'], ['[p]A']);
        h.sent[0].resolve({ items: { '[p]A': { ...info('[p]A'), limits: {} }, '[p]B': { error: 'forbidden', message: 'Outside the roots.' } } });
        await settle();
        expect(h.state.tagInfo['[p]b']).toEqual({ error: 'Outside the roots.' });
        // (Known, the failure too: an ordinary read asks nothing.)
        void h.tags.read(['[p]A', '[p]B'], ['[p]A']);
        expect(h.sent).toHaveLength(1);
        // The roots widened: both read again, with A's limits.
        void h.tags.renew(['[p]A', '[p]B'], ['[p]A']);
        expect(h.sent).toHaveLength(2);
        expect(h.sent[1].payload).toEqual({ paths: ['[p]A', '[p]B'], limits: ['[p]A'] });
        expect((h.state.tagInfo['[p]a'] as TagNodeInfo).unit).toBe('degC');
        h.sent[1].resolve({ items: { '[p]A': { ...info('[p]A'), limits: {} }, '[p]B': { ...info('[p]B', 'bar'), limits: {} } } });
        await settle();
        expect((h.state.tagInfo['[p]b'] as TagNodeInfo).unit).toBe('bar');
    });

    test('a reply asked before it never lands', async () => {
        const h = harness();
        void h.tags.read(['[p]A'], []);
        void h.tags.renew(['[p]A'], []);
        h.sent[1].resolve({ items: { '[p]A': { error: 'forbidden', message: 'Outside the roots.' } } });
        await settle();
        h.sent[0].resolve({ items: { '[p]A': info('[p]A') } });
        await settle();
        expect(h.state.tagInfo['[p]a']).toEqual({ error: 'Outside the roots.' });
    });
});
