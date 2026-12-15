import { asRead, ConfigHost, ConfigInfo, ConfigLink, ConfigNotice, Init, readPolicyChanged } from '../component/ConfigLink';

/** A gateway's refusal as the delegate gives it (a message with its code). */
class GatewayError extends Error {
    constructor(public code: string, message: string) {
        super(message);
    }
}

interface Sent {
    resolve(data: Init<string>): void;
    reject(e: unknown): void;
}

const config = (over: Partial<ConfigInfo> = {}): ConfigInfo => ({
    name: 'default', exists: true, savesCharts: true, chartTable: 't1', readRevision: 'r1', maxPens: 8, penLimit: 8,
    maxRangeMs: null, maxExportPoints: null, alarms: false, ...over
});

/** A chart as its configuration link sees it, with what the link asked of it in order. */
function harness() {
    const sent: Sent[] = [];
    const did: string[] = [];
    const st = { ready: false, config: null as ConfigInfo | null, user: '', notice: null as ConfigNotice | null, failure: '' };
    const host: ConfigHost<string> = {
        request: <T>() => new Promise<T>((resolve, reject) => { sent.push({ resolve: resolve as (d: Init<string>) => void, reject }); }),
        mounted: () => true,
        ready: () => st.ready,
        config: () => st.config,
        started: async (init, notice) => {
            did.push('started');
            Object.assign(st, { ready: true, config: init.configuration, user: init.user, notice });
        },
        startFailed: (text) => { did.push('startFailed'); st.failure = text; },
        startingAgain: (start) => { did.push('startingAgain'); start(); },
        switched: (start) => { did.push('switched'); start(); },
        take: (init, notice, said, done) => {
            did.push(`take ${init.configuration.maxPens}`);
            if (st.notice === said) st.notice = null;
            Object.assign(st, { config: init.configuration, user: init.user, notice: notice ?? st.notice });
            done();
        },
        clearReads: () => did.push('clearReads'),
        readTagInfo: () => did.push('readTagInfo'),
        readData: (force) => did.push(`readData ${force ? 'all' : 'missing'}`),
        alarmsSwitched: () => did.push('alarmsSwitched'),
        loadCharts: () => did.push('loadCharts')
    };
    const link = new ConfigLink(host);
    return { link, sent, did, st };
}

const settle = async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve();
};

/** A chart started under `c`. */
async function started(c = config()) {
    const h = harness();
    void h.link.start();
    h.sent[0].resolve({ user: 'alice', configuration: c });
    await settle();
    h.did.length = 0;
    return h;
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

describe('the start', () => {
    test('init in: the chart starts under it, its problem said', async () => {
        const h = harness();
        void h.link.start();
        expect(h.sent).toHaveLength(1);
        h.sent[0].resolve({ user: 'alice', configuration: config({ exists: false, name: 'gone' }) });
        await settle();
        expect(h.did).toEqual(['started']);
        expect(h.st.notice).toEqual({ kind: 'error', text: "No configuration named 'gone'." });
    });

    test('a start that did not come through is made again after the backoff; a refusal is said and not', async () => {
        const h = harness();
        void h.link.start();
        h.sent[0].reject(new GatewayError('busy', 'The gateway is busy.'));
        await settle();
        expect(h.did).toEqual(['startFailed']);
        expect(h.st.failure).toBe('The gateway is busy. Trying again in 10 s.');
        jest.advanceTimersByTime(9_999);
        expect(h.sent).toHaveLength(1);
        jest.advanceTimersByTime(1);
        expect(h.did).toEqual(['startFailed', 'startingAgain']);
        expect(h.sent).toHaveLength(2);
        // (The second waits twice as long.)
        h.sent[1].reject(new GatewayError('timeout', 'No answer in time.'));
        await settle();
        expect(h.st.failure).toBe('No answer in time. Trying again in 20 s.');
        jest.advanceTimersByTime(20_000);
        h.sent[2].reject(new GatewayError('forbidden', 'Not allowed.'));
        await settle();
        expect(h.st.failure).toBe('Not allowed.');
        jest.advanceTimersByTime(120_000);
        expect(h.sent).toHaveLength(3);
    });

    test('a switch while a start is on its way: that start ends, the new one starts; a retry owed before is dropped', async () => {
        const h = harness();
        void h.link.start();
        h.sent[0].reject(new GatewayError('busy', 'The gateway is busy.'));
        await settle();
        h.link.switchConfiguration();
        expect(h.sent).toHaveLength(2);
        jest.advanceTimersByTime(60_000);
        expect(h.sent).toHaveLength(2);
        const late = harness();
        void late.link.start();
        late.link.switchConfiguration();
        late.sent[0].resolve({ user: 'alice', configuration: config({ name: 'old' }) });
        late.sent[1].resolve({ user: 'alice', configuration: config({ name: 'new' }) });
        await settle();
        expect(late.did).toEqual(['switched', 'started']);
        expect(late.st.config?.name).toBe('new');
    });
});

describe('a change on the gateway', () => {
    test('taken in place: the tag tree starts again, the tag info is read again, the data follows the limits, the list is read', async () => {
        const h = await started();
        const tree = h.link.treeGeneration;
        const gen = h.link.generation;
        void h.link.changed();
        h.sent[1].resolve({ user: 'alice', configuration: config({ maxPens: 2 }) });
        await settle();
        expect(h.did).toEqual(['take 2', 'readTagInfo', 'readData missing', 'loadCharts']);
        expect(h.link.treeGeneration).toBe(tree + 1);
        expect(h.link.generation).toBe(gen);
    });

    test('another chart table, or a configuration that came or went, is a switch of configuration', async () => {
        for (const after of [config({ chartTable: 't2' }), config({ exists: false })]) {
            const h = await started();
            const gen = h.link.generation;
            void h.link.changed();
            h.sent[1].resolve({ user: 'alice', configuration: after });
            await settle();
            expect(h.did[0]).toBe('switched');
            expect(h.link.generation).toBe(gen + 1);
            // (The start under it is made at once.)
            expect(h.sent).toHaveLength(3);
        }
    });

    test('a chart still starting starts again', async () => {
        const h = harness();
        void h.link.start();
        void h.link.changed();
        expect(h.did).toEqual(['switched']);
        expect(h.sent).toHaveLength(2);
    });

    test('the newest read wins: an older answer that comes later is dropped', async () => {
        const h = await started();
        void h.link.changed();
        void h.link.changed();
        h.sent[2].resolve({ user: 'alice', configuration: config({ maxPens: 3 }) });
        await settle();
        h.sent[1].resolve({ user: 'alice', configuration: config({ maxPens: 5 }) });
        await settle();
        expect(h.did.filter((d) => d.startsWith('take'))).toEqual(['take 3']);
        expect(h.st.config?.maxPens).toBe(3);
    });

    test('a read that did not come through is made again after the backoff; a newer change replaces it', async () => {
        const h = await started();
        void h.link.changed();
        h.sent[1].reject(new GatewayError('busy', 'The gateway is busy.'));
        await settle();
        expect(h.did).toEqual([]);
        jest.advanceTimersByTime(10_000);
        expect(h.sent).toHaveLength(3);
        h.sent[2].reject(new GatewayError('timeout', 'No answer in time.'));
        await settle();
        // (A newer change while the next one waits: read now, the wait dropped.)
        void h.link.changed();
        expect(h.sent).toHaveLength(4);
        jest.advanceTimersByTime(60_000);
        expect(h.sent).toHaveLength(4);
        h.sent[3].resolve({ user: 'alice', configuration: config({ maxPens: 4 }) });
        await settle();
        expect(h.did[0]).toBe('take 4');
    });

    test('a switch of configuration drops a change read on its way', async () => {
        const h = await started();
        void h.link.changed();
        h.link.switchConfiguration();
        h.sent[1].resolve({ user: 'alice', configuration: config({ maxPens: 1 }) });
        await settle();
        expect(h.did.some((d) => d.startsWith('take'))).toBe(false);
    });

    test('a moved read revision clears what was read and reads it all again, the chart kept', async () => {
        const h = await started(config({ readRevision: 'r1' }));
        void h.link.changed();
        h.sent[1].resolve({ user: 'alice', configuration: config({ readRevision: 'r2' }) });
        await settle();
        expect(h.did).toEqual(['take 8', 'clearReads', 'readTagInfo', 'readData all', 'loadCharts']);
        // The same revision: nothing cleared, the tag info still read again.
        h.did.length = 0;
        void h.link.changed();
        h.sent[2].resolve({ user: 'alice', configuration: config({ readRevision: 'r2', maxPens: 6 }) });
        await settle();
        expect(h.did).toEqual(['take 6', 'readTagInfo', 'readData missing', 'loadCharts']);
    });

    test('a gateway that says no read revision: every change counts as one of what may be read', async () => {
        expect(readPolicyChanged(config({ readRevision: undefined }), config({ readRevision: undefined }))).toBe(true);
        expect(readPolicyChanged(config({ readRevision: 'a' }), config({ readRevision: undefined }))).toBe(true);
        expect(readPolicyChanged(config({ readRevision: undefined }), config({ readRevision: 'a' }))).toBe(true);
        expect(readPolicyChanged(config({ readRevision: 'a' }), config({ readRevision: 'a' }))).toBe(false);
        expect(readPolicyChanged(null, config())).toBe(true);
        const h = await started(config({ readRevision: undefined }));
        void h.link.changed();
        h.sent[1].resolve({ user: 'alice', configuration: config({ readRevision: undefined, maxExportPoints: 5 }) });
        await settle();
        expect(h.did).toContain('clearReads');
    });

    test('the alarm overlay that came is read; the problem said before goes once the configuration is fixed', async () => {
        const h = await started(config({ problem: 'Maximum Pens is not a number.' }));
        expect(h.st.notice?.text).toBe('Maximum Pens is not a number.');
        void h.link.changed();
        h.sent[1].resolve({ user: 'alice', configuration: config({ alarms: true }) });
        await settle();
        expect(h.did).toContain('alarmsSwitched');
        expect(h.st.notice).toBeNull();
    });
});

describe('init as the chart takes it', () => {
    test('the configuration\'s tags with their white space as the gateway reads a tag, one per spelling', () => {
        const init = { user: {}, configuration: { chartTags: ['Line\u00a01', ' Quality ', 'line 1', '', 'Energy'] } } as unknown as Init<unknown>;
        expect(asRead(init).configuration.chartTags).toEqual(['Line 1', 'Quality', 'Energy']);
        const none = { user: {}, configuration: {} } as unknown as Init<unknown>;
        expect(asRead(none)).toBe(none);
    });
});
