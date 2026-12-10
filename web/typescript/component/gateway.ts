/**
 * The browser end of the component's gateway delegate: requests are "request" events
 * ({ rid, op, ... }) answered by "response" events with the same rid; history arrives per
 * pen as "series" events and live values as "live" events. A "configChanged" event (no payload)
 * says the configuration the chart uses was changed on the gateway: the chart reads it again.
 */
import { AbstractUIElementStore, ComponentStoreDelegate, JsObject } from '@inductiveautomation/perspective-client';
import { timeoutText } from './errors';

export class GatewayError extends Error {
    /** What the gateway said beside its message (a refusal's `opensLostSince`, say), when it said anything. */
    constructor(public code: string, message: string, public detail: Record<string, unknown> | null = null) {
        super(message);
    }
}

type Pending = { resolve: (data: any) => void; reject: (e: GatewayError) => void; timer: number };

/** A live message: its values per pen, the generation it is for, pens refused or failed, and its number (from 1). */
export type LiveListener = (series: Record<string, unknown>, gen: number, refused: string[], failed: string[], n?: number, loadId?: string) => void;
/** One pen's history of a read: the read's number, the pen, its series, and the load of the component that asked (see HistoryLoader). */
export type SeriesListener = (seq: number, key: string, series: unknown, loadId?: string) => void;

/**
 * How long a request may take before the browser gives it up: longer than the gateway's own
 * deadline for a history request (120 s), itself longer than one historian read (90 s), so a pen
 * the historian does not answer for comes back as that pen's error before the request fails.
 */
export const REQUEST_TIMEOUT_MS = 150_000;


export class PowerChartDelegate extends ComponentStoreDelegate {
    private seq = 0;
    private pending = new Map<string, Pending>();
    private liveListeners = new Set<LiveListener>();
    private seriesListeners = new Set<SeriesListener>();
    private configListeners = new Set<() => void>();

    constructor(component: AbstractUIElementStore) {
        super(component);
    }

    request<T = any>(op: string, payload: Record<string, unknown> = {}, timeoutMs = REQUEST_TIMEOUT_MS): Promise<T> {
        const id = `r${++this.seq}`;
        return new Promise<T>((resolve, reject) => {
            const timer = window.setTimeout(() => {
                this.pending.delete(id);
                // (A write may still have been made: errors.ts WRITES.)
                reject(new GatewayError('timeout', timeoutText(op)));
            }, timeoutMs);
            this.pending.set(id, { resolve, reject, timer });
            try {
                this.fireEvent('request', { ...payload, rid: id, op } as JsObject);
            } catch (e) {
                window.clearTimeout(timer);
                this.pending.delete(id);
                reject(new GatewayError('offline', 'Not connected to the gateway.'));
            }
        });
    }

    onLive(listener: LiveListener): () => void {
        this.liveListeners.add(listener);
        return () => this.liveListeners.delete(listener);
    }

    onSeries(listener: SeriesListener): () => void {
        this.seriesListeners.add(listener);
        return () => this.seriesListeners.delete(listener);
    }

    /** The configuration the chart uses was changed on the gateway (its settings, or removed, or made). */
    onConfigChanged(listener: () => void): () => void {
        this.configListeners.add(listener);
        return () => this.configListeners.delete(listener);
    }

    handleEvent(eventName: string, eventObject: JsObject): void {
        if (eventName === 'configChanged') {
            this.configListeners.forEach((l) => l());
            return;
        }
        if (eventName === 'series') {
            const seq = Number(eventObject.seq);
            const key = String(eventObject.key);
            const loadId = typeof eventObject.loadId === 'string' ? eventObject.loadId : undefined;
            this.seriesListeners.forEach((l) => l(seq, key, eventObject.series, loadId));
            return;
        }
        if (eventName === 'response') {
            const id = String(eventObject.rid);
            const p = this.pending.get(id);
            if (!p) {
                return;
            }
            this.pending.delete(id);
            window.clearTimeout(p.timer);
            if (eventObject.ok) {
                p.resolve(eventObject.data);
            } else {
                const err = (eventObject.error ?? {}) as { code?: string; message?: string; detail?: unknown };
                const detail = err.detail && typeof err.detail === 'object' ? err.detail as Record<string, unknown> : null;
                p.reject(new GatewayError(err.code ?? 'error', err.message || 'The request failed.', detail));
            }
        } else if (eventName === 'live') {
            const series = (eventObject.series ?? {}) as Record<string, unknown>;
            const gen = Number(eventObject.gen ?? 0);
            const refused = Array.isArray(eventObject.refused) ? (eventObject.refused as unknown[]).map(String) : [];
            const failed = Array.isArray(eventObject.failed) ? (eventObject.failed as unknown[]).map(String) : [];
            const n = typeof eventObject.n === 'number' ? eventObject.n : undefined;
            const loadId = typeof eventObject.loadId === 'string' ? eventObject.loadId : undefined;
            this.liveListeners.forEach((l) => l(series, gen, refused, failed, n, loadId));
        }
    }
}
