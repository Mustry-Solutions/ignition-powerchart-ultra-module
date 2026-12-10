/**
 * What a failed request says: its text, and the gateway's code for it. Read from any error
 * (no dependence on the delegate's error class, so the loaders are tested without it).
 */

/** The error's text. */
export function errorText(e: unknown): string {
    return e instanceof Error ? e.message : String(e);
}

/** A gateway refusal's code (such as 'stale', 'notFound', 'busy'), or '' when it has none. */
export function codeOf(e: unknown): string {
    const c = (e as { code?: unknown } | null)?.code;
    return typeof c === 'string' ? c : '';
}

/** A number the gateway said beside a failure's message (`detail`), else null. */
export function detailNumber(e: unknown, key: string): number | null {
    const d = (e as { detail?: unknown } | null)?.detail;
    const v = d && typeof d === 'object' ? (d as Record<string, unknown>)[key] : undefined;
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/**
 * The codes of a read that did not come through this time (the gateway busy, the historian or the
 * gateway not answering in time): read again after the backoff, unlike a refusal.
 */
export const TRANSIENT = ['busy', 'timeout'];

/** The wait before a read that did not come through is made again: 10 s, then twice as long each time, up to a minute. */
export const backoff = (failures: number): number => Math.min(60_000, 10_000 * 2 ** Math.min(failures, 3));

/**
 * A chart's start (its `init`) that failed: made again after the backoff when it did not come
 * through this time (TRANSIENT, the connection to the gateway dropped, the chart not started on
 * the gateway yet), with what the chart says meanwhile; null for a refusal, said as it is.
 */
export function startAgain(e: unknown, failures: number): { wait: number; text: string } | null {
    if (![...TRANSIENT, 'offline', 'notConfigured'].includes(codeOf(e))) return null;
    const wait = backoff(failures);
    return { wait, text: `${errorText(e)} Trying again in ${Math.round(wait / 1000)} s.` };
}

/**
 * The requests that change something on the gateway, by where the user sees whether it was made:
 * one the browser stopped waiting for may still have been made, so its timeout says where to look
 * before trying again. The saved-chart writes are the gateway's own list
 * (`SavedChartRequests.writes`, whose `MAY_BE_DONE` says the same at its deadline); the note writes
 * are stored in a tag's historian.
 */
export const WRITES: Readonly<Record<string, 'Charts tab' | 'notes list'>> = {
    'charts.create': 'Charts tab', 'charts.update': 'Charts tab', 'charts.delete': 'Charts tab', 'charts.restore': 'Charts tab', 'charts.star': 'Charts tab',
    'notes.save': 'notes list', 'notes.delete': 'notes list'
};

/** What a request `op` the browser stopped waiting for says (a write: that it may still have been made, and where to look). */
export function timeoutText(op: string): string {
    const where = Object.prototype.hasOwnProperty.call(WRITES, op) ? WRITES[op] : null;
    return where ? `The gateway did not answer in time: it may still have been made. Look at the ${where} before you try again.`
        : 'The gateway did not answer in time.';
}
