/**
 * Favourite charts: the star on a saved chart, the Favourites section of the chart list and
 * the count of people who starred a shared chart. The gateway decides who may star and what
 * a favourite that cannot be opened says; this only words and orders it. Pure.
 */

import { formatBoxTime } from './format';

/** What the list knows of a chart's star. */
export interface Starred {
    id: string;
    title: string;
    /** The session user starred it. */
    starred?: boolean;
    /** How many people starred it: only for a shared chart, else null. */
    stars?: number | null;
}

/** Why a favourite cannot be opened, as the gateway says it. */
export type FavouriteStatus = 'ok' | 'removed' | 'noAccess' | 'notFound';

export interface Favourite<T extends Starred> {
    id: string;
    status: FavouriteStatus;
    starredAt: number;
    /** A removed chart: when it was deleted (the only thing told of it). */
    removedAt?: number;
    /** Only when the user may open it. */
    chart?: T;
}

/**
 * A favourite the user can no longer open, by status. Never its title: the gateway does not
 * send it, and the words do not depend on it.
 */
export function unavailable(status: FavouriteStatus | string): { title: string; why: string } {
    switch (status) {
        case 'removed':
            return { title: 'Removed chart', why: 'Its owner or an admin deleted it.' };
        case 'noAccess':
            return { title: 'No access', why: 'It is no longer shared with you.' };
        default:
            return { title: 'Chart not found', why: 'There is no chart with this id here.' };
    }
}

/**
 * When, for a star that cannot be opened: when its chart was deleted (a removed one) and when it
 * was starred, so two such rows can be told apart ("Deleted Fri 27 Nov 21:30:05. Starred Mon 23
 * Nov 10:12:40", the seconds when not 0). Nothing of the chart itself.
 */
export function goneWhen(f: Pick<Favourite<Starred>, 'status' | 'starredAt' | 'removedAt'> & { id: string }, tz: string, now: number): string {
    const parts: string[] = [];
    // (To the second: stars given or charts deleted in one minute are still told apart.)
    if (f.status === 'removed' && f.removedAt) parts.push(`Deleted ${formatBoxTime(f.removedAt, tz, now, true)}.`);
    if (f.starredAt > 0) parts.push(`Starred ${formatBoxTime(f.starredAt, tz, now, true)}.`);
    return parts.join(' ');
}

/**
 * The stars "Clear removed" takes off: those of charts deleted more than `restoreDays` ago and of ids
 * no chart has. A star without access stays, as its chart may be shared with the user again, and so
 * does one of a chart deleted lately, which its owner or an admin may still restore with every star.
 */
export function clearable(favs: Array<Pick<Favourite<Starred>, 'id' | 'status' | 'removedAt'>>, now: number,
    restoreDays: number): string[] {
    const restorable = (f: Pick<Favourite<Starred>, 'removedAt'>) => typeof f.removedAt === 'number'
        && f.removedAt > now - restoreDays * 86_400_000;
    return favs.filter((f) => (f.status === 'removed' && !restorable(f)) || f.status === 'notFound').map((f) => f.id);
}

/** "Starred by 3 people"; null when there is no count to tell (a private chart, or none yet). */
export function starsText(stars: number | null | undefined): string | null {
    if (stars == null || stars <= 0) return null;
    return `Starred by ${stars.toLocaleString('en')} ${stars === 1 ? 'person' : 'people'}`;
}

/**
 * Where a star change is: on its way to the gateway (`pending`, the star already shows what was
 * asked), or refused (`failed`, the star back as it was, with why).
 */
export type StarStatus = { pending: true } | { failed: string };

/** The star button's words: what a click does, or why it cannot; while a change is on its way or after it failed, that. */
export function starAction(starred: boolean, canStar: boolean, status?: StarStatus): string {
    if (!canStar) return 'Sign in to star charts';
    if (status && 'pending' in status) return starred ? 'Adding to your favourites…' : 'Removing from your favourites…';
    if (status && 'failed' in status) return `Not saved: ${status.failed} Click to try again.`;
    return starred ? 'Remove from favourites' : 'Add to favourites';
}

/**
 * A star change not yet answered by the gateway, kept in the tab's session storage: Perspective sends
 * a component's event a few milliseconds after the click, so a reload right after it can drop the
 * request before it leaves the page. The chart that starts next in the tab sends it again (starring
 * is the same however often it is asked), for the same user (identity source and username, as the
 * gateway names a chart's user) and configuration only.
 */
export interface StarWish {
    /** The identity source the user signed in through. */
    source: string;
    user: string;
    config: string;
    id: string;
    on: boolean;
    /** Taken off by Clear removed: the gateway takes it off only when its chart cannot come back. */
    removedOnly?: boolean;
    /** When it was asked, ms. */
    at: number;
}

/** The session storage key of the wishes not yet answered. */
export const STAR_WISHES_KEY = 'pcu-star-wishes';
/** A wish older than this is not sent again (the page was left long ago, or the gateway refused it). */
export const STAR_WISH_TTL = 2 * 60_000;

/** A signed-in user as the gateway tells them apart: identity source and username. */
export interface StarUser {
    source: string;
    user: string;
}

const sameUser = (w: StarWish, who: StarUser) => w.source === who.source && w.user === who.user;
const sameChart = (w: StarWish, who: StarUser, config: string, id: string) => sameUser(w, who) && w.config === config && w.id === id;

/**
 * The wishes kept, as stored: those still young enough; anything else in the storage is no wish
 * (also one kept before wishes named the identity source). Never throws.
 */
export function readWishes(raw: string | null | undefined, now: number): StarWish[] {
    let list: unknown;
    try {
        list = JSON.parse(raw ?? '[]');
    } catch {
        return [];
    }
    if (!Array.isArray(list)) return [];
    return list.filter((w): w is StarWish => !!w && typeof w === 'object' && typeof w.source === 'string' && typeof w.user === 'string'
        && typeof w.config === 'string'
        && typeof w.id === 'string' && typeof w.on === 'boolean' && typeof w.at === 'number' && now - w.at >= 0 && now - w.at <= STAR_WISH_TTL);
}

/** The wishes with this one in place of any earlier one for its chart (the last click wins). */
export function withWish(list: StarWish[], wish: StarWish): StarWish[] {
    return [...list.filter((w) => !sameChart(w, wish, wish.config, wish.id)), wish];
}

/** The wishes without the one for this chart, once the gateway answered it (or refused it). */
export function withoutWish(list: StarWish[], who: StarUser, config: string, id: string): StarWish[] {
    return list.filter((w) => !sameChart(w, who, config, id));
}

/** The wishes this user (of this identity source) made on charts of this configuration. */
export function wishesFor(list: StarWish[], who: StarUser, config: string): StarWish[] {
    return list.filter((w) => sameUser(w, who) && w.config === config);
}

/** Charts by title, ignoring case. */
export function byTitle<T extends Starred>(items: T[]): T[] {
    return [...items].sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }) || a.id.localeCompare(b.id));
}

/** Charts by star count, the most first, then by title. */
export function byStars<T extends Starred>(items: T[]): T[] {
    return [...items].sort((a, b) => (b.stars ?? 0) - (a.stars ?? 0)
        || a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }) || a.id.localeCompare(b.id));
}

/**
 * The Favourites section: the ones the user may open, in the list's order (`order`, by title
 * when none is given), then the ones that cannot be opened, as the gateway ordered them. A
 * filter matches the open ones by their text and leaves out the others (they have no text to match).
 */
export function favouriteRows<T extends Starred>(favs: Favourite<T>[], order: (charts: T[]) => T[] = byTitle,
    matches: (c: T) => boolean = () => true, filtering = false): Favourite<T>[] {
    const open = favs.filter((f) => f.status === 'ok' && f.chart && matches(f.chart));
    const byId = new Map(open.map((f) => [f.id, f]));
    const sorted = order(open.map((f) => f.chart!)).map((c) => byId.get(c.id)!);
    return filtering ? sorted : [...sorted, ...favs.filter((f) => f.status !== 'ok' || !f.chart)];
}

/**
 * The list after a star was given or taken off, before the gateway's new list arrives: the
 * chart's mark, its count (when there is one to show), and its place in Favourites (starred at `now`).
 */
export function applyStar<T extends Starred>(charts: T[], favs: Favourite<T>[], id: string, starred: boolean, now: number,
    stars?: number | null): { charts: T[]; favourites: Favourite<T>[] } {
    const count = (c: T): number | null | undefined => stars !== undefined ? stars
        : c.stars == null || !!c.starred === starred ? c.stars : Math.max(0, c.stars + (starred ? 1 : -1));
    const next = charts.map((c) => c.id === id ? { ...c, starred, stars: count(c) } : c);
    let favourites = favs.map((f) => f.id === id && f.chart ? { ...f, chart: { ...f.chart, starred, stars: count(f.chart) } } : f);
    if (!starred) {
        favourites = favourites.filter((f) => f.id !== id);
    } else if (!favourites.some((f) => f.id === id)) {
        const chart = next.find((c) => c.id === id);
        if (chart) favourites = [{ id, status: 'ok', starredAt: now, chart }, ...favourites];
    }
    return { charts: next, favourites };
}

/** The gateway's answer to a star or unstar. */
export interface StarReply {
    starred: boolean;
    /** How many people starred it now (null: not a shared chart); absent when the gateway could not count them. */
    stars?: number | null;
}

/** How a star change ended: the gateway's answer, or why it failed (and what was asked). */
export type StarOutcome = { reply: StarReply } | { error: unknown; on: boolean };

/**
 * Star changes, one request at a time per chart. A click while a request for that chart is on
 * its way waits for it, and the last click wins: an answer to an earlier wish is never shown
 * (it would undo the newer one), the wish is sent again instead. `settled` hears only the
 * answer that matches what the user wants now.
 */
export class StarQueue {
    private wanted = new Map<string, boolean>();
    private sending = new Set<string>();
    private changes = 0;
    private closed = false;

    constructor(private readonly send: (id: string, on: boolean) => Promise<StarReply>,
        private readonly settled: (id: string, outcome: StarOutcome) => void) {}

    /** The user wants the chart starred, or not. */
    set(id: string, on: boolean): void {
        if (this.closed) return;
        this.changes++;
        this.wanted.set(id, on);
        if (!this.sending.has(id)) void this.flush(id);
    }

    /**
     * Counts every wish and every answer: a list of charts read before the latest of them may
     * show an older star, so it is not shown.
     */
    get revision(): number {
        return this.changes;
    }

    /** A star change is on its way. */
    get busy(): boolean {
        return this.sending.size > 0;
    }

    /** A star change for this chart is asked and not answered yet. */
    pending(id: string): boolean {
        return this.wanted.has(id);
    }

    /**
     * Nothing more is sent (the chart switched to another configuration, whose queue is another):
     * a request on its way is still answered to `settled`, a later click waiting for it is dropped.
     */
    close(): void {
        this.closed = true;
    }

    private async flush(id: string): Promise<void> {
        const on = this.wanted.get(id)!;
        this.sending.add(id);
        let outcome: StarOutcome;
        try {
            outcome = { reply: await this.send(id, on) };
        } catch (error) {
            outcome = { error, on };
        }
        this.sending.delete(id);
        if (this.closed) {
            this.wanted.delete(id);
            this.settled(id, outcome);
            return;
        }
        if (this.wanted.get(id) !== on) {
            // Changed while this was on its way: the newer wish goes now, this answer is old.
            void this.flush(id);
            return;
        }
        this.wanted.delete(id);
        this.changes++;
        this.settled(id, outcome);
    }
}
