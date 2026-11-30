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
