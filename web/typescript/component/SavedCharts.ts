/**
 * The saved charts of a chart component: the list and the favourites, the saved chart on screen
 * (open, save, rename and share, delete, and whether it is still there) and its stars. It makes
 * the requests and keeps their answers in order: an answer about a chart that is no longer the
 * one on screen says so (`current`), a list read while a star change was on its way is not shown,
 * the last star click wins, and a star click not answered yet survives a reload of the tab. The
 * chart gives it a request function and its state; what an answer does on screen (a dialog, the
 * address, a toast) stays with the chart. No React and no browser APIs beyond session storage
 * (handed in), so its races are tested on their own.
 */
import { LOST_STATUSES, openChartGone, SavedTarget } from '../chart/actions';
import {
    applyStar, Favourite, readWishes, STAR_WISHES_KEY, StarOutcome, StarQueue, StarReply, StarStatus, StarUser, StarWish, wishesFor,
    withoutWish, withWish
} from '../chart/favourites';
import { cleanUpOf, type CleanUpTimes, type DeletedChart } from '../chart/chartList';
import { ReplyOrder } from '../chart/replyOrder';
import { ChartState } from '../chart/state';
import { backoff, codeOf, errorText } from './errors';

/** A saved chart as the Charts list and Favourites show it (the gateway's summary, without its state). */
export interface ChartSummary {
    id: string;
    title: string;
    /** Its tags (a chart from before tags: its folder as one). */
    tags: string[];
    visibility: string;
    roles: string[];
    owner: string;
    /** Who owns it, as an opaque key the list groups by (the same for each chart of one owner). */
    ownerKey?: string;
    mine: boolean;
    canEdit: boolean;
    /** The user may share it with others (else only make it private). */
    canShare?: boolean;
    /** The revision it is stored at. */
    revision?: number;
    createdAt?: number;
    updatedAt: number;
    /** Opens in the last 30 days and by how many people; when it was last opened (absent: not counted). */
    opens30?: number;
    viewers30?: number;
    lastOpened?: number | null;
    /** The session user starred it. */
    starred?: boolean;
    /** How many people starred it: a shared chart only, else null. */
    stars?: number | null;
}

/**
 * The saved chart on screen as a later answer about it tells it (the list, favourites, a check):
 * its star, and what the user may do with it now (own, change, share), which a role or configuration
 * changed meanwhile moves, so the toolbar offers what the gateway allows (chartActions). The state and revision it
 * was saved at, its title and sharing are kept: those follow a save or an open, and the draft on
 * screen is the chart's, untouched. The roles it is shared with go as the gateway tells them only
 * to who may change it: none for another reader, the answer's for the same revision.
 */
export function withAccess(saved: SavedChart, c: ChartSummary): SavedChart {
    const tellsRoles = c.canEdit || c.mine;
    // (Without its star, favourites could not be read: the star stays as it was, as toSaved keeps it.)
    const known = typeof c.starred === 'boolean';
    return {
        ...saved, starred: known ? !!c.starred : saved.starred,
        stars: typeof c.stars === 'number' ? c.stars : known ? null : saved.stars, mine: c.mine, canEdit: c.canEdit,
        canShare: typeof c.canShare === 'boolean' ? c.canShare : saved.canShare && c.canEdit,
        roles: !tellsRoles ? [] : c.revision === saved.revision ? c.roles : saved.roles
    };
}

/** A saved chart as the chart keeps it: the gateway's record, with its state ready to show. */
export interface SavedChart {
    id: string;
    title: string;
    tags: string[];
    visibility: 'private' | 'everyone' | 'roles';
    roles: string[];
    owner: string;
    mine: boolean;
    canEdit: boolean;
    canShare: boolean;
    revision: number;
    /** The session user starred it. */
    starred: boolean;
    /** How many people starred it: a shared chart only, else null. */
    stars: number | null;
    state: ChartState;
}

/** The part of the chart's state saved charts read and write. */
export interface SavedState {
    user: { authenticated: boolean; canStar?: boolean; userName: string; source?: string };
    charts: ChartSummary[] | null;
    chartsError: string | null;
    favourites: Favourite<ChartSummary>[] | null;
    favouritesProblem: string | null;
    /** Why how often charts were opened is not shown (the list's `usageProblem`). */
    usageProblem?: string | null;
    /** When the chart table started counting opens (the list's `countingSince`; absent: not said). */
    countingSince?: number | null;
    /** What the list says of the admins' clean-up by the gateway's clock (`cleanUpOf`; null: not said). */
    cleanUp?: CleanUpTimes | null;
    /** The charts nobody opens, as an admin's clean-up reads them on the gateway (null: not asked). */
    unused?: UnusedCharts | null;
    /** The charts deleted lately that the user may see, while the Charts tab shows (null: not read). */
    deleted?: DeletedCharts | null;
    /** The gateway listed fewer charts than there are (the list's `truncated`). */
    chartsTruncated: boolean;
    /** Per chart, a star change on its way to the gateway or refused by it (said at the star). */
    starStatus: Record<string, StarStatus>;
    saved: SavedChart | null;
}

/**
 * The charts nobody opens (`charts.list` with `unused`), least recently opened first: those made and
 * last saved before `since` and not opened since; `truncated` when the gateway has more;
 * `opensLostSince` when the gateway could not count some opens after `since` (from that time on, so a
 * chart listed may have been opened). `items` null until first read, `error` why it could not be.
 */
export interface UnusedCharts {
    items: ChartSummary[] | null;
    since: number | null;
    countingSince: number | null;
    truncated: boolean;
    error: string | null;
    opensLostSince?: number | null;
    /** The gateway's time the list was read for: a delete from it names it and is refused when the chart was opened since. */
    listedAt?: number | null;
}

/** The clean-up list a delete comes from: the time it was read for and since when it said opens were lost. */
export interface CleanUpOrigin {
    listedAt: number | null;
    opensLostSince: number | null;
}

/**
 * The charts deleted in the last `restoreDays` days (`charts.deleted`): the user's own, every one for an
 * admin, the last deleted first. `items` null until first read, `error` why it could not be; `restoring`
 * the charts whose Restore is on its way.
 */
export interface DeletedCharts {
    items: DeletedChart[] | null;
    /** Whether more were deleted than `items` holds: "Show more" reads the next page. */
    more: boolean;
    /** Whether the next page is on its way. */
    loadingMore?: boolean;
    restoreDays: number;
    error: string | null;
    restoring: string[];
}

/** How often a saved chart was opened (`charts.usage`): counts only. */
export interface ChartUsage {
    status: string;
    owner?: string;
    createdAt?: number;
    weeks?: Array<{ start: number; opens: number; viewers: number }>;
    opens?: number;
    viewers?: number;
    lastOpened?: number | null;
    /** When the chart table started counting opens. */
    countingSince?: number;
    /** Why the counts could not be read. */
    problem?: string;
    /** The counts were not read because another read of their database held its turn: asked again soon. */
    busy?: boolean;
}

/** The roles a chart can be shared with (those of the user source behind the user's identity provider), or why there are none. */
export interface ShareRoles {
    roles: string[];
    problem?: string;
}

/** Where a star click was: the chart says what it did only for the one beside its title. */
/** Where a star change was asked: a star clicked, one sent again after a reload, or Clear removed (`clear`). */
export type StarFrom = 'list' | 'title' | 'replay' | 'clear';

export interface SavedHost {
    request<T = unknown>(op: string, payload: Record<string, unknown>): Promise<T>;
    state(): SavedState;
    /** Changes the chart's state from its latest value; null: no change. */
    update(fn: (s: SavedState) => Partial<SavedState> | null): void;
    /** Changes whenever another chart is put on screen. */
    generation(): number;
    mounted(): boolean;
    /** The configuration the chart uses, by name. */
    configName(): string;
    /** A saved state as the chart shows it (normalised, a live one moved to now). */
    chartState(raw: unknown, now: number): ChartState;
    toast(text: string): void;
    /** The saved chart on screen is gone for this user (deleted, unshared): the chart says so. `reload`: read the list again. */
    lost(id: string, status: string, reload: boolean): void;
    /** The tab's session storage; null where there is none (private mode). */
    storage(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
    /** Whether opening a saved chart counts as an open of it: not in the Designer (absent: it does). */
    countsOpens?(): boolean;
}

/**
 * How long after a list whose open counts were busy (`usageBusy`: another read of its database's counts held
 * their turn, as when two charts load together) the list is read again, each wait for the next busy answer
 * longer (a clean-up list may hold the turn for its whole 30 s budget); a busy answer past the last is left as
 * it says.
 */
export const COUNTS_BUSY_RETRY_MS: readonly number[] = [3_000, 10_000, 30_000];

/** Up to how much is added at random to each of those waits, so the lists and dialogs that met one busy turn do not ask again at once together. */
export const COUNTS_BUSY_JITTER_MS = 1_000;

/** The wait before read `tries` (0, 1, 2) of counts that were busy: its step of `COUNTS_BUSY_RETRY_MS` and a random part. */
export function busyWait(tries: number, random: () => number = Math.random): number {
    return COUNTS_BUSY_RETRY_MS[tries] + Math.floor(random() * COUNTS_BUSY_JITTER_MS);
}

/**
 * The charts with open counts as the list and favourites on screen showed them, by id, made once for both
 * lists of an answer (the list's own counts winning over a favourite's).
 */
function countsShown(before: ChartSummary[], favsBefore: Favourite<ChartSummary>[]): Map<string, ChartSummary> {
    const shown = new Map<string, ChartSummary>();
    for (const f of favsBefore) if (f.chart && f.chart.opens30 !== undefined) shown.set(f.chart.id, f.chart);
    for (const c of before) if (c.opens30 !== undefined) shown.set(c.id, c);
    return shown;
}

/** A chart with the open counts `shown` holds for it, when the gateway sent none of its own (counts busy). */
function withCounts(c: ChartSummary, shown: Map<string, ChartSummary>): ChartSummary {
    const was = c.opens30 === undefined ? shown.get(c.id) : undefined;
    return was ? { ...c, opens30: was.opens30, viewers30: was.viewers30, lastOpened: was.lastOpened } : c;
}

/**
 * A list answer's charts and favourites with the counts shown before kept where it has none (counts busy):
 * one lookup made for both, so a list of thousands with as many favourites takes one pass over each.
 */
export function keptCounts(items: ChartSummary[], favs: Favourite<ChartSummary>[], before: ChartSummary[],
    favsBefore: Favourite<ChartSummary>[]): { charts: ChartSummary[]; favourites: Favourite<ChartSummary>[] } {
    const shown = countsShown(before, favsBefore);
    return { charts: items.map((c) => withCounts(c, shown)),
        favourites: favs.map((f) => (f.chart ? { ...f, chart: withCounts(f.chart, shown) } : f)) };
}

/** Half the time since `sent` (this clock, ms): added to a request's time, about when the gateway answered it. */
function midway(sent: number): number {
    return Math.max(0, Math.round((Date.now() - sent) / 2));
}

/** What the gateway says of an open it counts: the UTC day (days since 1970) and the time (epoch ms), else null. */
interface Counted { countedDay: number | null; countedAt: number | null }

function countedOf(r: { countedDay?: unknown; countedAt?: unknown }): Counted {
    const whole = (v: unknown) => (typeof v === 'number' && Number.isSafeInteger(v) ? v : null);
    return { countedDay: whole(r.countedDay), countedAt: whole(r.countedAt) };
}

/**
 * The least time between two opens of the chart on screen this session counts (a daily one after an open or
 * another daily one), whatever the days say: so no clock, however far off, makes it ask again and again.
 */
export const DAILY_MIN_GAP_MS = 3_600_000;

/** How far into a UTC day a session's daily open of the chart on screen may wait: the first hour. */
export const DAILY_SPREAD_MS = 3_600_000;

/** How opening a saved chart went: the chart, a status that says why not (no access, removed, not found), or an error. */
export type OpenOutcome =
    | { chart: SavedChart; damaged: boolean }
    | { status: string }
    | { error: unknown };

/**
 * A write the gateway made (create, update, rename, share) whose chart this user can no longer open
 * (a role or the configuration changed meanwhile): the gateway tells its id only, and the chart
 * shows nothing of it and attaches no saved chart to what is on screen.
 */
export interface HiddenWrite {
    hidden: true;
    id: string;
}

/** A write's answer: the saved chart as written, or only that it was made (`HiddenWrite`). */
export type Written = SavedChart | HiddenWrite;

/** Whether a write's answer says only that it was made. */
export function isHidden(w: Written): w is HiddenWrite {
    return (w as HiddenWrite).hidden === true;
}

/** How a request about a saved chart went, and whether the chart it was made for is still the one on screen. */
export type Outcome<T> = { ok: true; value: T; current: boolean } | { ok: false; error: unknown; current: boolean };

/** Least time between two checks that the saved chart on screen is still there, when the window comes back. */
export const CHECK_EVERY_MS = 30_000;

/** How many days a deleted chart can be restored, until the gateway says (`ChartUsage.RESTORE_DAYS`). */
export const RESTORE_DAYS = 30;

/** A deletion as the gateway made it: what a restore names (the chart's revision and when it was deleted). */
export interface Deletion {
    id: string;
    title: string;
    revision: number;
    deletedAt: number;
}

export class SavedCharts {
    /**
     * `dailyDelay`: how long into each UTC day this session waits before it counts the chart on screen as
     * opened that day, at random within the first hour, so the displays left open do not all ask at midnight.
     */
    /**
     * (`monotonic`: a clock no correction of this workstation's time moves, for the gap of `DAILY_MIN_GAP_MS`
     * between daily opens; handed in by tests.)
     */
    constructor(private host: SavedHost, private dailyDelay = Math.floor(Math.random() * DAILY_SPREAD_MS),
        private monotonic: () => number = () => performance.now()) {}

    /** Whether an open is counted here (not in the Designer). */
    private counts(): boolean {
        return this.host.countsOpens?.() ?? true;
    }

    /** Counts the configurations the chart switched to: an answer asked under an earlier one is dropped (see reset). */
    private generation = 0;
    /** Where each chart's last star click was, and the configuration it was made in (per configuration, as the queue). */
    private starFrom = new Map<string, { from: StarFrom; config: string }>();
    /** Star changes, one request at a time per chart, the last click winning (a queue per configuration). */
    private stars = this.starQueue();
    private checkedAt = 0;
    /**
     * The saved chart on screen, the UTC day it was last counted as opened on by the gateway's clock, and when
     * by the monotonic clock (`mono`, see daily).
     */
    private shownOn: { id: string; day: number; mono: number } | null = null;
    /** How far the gateway's clock is ahead of this one (ms), as its last counted open said (`countedAt`). */
    private gatewayAhead = 0;
    /** A daily open on its way, and after one that failed, how many in a row and when the next may go. */
    private dailyAsked = false;
    private dailyFailures = 0;
    private dailyRetryAt = 0;
    /** How often the list was read again for counts that were busy, since a list last had them (`usageBusy`). */
    private countsRetried = 0;
    private countsRetry: ReturnType<typeof setTimeout> | null = null;
    /** The order of the lists asked for: an answer (or failure) to an older one than the list shown is not shown. */
    private lists = new ReplyOrder();
    /**
     * Moves on with every read of the deleted charts' list, from its start and "Show more" alike: an
     * answer is taken only while no read asked after it was answered (`deletedTaken`), so the later asked
     * wins and the pages a "Show more" added stay.
     */
    private deletedVersion = 0;
    /** The version of the deleted charts' read last taken on screen. */
    private deletedTaken = 0;
    /** The read of the deleted charts' list from its start on its way, if any: "Show more" waits for it. */
    private deletedRefresh: Promise<void> | null = null;
    /**
     * The charts restored here and the deleted list's version then: a page of it asked before a restore
     * and answered after it leaves the restored chart out (the last few kept).
     */
    private restoredAt = new Map<string, number>();
    /**
     * The order of what the gateway says the user may do with the saved chart on screen, from a list
     * and from a check alike: the newest asked wins (`accessKey`).
     */
    private access = new ReplyOrder();

    /**
     * What an access update asked now is about: the saved chart on screen as this chart generation
     * shows it (a chart opened again counts anew, its open the newest word on it), or null without one.
     */
    private accessKey(): string | null {
        const saved = this.host.state().saved;
        return saved ? `${this.host.generation()}:${saved.id}` : null;
    }

    /** Whether an access update asked under `key` as read `seq` may be taken for the saved chart on screen now. */
    private takesAccess(key: string | null, seq: number): boolean {
        return key !== null && key === this.accessKey() && this.access.accept(key, seq);
    }

    private starQueue(): StarQueue {
        const generation = this.generation;
        const clicks = this.starFrom;
        // (Clear removed asks the gateway to take a star off only when its chart cannot come back.)
        return new StarQueue((id, on) => this.host.request<StarReply>('charts.star',
            { id, on, ...(!on && clicks.get(id)?.from === 'clear' ? { removedOnly: true } : {}) }),
            (id, o) => this.starSettled(id, o, generation, clicks));
    }

    /**
     * The chart's configuration changed (another chart database, maybe other charts and stars):
     * the list, favourites and star marks go, and answers to lists and star clicks asked before
     * are not shown. A star click still on its way is no longer kept to be sent again.
     */
    reset(): void {
        this.generation++;
        this.starFrom = new Map();
        // (The old queue sends nothing more: a click waiting there is not sent under the new configuration.)
        this.stars.close();
        this.stars = this.starQueue();
        this.lists.reset();
        this.access.reset();
        this.checkedAt = 0;
        this.countsAgain(null);
        this.countsRetried = 0;
        this.host.update(() => ({ charts: null, chartsError: null, favourites: null, favouritesProblem: null, chartsTruncated: false, starStatus: {},
            usageProblem: null, countingSince: null, cleanUp: null, unused: null, deleted: null }));
    }

    // ----- the list -----

    /**
     * The user's charts and favourites, read again, and with them the clean-up list and Recently deleted
     * while they are shown, once the list answered, also when it failed (each is read on its own): so the
     * clean-up's reads never ask for its database's turn of open counts while the list's counts hold it
     * (the gateway refuses such a read at once, `UsageThreads`). `withUnused` false: not the clean-up list.
     */
    async load(withUnused = true): Promise<void> {
        // (A list read while a star change was on its way, or before one, may show an older star:
        // it is left out, and the list is read again once the change is answered.)
        const rev = this.stars.revision;
        const generation = this.generation;
        const seq = this.lists.issue();
        const accessKey = this.accessKey();
        const accessSeq = this.access.issue();
        try {
            const r = await this.host.request<{ items: ChartSummary[]; favourites?: Favourite<ChartSummary>[]; favouritesProblem?: string; usageProblem?: string;
                usageBusy?: boolean; countingSince?: number; unusedSince?: number; unusedFrom?: number; cleanUpReady?: boolean;
                truncated?: boolean }>('charts.list', {});
            if (!this.host.mounted() || generation !== this.generation || this.stars.busy || rev !== this.stars.revision) return;
            if (!this.lists.accept('list', seq)) return;
            // The open chart's star and what the user may do with it follow the list, the gateway's word on
            // them, unless a check asked after this list has said it already.
            const saved = this.host.state().saved;
            const found = saved ? r.items.find((c) => c.id === saved.id) ?? r.favourites?.find((f) => f.id === saved.id)?.chart : undefined;
            // The list may say that the saved chart on screen is gone (deleted or unshared by someone
            // else): the same word on it as what the user may do, so it too only from the newest asked.
            const gone = saved && !found ? openChartGone(saved.id, r.items, r.favourites ?? []) : null;
            const takes = (!!found || (!!gone && gone !== 'ask')) && this.takesAccess(accessKey, accessSeq);
            const item = found && takes ? found : undefined;
            // (Counts busy with a read again still to come: the counts and the counting start the list showed
            // are kept, so its sort holds, and the busy word waits for the last read again. A list that showed
            // none yet says it at once.)
            const retrying = r.usageBusy === true && this.countsRetried < COUNTS_BUSY_RETRY_MS.length;
            this.host.update((s) => {
                const keep = retrying && s.charts !== null && s.usageProblem === null && s.countingSince !== null;
                const kept = keep ? keptCounts(r.items, r.favourites ?? [], s.charts!, s.favourites ?? []) : null;
                return { charts: kept ? kept.charts : r.items,
                    favourites: kept ? kept.favourites : r.favourites ?? [],
                    favouritesProblem: r.favouritesProblem ?? null,
                    usageProblem: keep ? null : r.usageProblem ?? null,
                    countingSince: keep ? s.countingSince : typeof r.countingSince === 'number' ? r.countingSince : null,
                    cleanUp: keep ? s.cleanUp ?? null : cleanUpOf(r),
                    chartsTruncated: r.truncated === true, chartsError: null, saved: s.saved && item && s.saved.id === item.id ? withAccess(s.saved, item) : s.saved };
            });
            // (Counts busy: the list read again soon, later each time, so two charts loading together, or one
            // beside a clean-up list, both get them. A list with its counts, a Refresh's too, drops a read again
            // still waiting, which would only read them again and might not get them.)
            if (r.usageBusy !== true) {
                this.countsRetried = 0;
                this.countsAgain(null);
            } else if (retrying) {
                this.countsAgain(busyWait(this.countsRetried));
                this.countsRetried++;
            }
            // (The clean-up list, while it is shown, is read again with the list: a chart saved, opened or
            // deleted since is no longer listed.)
            if (withUnused && this.host.state().unused) void this.loadUnused();
            if (this.host.state().deleted) void this.loadDeleted();
            if (saved && gone && this.host.state().saved?.id === saved.id) {
                if (gone === 'ask') void this.check();
                else if (takes) this.host.lost(saved.id, gone, false);
            }
        } catch (e) {
            if (this.host.mounted() && generation === this.generation && this.lists.accept('list', seq)) {
                this.host.update(() => ({ charts: null, favourites: null, chartsTruncated: false, chartsError: errorText(e) }));
                // (The clean-up list and Recently deleted are read on their own: a list that failed leaves
                // them shown, and read again.)
                if (withUnused && this.host.state().unused) void this.loadUnused();
                if (this.host.state().deleted) void this.loadDeleted();
            }
        }
    }

    /**
     * The list read again after `wait` ms (`busyWait`), else (null) that read no longer asked;
     * only under the configuration it was asked under.
     */
    private countsAgain(wait: number | null): void {
        if (this.countsRetry !== null) clearTimeout(this.countsRetry);
        this.countsRetry = null;
        if (wait === null) return;
        const generation = this.generation;
        this.countsRetry = setTimeout(() => {
            this.countsRetry = null;
            if (this.host.mounted() && generation === this.generation) void this.load(false);
        }, wait);
    }

    /** Refresh: the list read again, and the clean-up list while it is shown once the list answered. */
    refresh(): void {
        void this.load();
    }

    /**
     * What the clean-up list on screen says of the chart `id` when it lists it (the time it was read for
     * and since when opens were lost), so a delete of it from anywhere is judged as one from that list;
     * null when it is not listed there.
     */
    cleanUpOf(id: string): CleanUpOrigin | null {
        const u = this.host.state().unused;
        if (!u?.items?.some((c) => c.id === id)) return null;
        return { opensLostSince: u.opensLostSince ?? null, listedAt: u.listedAt ?? null };
    }

    /**
     * The charts nobody opens, read on the gateway (an admin's clean-up: not only those among the newest
     * the list holds), least recently opened first. `off`: the list is put away.
     */
    async loadUnused(off = false): Promise<void> {
        const generation = this.generation;
        const seq = this.lists.issue();
        if (off) {
            this.lists.accept('unused', seq);
            this.host.update(() => ({ unused: null }));
            return;
        }
        // (Read again: what it listed stays until the answer comes.)
        this.host.update((s) => ({ unused: s.unused ? { ...s.unused, error: null }
            : { items: null, since: null, countingSince: null, truncated: false, error: null } }));
        // (As the list: one read while a star change was on its way, or before one, is not shown; the list
        // read again once the change is answered reads this again.)
        const rev = this.stars.revision;
        try {
            const r = await this.host.request<{ items: ChartSummary[]; unusedSince?: number; countingSince?: number; truncated?: boolean;
                opensLostSince?: number; listedAt?: number }>('charts.list', { unused: true });
            if (!this.host.mounted() || generation !== this.generation || this.stars.busy || rev !== this.stars.revision) return;
            if (!this.lists.accept('unused', seq) || !this.host.state().unused) return;
            this.host.update(() => ({ unused: { items: r.items ?? [], since: r.unusedSince ?? null, countingSince: r.countingSince ?? null,
                truncated: r.truncated === true, error: null, opensLostSince: typeof r.opensLostSince === 'number' ? r.opensLostSince : null,
                listedAt: typeof r.listedAt === 'number' ? r.listedAt : null } }));
        } catch (e) {
            if (this.host.mounted() && generation === this.generation && this.lists.accept('unused', seq) && this.host.state().unused) {
                this.host.update(() => ({ unused: { items: null, since: null, countingSince: null, truncated: false, error: errorText(e) } }));
            }
        }
    }

    // ----- recently deleted -----

    /**
     * The charts deleted lately, read on the gateway while the Charts tab shows (and again with every list
     * read meanwhile), as many as it lists then (the pages "Show more" added read again too, a page at a
     * time); `off`: put away.
     */
    loadDeleted(off = false): Promise<void> {
        const read = this.readDeleted(off);
        if (off) return read;
        this.deletedRefresh = read;
        const done = () => {
            if (this.deletedRefresh === read) this.deletedRefresh = null;
        };
        read.then(done, done);
        return read;
    }

    private async readDeleted(off: boolean): Promise<void> {
        const generation = this.generation;
        const seq = this.lists.issue();
        const version = ++this.deletedVersion;
        if (off) {
            this.lists.accept('deleted', seq);
            this.deletedTaken = version;
            this.host.update(() => ({ deleted: null }));
            return;
        }
        // (As many as it lists now are read again, a page at a time: the pages "Show more" added stay, and
        // those of one on its way are read when it is answered first, its pages kept, `want` read again.)
        const want = () => this.host.state().deleted?.items?.length ?? 0;
        // (Read again: what it listed stays until the answer comes.)
        this.host.update((s) => ({ deleted: s.deleted ? { ...s.deleted, error: null }
            : { items: null, more: false, restoreDays: RESTORE_DAYS, error: null, restoring: [] } }));
        try {
            let items: DeletedChart[] = [];
            let more = false;
            let restoreDays = RESTORE_DAYS;
            let after: { deletedAt: number; id: string } | null = null;
            do {
                const r: { items?: DeletedChart[]; more?: boolean; restoreDays?: number } = await this.host.request(
                    'charts.deleted', after ? { after } : {});
                if (!this.host.mounted() || generation !== this.generation || version < this.deletedTaken) return;
                const page = Array.isArray(r.items) ? r.items : [];
                const have = new Set(items.map((x) => x.id));
                items = [...items, ...page.filter((x) => !have.has(x.id))];
                more = r.more === true;
                if (typeof r.restoreDays === 'number') restoreDays = r.restoreDays;
                const last = page[page.length - 1];
                after = last ? { deletedAt: last.deletedAt, id: last.id } : null;
            } while (more && after && items.length < want());
            if (version < this.deletedTaken || !this.lists.accept('deleted', seq) || !this.host.state().deleted) return;
            this.deletedTaken = version;
            this.host.update((s) => ({ deleted: { items, more, restoreDays, error: null, loadingMore: s.deleted?.loadingMore === true
                && this.deletedVersion > version, restoring: s.deleted?.restoring ?? [] } }));
        } catch (e) {
            if (this.host.mounted() && generation === this.generation && version >= this.deletedTaken
                    && this.lists.accept('deleted', seq) && this.host.state().deleted) {
                this.deletedTaken = version;
                this.host.update((s) => ({ deleted: { items: null, more: false, restoreDays: s.deleted?.restoreDays ?? RESTORE_DAYS, error: errorText(e),
                    restoring: s.deleted?.restoring ?? [] } }));
            }
        }
    }

    /**
     * The next page of the charts deleted lately, after the last one shown (`charts.deleted {after}`),
     * added below them. While a read of the whole list is on its way it waits for it, then reads on after
     * the last row that read shows, so rows that moved meanwhile are neither skipped nor shown twice. A read
     * of the whole list asked after it and answered before it keeps its page (it reads as many as are
     * listed when it is answered, a page at a time); one asked after it whose answer came first wins, and
     * this page is then added only while that list still ends with the chart it read on from
     * (`deletedTaken`).
     */
    async loadMoreDeleted(): Promise<void> {
        const first = this.host.state().deleted;
        if (!first?.items?.length || !first.more || first.loadingMore) return;
        const generation = this.generation;
        this.host.update((s) => (s.deleted ? { deleted: { ...s.deleted, loadingMore: true } } : null));
        // (A read of the whole list on its way first: this page follows the rows it shows.)
        while (this.deletedRefresh) {
            await this.deletedRefresh.catch(() => undefined);
        }
        if (!this.host.mounted() || generation !== this.generation) return;
        const d = this.host.state().deleted;
        const last = d?.items?.[d.items.length - 1];
        if (!d || !last || !d.more) {
            this.host.update((s) => (s.deleted?.loadingMore ? { deleted: { ...s.deleted, loadingMore: false } } : null));
            return;
        }
        const version = ++this.deletedVersion;
        if (!d.loadingMore) this.host.update((s) => (s.deleted ? { deleted: { ...s.deleted, loadingMore: true } } : null));
        try {
            const r = await this.host.request<{ items?: DeletedChart[]; more?: boolean }>('charts.deleted',
                { after: { deletedAt: last.deletedAt, id: last.id } });
            if (!this.host.mounted() || generation !== this.generation) return;
            // (Taken while no read asked after it was answered, or while the list still ends where it read on.)
            const shown = this.host.state().deleted?.items;
            if (version < this.deletedTaken && shown?.[shown.length - 1]?.id !== last.id) return;
            this.deletedTaken = Math.max(this.deletedTaken, version);
            this.host.update((s) => {
                if (!s.deleted?.items) return null;
                const have = new Set(s.deleted.items.map((x) => x.id));
                const added = (Array.isArray(r.items) ? r.items : [])
                    .filter((x) => !have.has(x.id) && (this.restoredAt.get(x.id) ?? 0) <= version);
                return { deleted: { ...s.deleted, items: [...s.deleted.items, ...added], more: r.more === true, loadingMore: false } };
            });
        } catch (e) {
            if (this.host.mounted() && generation === this.generation && version >= this.deletedTaken) {
                this.host.update((s) => (s.deleted ? { deleted: { ...s.deleted, loadingMore: false } } : null));
                this.host.toast(`More deleted charts could not be listed: ${errorText(e)}`);
            }
        }
    }

    /**
     * Restores the deletion of a chart that the recently deleted list or a delete's Undo showed (its
     * `deletedAt` and `revision`: the gateway restores only that deletion, whole, a revision on); the lists
     * are read again either way, and what happened is said. Null when it was not restored, else the
     * restored chart as the gateway shows it to this user (its `chart`: null when the answer holds only
     * its id, the acknowledgement, or the user may not open it now).
     */
    async restore(c: { id: string; title: string; deletedAt: number; revision: number },
        sayDone = true): Promise<{ chart: ChartSummary | null; hidden?: boolean } | null> {
        const generation = this.generation;
        const restoring = (on: boolean) => this.host.update((s) => s.deleted ? { deleted: { ...s.deleted,
            restoring: on ? [...s.deleted.restoring.filter((id) => id !== c.id), c.id] : s.deleted.restoring.filter((id) => id !== c.id) } } : null);
        restoring(true);
        let chart: ChartSummary | null = null;
        // (Said hidden: the user may no longer see it. Neither: the acknowledgement alone, its fuller answer missing.)
        let hidden = false;
        try {
            const r = await this.host.request<{ chart?: ChartSummary & { hidden?: boolean } }>('charts.restore',
                { id: c.id, deletedAt: c.deletedAt, revision: c.revision });
            hidden = r?.chart?.hidden === true;
            chart = r?.chart && !r.chart.hidden && r.chart.id === c.id && typeof r.chart.revision === 'number' ? r.chart : null;
        } catch (e) {
            if (!this.host.mounted()) return null;
            this.host.toast(`"${c.title}" was not restored: ${errorText(e)}`);
            if (generation === this.generation) {
                restoring(false);
                void this.load();
            }
            return null;
        }
        if (!this.host.mounted()) return { chart, hidden };
        if (sayDone) this.host.toast(`"${c.title}" was restored.`);
        // (Answered after a switch of configuration: the lists shown are another configuration's.)
        if (generation !== this.generation) return { chart, hidden };
        // (A read of the list asked before the restore and still on its way can no longer bring its row back:
        // the list's version moves on, so its answer is dropped, and a page asked before it leaves it out.)
        const version = ++this.deletedVersion;
        this.deletedTaken = version;
        this.restoredAt.delete(c.id);
        this.restoredAt.set(c.id, version);
        if (this.restoredAt.size > 100) this.restoredAt.delete(this.restoredAt.keys().next().value as string);
        this.host.update((s) => s.deleted ? { deleted: { ...s.deleted, items: s.deleted.items?.filter((x) => x.id !== c.id) ?? null,
            restoring: s.deleted.restoring.filter((id) => id !== c.id) } } : null);
        void this.load();
        // (The chart on screen is the one restored: it is there again.)
        if (this.host.state().saved?.id === c.id) void this.check();
        return { chart, hidden };
    }

    // ----- the saved chart on screen -----

    /**
     * Whether the saved chart on screen can still be opened by this user; when not (deleted, or no
     * longer shared), it says so; when it can, what the user may do with it follows (withAccess);
     * neither once a list asked after this check has said it already. One read of that chart,
     * nothing else; `shown`: counted as an open of it (daily), else not. What came of it: `answered`
     * (the gateway answered, an `ok` counted as an open when `shown`, on the UTC day it says, `countedDay`),
     * else `failed` (not reachable now).
     */
    async check(shown = false): Promise<({ came: 'answered' } & Counted) | { came: 'failed' }> {
        shown = shown && this.counts();
        const saved = this.host.state().saved;
        const answered = (c: Counted = { countedDay: null, countedAt: null }) => ({ came: 'answered' as const, ...c });
        if (!saved) return answered();
        this.checkedAt = Date.now();
        const gen = this.host.generation();
        const accessKey = this.accessKey();
        const accessSeq = this.access.issue();
        try {
            const r = await this.host.request<{ status: string; chart?: ChartSummary; countedDay?: number; countedAt?: number }>('charts.open',
                shown ? { id: saved.id, shown: true, daily: true } : { id: saved.id });
            const day = countedOf(r);
            if (!this.host.mounted() || gen !== this.host.generation()) return answered(day);
            const lost = LOST_STATUSES.has(r.status);
            if (!lost && (r.status !== 'ok' || !r.chart)) return answered(day);
            if (!this.takesAccess(accessKey, accessSeq)) return answered(day);
            if (lost) this.host.lost(saved.id, r.status, true);
            else if (r.chart) {
                const c = r.chart;
                this.host.update((s) => (s.saved && s.saved.id === c.id ? { saved: withAccess(s.saved, c) } : null));
            }
            return answered(day);
        } catch {
            // (Not reachable now: the next request says so.)
            return { came: 'failed' };
        }
    }

    /**
     * The component's clock: a saved chart that stays on screen into another UTC day is counted as
     * opened on that day too (once a day; the gateway counts a person's opens of a chart once a minute
     * of a UTC day at most, so the first of a day always counts), so a display left open is never a chart
     * nobody opens. The day is the gateway's: its clock as its last counted open said (`countedAt`, kept as
     * `gatewayAhead`), so a browser minutes or days off asks once a gateway day, and an open answered after
     * the gateway's midnight is that day's, not counted again. A chart put on screen by an open was counted
     * then; one attached otherwise (saved, restored) is counted from the next day. The day is taken as
     * counted only once the gateway answered, as the day it says; one that did not come through is asked
     * again after the backoff all loaders share. Never sooner than `DAILY_MIN_GAP_MS` after the last open
     * counted, whatever the days say, so no request loop: measured on the monotonic clock, so setting this
     * workstation's time forward does not shorten it. Each session asks `dailyDelay` into the day
     * (within its first hour), marked `daily` (the gateway counts all anonymous sessions' once a chart and
     * day); never in the Designer.
     */
    daily(now: number): void {
        const saved = this.host.state().saved;
        if (!saved || !this.counts()) return;
        const there = now + this.gatewayAhead;
        const day = Math.floor(there / 86_400_000);
        if (this.shownOn?.id !== saved.id) {
            this.shownOn = { id: saved.id, day, mono: this.monotonic() };
            this.dailyFailures = 0;
            this.dailyRetryAt = 0;
            return;
        }
        if (day <= this.shownOn.day || this.dailyAsked || now < this.dailyRetryAt || there - day * 86_400_000 < this.dailyDelay
            || this.monotonic() - this.shownOn.mono < DAILY_MIN_GAP_MS) return;
        const id = saved.id;
        this.dailyAsked = true;
        const sent = Date.now();
        void this.check(true).then((came) => {
            this.dailyAsked = false;
            if (this.shownOn?.id !== id) return;
            if (came.came === 'answered') {
                this.counted(id, came, now + midway(sent), day);
                this.dailyFailures = 0;
                this.dailyRetryAt = 0;
            } else {
                this.dailyRetryAt = now + backoff(this.dailyFailures++);
            }
        });
    }

    /**
     * An open of `id` counted by the gateway, `now` (this clock) halfway between its request and its answer, as
     * near as can be told to when the gateway put its answer together: on the day it says (else `day`), its
     * clock's lead on this one kept from the time it says. (What is left of the request's latency in that lead,
     * at most half of it, only moves when the next day is asked; `DAILY_MIN_GAP_MS` holds whatever it is.)
     */
    private counted(id: string, c: Counted, now: number, day: number): void {
        if (c.countedAt !== null) this.gatewayAhead = c.countedAt - now;
        this.shownOn = { id, day: c.countedDay ?? day, mono: this.monotonic() };
    }

    /**
     * The state saved chart `id` is stored with at `revision`, read without opening it (nothing on screen
     * changes, no open is counted); null when it cannot be read or is at another revision now.
     */
    async storedState(id: string, revision: number): Promise<ChartState | null> {
        try {
            const r = await this.host.request<{ status: string; chart?: any }>('charts.open', { id });
            if (!this.host.mounted() || r.status !== 'ok' || !r.chart || r.chart.revision !== revision) return null;
            return this.toSaved(r.chart, Date.now()).state;
        } catch {
            return null;
        }
    }

    /** Back in the window: whether the saved chart on screen is still there (at most every 30 seconds; no polling meanwhile). */
    focused(): void {
        if (this.host.state().saved && Date.now() - this.checkedAt >= CHECK_EVERY_MS) void this.check();
    }

    /** A request about the open chart failed because it is gone: true when that was said. */
    lostBy(e: unknown, id: string): boolean {
        if (!LOST_STATUSES.has(codeOf(e))) return false;
        this.host.lost(id, codeOf(e), true);
        return true;
    }

    /** A chart as the gateway sends it; without its star (favourites could not be read), as it was. */
    toSaved(c: any, now: number, was?: SavedChart | null): SavedChart {
        const known = typeof c.starred === 'boolean';
        return {
            id: c.id, title: c.title, tags: Array.isArray(c.tags) ? c.tags : [], visibility: c.visibility, roles: c.roles ?? [], owner: c.owner,
            mine: c.mine, canEdit: c.canEdit, canShare: c.canShare, revision: c.revision,
            starred: known ? c.starred : !!was?.starred,
            stars: typeof c.stars === 'number' ? c.stars : known ? null : was?.stars ?? null,
            state: this.host.chartState(c.state, now)
        };
    }

    /**
     * Opens a saved chart. Null: another chart was put on screen while it was asked (the chart
     * counts a new one before it asks).
     */
    async open(id: string): Promise<OpenOutcome | null> {
        const gen = this.host.generation();
        const now = Date.now();
        try {
            // (Opened to be shown: the gateway counts it as an open. A check that it is still there is not.)
            const r = await this.host.request<{ status: string; chart?: any; countedDay?: number; countedAt?: number }>('charts.open',
                this.counts() ? { id, shown: true } : { id });
            if (!this.host.mounted() || gen !== this.host.generation()) return null;
            if (r.status !== 'ok' || !r.chart) return { status: r.status };
            // (The day the gateway counted it on, not this clock's: answered after midnight, it is the new day's.)
            const mid = now + midway(now);
            this.counted(id, countedOf(r), mid, Math.floor((mid + this.gatewayAhead) / 86_400_000));
            return { chart: this.toSaved(r.chart, now), damaged: !!r.chart.damaged };
        } catch (error) {
            if (!this.host.mounted() || gen !== this.host.generation()) return null;
            return { error };
        }
    }

    /** A request about the saved chart `id` (null: a new one), with whether that chart is still on screen when it is answered. */
    private async about<T>(id: string | null, run: () => Promise<T>): Promise<Outcome<T>> {
        const gen = this.host.generation();
        const current = () => gen === this.host.generation() && (this.host.state().saved?.id ?? null) === id;
        try {
            const value = await run();
            return { ok: true, value, current: current() };
        } catch (error) {
            // (A write that ran out of time may still have been made: the list is read again, so it says.)
            if (codeOf(error) === 'timeout') void this.load();
            return { ok: false, error, current: current() };
        }
    }

    /** Saved charts whose state is being saved (see save). */
    private saving = new Set<string>();

    /**
     * Saves the state on screen onto the saved chart (Save). Null: a save of that chart is on its way
     * already, so this one is not sent (it would carry the same revision, refused as a conflict).
     */
    async save(saved: SavedChart, state: ChartState): Promise<Outcome<Written> | null> {
        if (this.saving.has(saved.id)) return null;
        this.saving.add(saved.id);
        try {
            return await this.update(saved, { state });
        } finally {
            this.saving.delete(saved.id);
        }
    }

    /** Saves a chart's state (or changes its title, tags or sharing) onto the saved chart, at the revision it was read at. */
    update(saved: SavedChart, patch: Record<string, unknown>): Promise<Outcome<Written>> {
        return this.about(saved.id, async () => {
            const r = await this.host.request<{ chart: any; hidden?: boolean }>('charts.update', { id: saved.id, revision: saved.revision, patch });
            return this.written(r, (c) => this.toSaved(c, Date.now(), saved));
        });
    }

    /** A write's answer: the chart as written, or only its id once the gateway says it is hidden from this user. */
    private written(r: { chart: any; hidden?: boolean }, saved: (c: any) => SavedChart): Written {
        // (Nothing else of a hidden chart is read, whatever else came with it.)
        if (r.hidden === true || r.chart?.hidden === true) return { hidden: true, id: String(r.chart?.id ?? '') };
        return saved(r.chart);
    }

    /** Saves a new chart (Save, or Save a copy of the saved one on screen). */
    create(fields: { title: string; tags: string[]; visibility: string; roles: string[]; state: ChartState }): Promise<Outcome<Written>> {
        return this.about(this.host.state().saved?.id ?? null, async () => {
            const r = await this.host.request<{ chart: any; hidden?: boolean }>('charts.create', fields);
            return this.written(r, (c) => this.toSaved(c, Date.now()));
        });
    }

    /**
     * Deletes the saved chart at the revision the confirmation was about (`target` as the dialog
     * showed it when it opened, not the chart on screen now): the gateway refuses it as a conflict
     * when the chart was saved since. From the clean-up list (`from`, the time it was read for): also when
     * someone else opened the chart since. Once deleted, the chart is gone at once from the list, the
     * clean-up list and Favourites (there a removed favourite, as the list read again says), so no row
     * of it is left for the focus to go back to.
     */
    async remove(target: SavedTarget, from: CleanUpOrigin | null = null): Promise<Outcome<Deletion | null>> {
        const generation = this.generation;
        const r = await this.about(target.id, async () => {
            const r = await this.host.request<{ id?: unknown; revision?: unknown; deletedAt?: unknown }>('charts.delete', {
                id: target.id, revision: target.revision, ...(from?.listedAt ? { listedAt: from.listedAt } : {}) });
            return typeof r?.deletedAt === 'number' && typeof r.revision === 'number'
                ? { id: target.id, title: target.title, revision: r.revision, deletedAt: r.deletedAt } : null;
        });
        // (Answered after a switch of configuration: the lists shown are another configuration's.)
        if (r.ok && generation === this.generation && this.host.mounted()) {
            const id = target.id;
            const removedAt = r.value?.deletedAt ?? Date.now();
            this.host.update((s) => ({
                ...(s.charts ? { charts: s.charts.filter((c) => c.id !== id) } : {}),
                ...(s.unused?.items ? { unused: { ...s.unused, items: s.unused.items.filter((c) => c.id !== id) } } : {}),
                ...(s.favourites ? { favourites: s.favourites.map((f) => f.id === id
                    ? { id, status: 'removed' as const, starredAt: f.starredAt, removedAt, clearable: false } : f) } : {}),
            }));
        }
        return r;
    }

    /** How often a saved chart was opened, per week (`charts.usage`): for a chart the user may open. */
    usage(id: string): Promise<ChartUsage> {
        return this.host.request<ChartUsage>('charts.usage', { id });
    }

    /**
     * Deletes a chart from the list (not the one on screen) at the revision the list showed, then
     * reads the list again (and the clean-up list while it is shown, a refused delete too: one opened since
     * the clean-up list was read, `listedAt`, leaves it).
     */
    async removeListed(target: SavedTarget, from: CleanUpOrigin | null = null): Promise<Outcome<Deletion | null>> {
        const generation = this.generation;
        const r = await this.remove(target, from);
        // (Answered after a switch of configuration: the list shown is another configuration's.)
        if (generation === this.generation) void this.load();
        return r;
    }

    // ----- sharing -----

    /** The roles to share with, asked when a dialog that shares opens. */
    async shareRoles(): Promise<ShareRoles> {
        try {
            const r = await this.host.request<{ roles?: unknown; problem?: unknown }>('charts.shareRoles', {});
            const roles = Array.isArray(r?.roles) ? r.roles.filter((x): x is string => typeof x === 'string') : [];
            return typeof r?.problem === 'string' && r.problem ? { roles, problem: r.problem } : { roles };
        } catch (e) {
            return { roles: [], problem: `The roles to share with could not be listed: ${errorText(e)}` };
        }
    }

    // ----- stars -----

    /**
     * Stars a chart or takes the star off, at once on screen; the gateway's answer to the last
     * click then sets the count, and a refusal puts it back as it was. A session that may not
     * star is told why.
     */
    star(id: string, on: boolean, from: StarFrom = 'list'): void {
        const user = this.host.state().user;
        if (!user.canStar) {
            this.host.toast(user.authenticated ? 'Starring needs a chart database in this configuration.' : 'Sign in to star charts.');
            return;
        }
        this.showStar(id, on);
        this.setStarStatus(id, { pending: true });
        this.keepWish(id, on, from === 'clear');
        this.starFrom.set(id, { from, config: this.host.configName() });
        this.stars.set(id, on);
    }

    /** Sends again the star changes this user asked for in this tab that were not answered (the page was reloaded). */
    replay(): void {
        const who = this.who();
        if (!this.host.state().user.canStar || !who) return;
        for (const w of wishesFor(this.wishes(), who, this.host.configName())) {
            if (!this.stars.pending(w.id)) this.star(w.id, w.on, w.removedOnly && !w.on ? 'clear' : 'replay');
        }
    }

    /** A chart's star on screen: in the list, in Favourites and beside the open chart's title. */
    private showStar(id: string, starred: boolean, stars?: number | null) {
        this.host.update((s) => {
            const lists = applyStar(s.charts ?? [], s.favourites ?? [], id, starred, Date.now(), stars);
            const saved = s.saved;
            const unused = s.unused?.items ? { ...s.unused, items: applyStar(s.unused.items, [], id, starred, Date.now(), stars).charts } : s.unused;
            return {
                charts: s.charts ? lists.charts : null,
                favourites: s.favourites ? lists.favourites : null,
                unused,
                saved: saved && saved.id === id ? { ...saved, starred,
                    stars: stars !== undefined ? stars : saved.stars == null || saved.starred === starred ? saved.stars
                        : Math.max(0, saved.stars + (starred ? 1 : -1)) } : saved
            };
        });
    }

    private setStarStatus(id: string, status: StarStatus | null) {
        this.host.update((st) => {
            const next = { ...st.starStatus };
            if (status) next[id] = status;
            else delete next[id];
            return { starStatus: next };
        });
    }

    private starSettled(id: string, o: StarOutcome, generation: number, clicks: Map<string, { from: StarFrom; config: string }>) {
        if (!this.host.mounted()) return;
        const click = clicks.get(id);
        clicks.delete(id);
        this.dropWish(id, click?.config);
        // (Asked under the configuration before: answered, so not sent again, and not shown.)
        if (generation !== this.generation) return;
        const from = click?.from;
        if ('reply' in o) {
            // (A reply without a count: the star is in, its count could not be read; the list's word follows.)
            this.showStar(id, o.reply.starred, o.reply.stars);
            this.setStarStatus(id, null);
            if (from === 'title') this.host.toast(o.reply.starred ? 'Added to your favourites (Charts tab).' : 'Removed from your favourites.');
        } else {
            // (Back as it was, and said at the star itself, until it is clicked again.)
            this.showStar(id, !o.on);
            const why = errorText(o.error);
            this.setStarStatus(id, { failed: /[.!?]$/.test(why) ? why : `${why}.` });
            this.host.toast(`${o.on ? 'Not starred' : 'The star stays'}: ${why}`);
        }
        void this.load();
    }

    /** The signed-in user as the gateway tells them apart; null when anonymous. */
    private who(): StarUser | null {
        const u = this.host.state().user;
        return u.userName ? { source: u.source ?? '', user: u.userName } : null;
    }

    // Star changes not answered yet, kept in the tab's session storage, so a reload right after a
    // click (before Perspective sent it) does not lose it: the chart that starts next sends it again.
    private wishes(): StarWish[] {
        try {
            return readWishes(this.host.storage()?.getItem(STAR_WISHES_KEY), Date.now());
        } catch {
            return [];
        }
    }

    private storeWishes(list: StarWish[]) {
        try {
            const store = this.host.storage();
            if (list.length) store?.setItem(STAR_WISHES_KEY, JSON.stringify(list));
            else store?.removeItem(STAR_WISHES_KEY);
        } catch { /* private mode: nothing kept */ }
    }

    private keepWish(id: string, on: boolean, removedOnly = false) {
        const who = this.who();
        if (who) this.storeWishes(withWish(this.wishes(), { ...who, config: this.host.configName(), id, on,
            ...(removedOnly ? { removedOnly: true } : {}), at: Date.now() }));
    }

    private dropWish(id: string, config = this.host.configName()) {
        const who = this.who();
        if (who) this.storeWishes(withoutWish(this.wishes(), who, config, id));
    }
}
