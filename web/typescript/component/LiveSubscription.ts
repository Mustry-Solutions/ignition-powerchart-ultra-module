/**
 * A chart's live subscription on the gateway: which pens are subscribed and in which generation,
 * the numbered messages and their heartbeat (a number skipped or a long silence: values may have
 * been lost), and subscribing again (a silence, a subscription that failed). What the values do
 * on screen, merged with the history, is HistoryLoader's; it gives this class the pens to
 * subscribe and is told what happened. No React and no browser APIs beyond timers.
 */
import { backoff, codeOf, errorText } from './errors';
import { LoadCount } from './LoadCount';

/**
 * Longest time without a live message (the gateway sends one at least every 5 seconds while
 * anything is subscribed) before live values may have been lost: the connection dropped, the
 * computer slept.
 */
export const LIVE_LATE_MS = 20_000;

/** A pen subscribed: its key and its tag. */
export interface LivePen {
    id: string;
    path: string;
}

/** The gateway's answer to a live subscription (perspective/LiveRequests). */
interface LiveAnswer {
    gen?: number;
    /** False: an older load's, not made. */
    applied?: boolean;
    subscribed?: number;
    /** The keys of the pens it did not subscribe. */
    refused?: unknown[];
}

export interface LiveHost {
    request<T = unknown>(op: string, payload: Record<string, unknown>): Promise<T>;
    mounted(): boolean;
    toast(text: string): void;
    /** Live values may have been lost (a message number skipped, a long silence): the history is read again. */
    lost(): void;
    /** Subscribe again, as a new generation, the pens the chart needs now. */
    resubscribe(): void;
    /** Pens the gateway would not subscribe: each says so. */
    refused(keys: string[]): void;
    /** Pens whose subscription failed: each says so (it is tried again here). */
    failed(keys: string[]): void;
}

export class LiveSubscription {
    constructor(private host: LiveHost, private count: LoadCount) {}

    private gen = 0;
    /** Counts chart changes (reset), part of the subscription's key. */
    private resets = 0;
    /** The pens (and the chart they were for) and the interval last subscribed (see sync). */
    private pensKey = '';
    private interval = 0;
    /**
     * Per pen, the tag its live values are for and the generation that subscribed it: a batch of
     * that generation or later is for this pen, also when the set changed since (a pen added
     * beside it), so no value of a pen that stays subscribed is lost to a change of the set.
     */
    private subs: Record<string, { path: string; since: number }> = {};
    /** The number of the last live message (see heard), null before the first one. */
    private n: number | null = null;
    /** When the last live message came, or the subscription was made. */
    private at = 0;
    /** Live messages are expected: pens are subscribed. */
    private expect = false;
    /** No live message came for longer than LIVE_LATE_MS: the next one reads the history again. */
    private late = false;
    private watch: ReturnType<typeof setInterval> | undefined;
    private resubscribedAt = 0;
    private retries = 0;
    private retry: ReturnType<typeof setTimeout> | null = null;

    /** Another chart is on screen: its pens are subscribed anew, none of the old ones' values is theirs. */
    reset(): void {
        this.resets++;
        this.subs = {};
    }

    /** The component goes away: timers stop, and the subscription ends. */
    dispose(): void {
        if (this.retry) clearTimeout(this.retry);
        this.retry = null;
        this.watchLive(false);
        if (this.pensKey) {
            this.host.request('live', { loadId: this.count.loadId, gen: this.nextGen(), pens: [] }).catch(() => undefined);
        }
    }

    /**
     * Subscribes these pens (none when the chart is not live). A new set of pens is a new
     * generation, as is switching between timed and responsive delivery. A zoom changes only the
     * timed interval, so it uses the same generation. `again`: sent again as a new generation (a failed subscription is retried). False:
     * nothing to send, the same pens and interval are subscribed already.
     */
    sync(pens: LivePen[], interval: number, again = false): boolean {
        const pensKey = JSON.stringify([this.resets, pens.map((p) => [p.id, p.path])]);
        const newGeneration = again || pensKey !== this.pensKey || (interval === 0) !== (this.interval === 0);
        if (!newGeneration && interval === this.interval) return false;
        this.pensKey = pensKey;
        this.interval = interval;
        if (newGeneration) {
            this.gen = this.nextGen();
            const subs: Record<string, { path: string; since: number }> = {};
            for (const p of pens) {
                const was = this.subs[p.id];
                subs[p.id] = was && was.path === p.path ? was : { path: p.path, since: this.gen };
            }
            this.subs = subs;
        }
        // Messages are expected from now on while pens are subscribed (the first within a heartbeat).
        if (pens.length && !this.expect) {
            this.at = Date.now();
            this.late = false;
        }
        this.expect = pens.length > 0;
        this.watchLive(this.expect);
        const gen = this.gen;
        this.host.request<LiveAnswer>('live', { loadId: this.count.loadId, gen, pens: pens.map((p) => ({ key: p.id, path: p.path })), interval })
            .then((a) => {
                if (gen !== this.gen || a?.applied === false) return;
                // (The pens the gateway would not subscribe, of this generation as it was applied.)
                if (Array.isArray(a?.refused)) this.refused(a.refused, gen);
                // Not one pen subscribed (every one refused): the gateway sends no message, so
                // none is expected and the silence is not a lost connection.
                if (a?.subscribed === 0 && this.expect) {
                    this.expect = false;
                    this.watchLive(false);
                }
            }, (e) => {
                if (gen !== this.gen) return;
                // A refusal (too many pens, no configuration) says why and is not retried;
                // a lost connection or a gateway error is.
                const code = codeOf(e) || 'error';
                if (['error', 'offline', 'timeout', 'busy'].includes(code)) this.failed(pens.map((p) => p.id));
                else this.host.toast(`Live values are off: ${errorText(e)}`);
            });
        return true;
    }

    /** Whether a batch of generation `gen` is for this pen as it is subscribed now (see subs). */
    owns(key: string, gen: number): boolean {
        const sub = this.subs[key];
        return !!sub && gen >= sub.since;
    }

    /**
     * A live message came (numbered `n` by the gateway). A number skipped (a message lost on the
     * way, or the gateway's end of the chart started anew), or a message after a long silence (a
     * connection lost, the computer asleep), means values may be missing that no later message
     * brings: the host reads the history again.
     */
    heard(n: number | undefined): void {
        const now = Date.now();
        const skipped = n !== undefined && this.n !== null && n !== this.n + 1;
        const late = this.late || now - this.at > LIVE_LATE_MS;
        if (n !== undefined) this.n = n;
        this.at = now;
        this.late = false;
        if ((skipped || late) && this.expect) this.host.lost();
    }

    /** Values came again for a pen whose subscription had failed: the next failure waits 10 s again. */
    working(): void {
        this.retries = 0;
    }

    /** Live values for these pens could not be subscribed: shown on the pens, tried again (10 s, then up to a minute). */
    failed(keys: string[]): void {
        if (!this.host.mounted()) return;
        this.host.failed(keys);
        if (this.retry) return;
        const wait = backoff(this.retries);
        this.retries++;
        this.retry = setTimeout(() => {
            this.retry = null;
            if (!this.host.mounted()) return;
            this.host.resubscribe();
        }, wait);
    }

    /** The pens of generation `gen` the gateway would not subscribe that are still subscribed by it. */
    private refused(keys: unknown[], gen: number) {
        const mine = keys.filter((k): k is string => typeof k === 'string' && !!this.subs[k] && gen >= this.subs[k].since);
        if (!mine.length || !this.host.mounted()) return;
        this.host.refused(mine);
    }

    /** While pens are subscribed, checks every few seconds that live messages still come. */
    private watchLive(on: boolean): void {
        if (!on) {
            clearInterval(this.watch);
            this.watch = undefined;
            return;
        }
        if (this.watch !== undefined) return;
        this.watch = setInterval(() => {
            const now = Date.now();
            if (!this.host.mounted() || !this.expect || now - this.at <= LIVE_LATE_MS) return;
            this.late = true;
            // (The gateway's end may have lost the subscription: made again, at most every
            // LIVE_LATE_MS; the first message after it reads the history again.)
            if (now - this.resubscribedAt > LIVE_LATE_MS) {
                this.resubscribedAt = now;
                this.host.resubscribe();
            }
        }, 5000);
    }

    /** Live subscriptions are counted per load as well (see LoadCount): never by the clock. */
    private nextGen(): number {
        return this.gen + 1;
    }
}
