/**
 * A chart's link to its configuration on the gateway: the start (its `init`, made again after the
 * backoff when it did not come through), a switch of configuration (the component's
 * `configuration` prop changed, or a change on the gateway made the configuration come or go or
 * moved its chart table) and a change taken in place (`configChanged`: `init` read again, only the
 * newest read taken, the chart on screen kept). It counts the configurations the chart switched to
 * (`generation`: a reply for one before is dropped) and the side panel's tag trees
 * (`treeGeneration`: its tree and search start again on a switch and on every change taken in
 * place), and decides what a change in place reads again: the tag info every time (also of tags
 * whose read failed), and everything read under the configuration's read policy (history, bars,
 * comparisons, notes, alarms, tag info) when its `readRevision` moved. The chart gives it a host;
 * no React, so it is tested on its own.
 */
import { configChange, configProblem } from '../chart/actions';
import { squeeze } from '../chart/tagInput';
import { errorText, startAgain } from './errors';

/** A configuration as `init` describes it to the chart. */
export interface ConfigInfo {
    name: string;
    exists: boolean;
    savesCharts: boolean;
    /** The chart table configured, as an opaque text (null: none; see configChange). */
    chartTable?: string | null;
    /**
     * What the configuration's reads are allowed and where alarms come from (its roots,
     * historians, alarm journal), as an opaque text that changes with them. Absent: not said, so
     * every change taken in place counts as one of them (readPolicyChanged).
     */
    readRevision?: string;
    problem?: string;
    /** The configuration's limits; null: no limit (pens: the gateway's limit, see penLimit). */
    maxPens: number | null;
    /** The most pens a chart may have here, as the gateway counts. */
    penLimit: number;
    maxRangeMs: number | null;
    maxExportPoints: number | null;
    alarms: boolean;
    /** State colours for every chart of the configuration, as "Cleaning = #2f6fb0" lines. */
    stateColors?: string[];
    /** The tags the configuration offers for saved charts, listed first. */
    chartTags?: string[];
    /** Users may tag charts with tags of their own (else only those offered); absent: they may. */
    usersCreateTags?: boolean;
}

/** What `init` answers: the session's user and the configuration. */
export interface Init<U> {
    user: U;
    configuration: ConfigInfo;
}

/**
 * `init` as the chart takes it: the configuration's tags with their white space as the gateway reads
 * a tag (`squeeze`, as `ChartTags.squeeze`), the empty ones left out, one per spelling ignoring case.
 */
export function asRead<U>(init: Init<U>): Init<U> {
    const c = init?.configuration;
    if (!c || !Array.isArray(c.chartTags)) return init;
    const seen = new Set<string>();
    const chartTags = c.chartTags.filter((t): t is string => typeof t === 'string').map(squeeze)
        .filter((t) => t && !seen.has(t.toLocaleLowerCase()) && !!seen.add(t.toLocaleLowerCase()));
    return { ...init, configuration: { ...c, chartTags } };
}

/** What the chart says of its configuration's problem. */
export interface ConfigNotice {
    kind: 'error';
    text: string;
}

/**
 * Whether what the chart read under `before` may no longer be what `after` allows: its read
 * revision moved, or either does not say one.
 */
export function readPolicyChanged(before: ConfigInfo | null, after: ConfigInfo): boolean {
    return before?.readRevision === undefined || after.readRevision === undefined || before.readRevision !== after.readRevision;
}

/** What the chart says of a configuration: its problem, else nothing. */
function noticeOf(c: ConfigInfo): ConfigNotice | null {
    const problem = configProblem(c);
    return problem ? { kind: 'error', text: problem } : null;
}

export interface ConfigHost<U> {
    request<T>(op: 'init'): Promise<T>;
    mounted(): boolean;
    /** The chart has started (else it is starting, or its start failed). */
    ready(): boolean;
    /** The configuration the chart took last. */
    config(): ConfigInfo | null;
    /**
     * `init` came in for a start: the chart takes the user and configuration and starts under
     * them. `current`: false once a switch took over from this start.
     */
    started(init: Init<U>, notice: ConfigNotice | null, current: () => boolean): Promise<void>;
    /** The start did not come through: `text` says why (and that it is made again, when it is). */
    startFailed(text: string): void;
    /** The start is made again after the backoff: the chart says it is starting, then `start`. */
    startingAgain(start: () => void): void;
    /**
     * A switch of configuration: nothing read or asked under the old one stays (the chart on
     * screen does, unsaved), then `start`.
     */
    switched(start: () => void): void;
    /**
     * A change taken in place: the user and configuration, the configuration's problem said (in
     * place of `said`, what was said of it before), the chart on screen cut when it no longer fits;
     * `done` once that applied.
     */
    take(init: Init<U>, notice: ConfigNotice | null, said: ConfigNotice | null, done: () => void): void;
    /**
     * What was read under the read policy before goes (history, bars, comparisons, notes, alarms,
     * tag info, replies on their way too), the chart's settings kept.
     */
    clearReads(): void;
    /** The chart's tag info read again, every tag (also one whose read failed), with the limits it follows. */
    readTagInfo(): void;
    /** History, bars and live values follow the configuration now; `force`: all read again. */
    readData(force: boolean): void;
    /** The alarm overlay came or went. */
    alarmsSwitched(): void;
    /** The saved charts' list is read again. */
    loadCharts(): void;
}

export class ConfigLink<U> {
    constructor(private host: ConfigHost<U>) {}

    private gen = 0;
    private tree = 0;
    /** Starts in a row that did not come through, for the backoff, and the start made again after it. */
    private startFailures = 0;
    private startTimer: ReturnType<typeof setTimeout> | undefined;
    /** Counts the reads after the gateway said the configuration changed: only the newest is taken. */
    private reads = 0;
    private readTimer: ReturnType<typeof setTimeout> | undefined;
    private readFailures = 0;
    /** What the chart said of its configuration's problem, while it says it. */
    private said: ConfigNotice | null = null;

    /** Counts the configurations the chart switched to: a reply for one before is dropped. */
    get generation(): number {
        return this.gen;
    }

    /** Counts the tag trees: the side panel's tree and search start again when it moves on. */
    get treeGeneration(): number {
        return this.tree;
    }

    dispose(): void {
        clearTimeout(this.startTimer);
        clearTimeout(this.readTimer);
    }

    /** The chart starts: `init`, then the chart under it (host.started). */
    async start(): Promise<void> {
        // (A switch to another configuration while this one starts starts again: this start ends.)
        const gen = this.gen;
        const current = () => this.host.mounted() && gen === this.gen;
        let init: Init<U>;
        try {
            init = asRead(await this.host.request<Init<U>>('init'));
        } catch (e) {
            if (!current()) return;
            // (A start that did not come through this time is made again after the backoff, and says so.)
            const retry = startAgain(e, this.startFailures);
            this.host.startFailed(retry ? retry.text : errorText(e));
            if (retry) {
                this.startFailures++;
                clearTimeout(this.startTimer);
                this.startTimer = setTimeout(() => {
                    if (current()) this.host.startingAgain(() => void this.start());
                }, retry.wait);
            }
            return;
        }
        if (!current()) return;
        this.startFailures = 0;
        const notice = noticeOf(init.configuration);
        this.said = notice;
        await this.host.started(init, notice, current);
    }

    /**
     * The component's configuration is another one now (or the gateway's change made it come,
     * go or take another chart table): nothing read or asked under the old one stays, and the
     * chart starts again under the new one. A chart that had not started yet starts anew.
     */
    switchConfiguration(): void {
        this.gen++;
        this.tree++;
        // (A start made again after a failure, or a change read again, is this start now.)
        clearTimeout(this.startTimer);
        this.startFailures = 0;
        clearTimeout(this.readTimer);
        this.readFailures = 0;
        this.host.switched(() => void this.start());
    }

    /**
     * The gateway says the configuration the chart uses changed (`configChanged`): its init is read
     * again and taken in place (configChange): the user's permissions, the configuration's problem,
     * its limits, state colours, alarms and the saved charts' list, the chart on screen kept. The
     * tag tree starts again and the tag info is read again; what was read under another read
     * policy goes and is read again. A configuration that came or went, or whose chart table
     * changed, is a switch of configuration. A chart still starting starts again; a read that did
     * not come through is made again after the backoff.
     */
    async changed(): Promise<void> {
        if (!this.host.mounted()) return;
        clearTimeout(this.readTimer);
        if (!this.host.ready()) {
            this.switchConfiguration();
            return;
        }
        const gen = this.gen;
        const read = ++this.reads;
        const current = () => this.host.mounted() && gen === this.gen && read === this.reads;
        let init: Init<U>;
        try {
            init = asRead(await this.host.request<Init<U>>('init'));
        } catch (e) {
            if (!current()) return;
            const again = startAgain(e, this.readFailures);
            if (again) {
                this.readFailures++;
                this.readTimer = setTimeout(() => void this.changed(), again.wait);
            }
            return;
        }
        if (!current()) return;
        this.readFailures = 0;
        const before = this.host.config();
        const config = init.configuration;
        if (configChange(before, config) === 'switch') {
            this.switchConfiguration();
            return;
        }
        const policy = readPolicyChanged(before, config);
        const notice = noticeOf(config);
        const said = this.said;
        this.said = notice;
        // (Its roots, historians and the tags' history settings may be others now.)
        this.tree++;
        this.host.take(init, notice, said, () => {
            if (!this.host.mounted() || gen !== this.gen) return;
            if (policy) this.host.clearReads();
            this.host.readTagInfo();
            if (before?.alarms !== config.alarms) this.host.alarmsSwitched();
            // (Its limits may allow more or less: what is read follows the configuration now.)
            this.host.readData(policy);
            this.host.loadCharts();
        });
    }
}
