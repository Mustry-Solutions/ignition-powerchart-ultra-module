/**
 * A chart's place in the browser's address: the saved chart's page in the path (chartUrl with
 * {chartId}, newChartUrl for a new chart) and the chart's state in the fragment under its urlKey.
 * It lines up for the page's path and its key with the other charts on the page (chart/urlKeys.ts),
 * keeps the address following what is on screen (quick changes at most every 400 ms), and turns
 * browser Back and Forward and a pasted link into what the chart shows. A chart that does not own the
 * page's path keeps the saved chart on screen in its entry instead (encodeEntry), and an unsaved
 * chart's entry is marked so. What the start, the address or the chartId prop asks of the chart is
 * one typed answer (Navigation), which the chart puts on screen through its one chart transition.
 * The chart gives it its props, the address bar and history, and that transition (a host); no
 * React, so it is tested on its own.
 */
import { ChartState } from '../chart/state';
import { decodeEntry, encodeEntry, keptState, LinkEntry, linkHash, sameInAddress, stateOf, withStateInHash } from '../chart/urlState';
import { PATH_KEY, pathOwners, routesCharts, UrlKeyClaimant, urlKeys } from '../chart/urlKeys';

/** The chart's props the address follows. */
export interface AddressProps {
    chartId: string;
    chartUrl: string;
    newChartUrl: string;
    urlState: boolean;
    urlKey: string;
    display: string;
    readOnly: boolean;
}

export interface AddressHost {
    props(): AddressProps;
    /** The page the chart is on: URL keys and the path are per page (embedded views included). */
    pageScope(): object;
    /** Perspective's configured pages, when available in this client. */
    pages(): { match(path: string): unknown }[] | undefined;
    isDesigner(): boolean;
    mounted(): boolean;
    /** The chart has started (its configuration and first chart are in). */
    ready(): boolean;
    /** What is on screen: the chart and the saved chart it is, if any. */
    shown(): { chart: ChartState; saved: { id: string; state: ChartState } | null };
    /** The view's own chart without its pens, as it opens now: an unsaved chart that is still this keeps no state in the address. */
    blank(): ChartState;
    /** The address bar (window.location). */
    location(): Pick<Location, 'pathname' | 'search' | 'hash' | 'origin'>;
    /** The tab's own store (window.sessionStorage), for the entry a sign-in would lose (keepForSignIn); none: nothing is kept. */
    storage?(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'> | null;
    /** The tab's history (window.history). */
    history(): Pick<History, 'state' | 'pushState' | 'replaceState'>;
    /**
     * The address asks for another chart (Navigation): the chart puts it on screen through its one
     * chart transition. `from`: browser Back or Forward, or an entry Back took away (`history`: the
     * address is left as it is), or a link pasted into the tab (`paste`).
     */
    go(to: Navigation, from: 'history' | 'paste'): void;
    /** A problem opening or copying a link. */
    notice(text: string, kind?: 'error' | 'info'): void;
    /** Another chart took or left this chart's URL key: the chart is drawn again. */
    redraw(): void;
}

/**
 * Where the address takes a chart: one typed answer for the start, a change of the address and a
 * change of the chartId prop, which the chart puts on screen through its one chart transition.
 * - `saved`: a saved chart, its access checked by the gateway, with a link's state on top (or as saved).
 * - `linked`: a link's state of a chart that is no saved chart: an unsaved chart, whatever saved
 *   chart the page or the chart's own chartId names (Save makes a new chart of it).
 * - `view`: the view's own chart.
 */
export type Navigation =
    | { kind: 'saved'; id: string; state: ChartState | null }
    | { kind: 'linked'; state: ChartState }
    | { kind: 'view' };

/** What a chart says of a link whose state it cannot read. */
export function linkRefused(reason: string): string {
    return reason === 'newer' ? 'This link was made by a newer version of PowerChart Ultra and cannot be opened here.'
        : 'The chart in this link could not be read.';
}

/**
 * How long the entry an anonymous session left as its page went away waits for a signed-in start of
 * the same page in the same tab (Address.keepForSignIn, takeKeptEntry): a sign-in, with its MFA.
 */
export const SIGN_IN_KEEP_MS = 10 * 60_000;

/** The start of every key an entry kept for a sign-in is stored under in the tab (Address.keepForSignIn). */
const KEPT_PREFIX = 'pcu.signIn:';

/** Whether an entry kept at `at` may still be taken at `now`: within SIGN_IN_KEEP_MS, and not from a clock far ahead. */
const keptInTime = (at: unknown, now: number): at is number =>
    typeof at === 'number' && now - at <= SIGN_IN_KEEP_MS && at <= now + 60_000;

/** What this chart last wrote, when a change of it never reached the address: matches no entry. */
const UNWRITTEN = '\u0000unwritten';

/** An entry's chart that is no saved chart (see Address.targetOf). */
const UNSAVED = '\u0000unsaved';

export class Address {
    constructor(private host: AddressHost) {}

    /** The state last written to the fragment (or found there), so a change of the hash by this chart is not taken for a link. */
    lastHash: string | null = null;
    /** The chart on screen came from a link's state, which lists its pens itself (the chart sets it as it opens one). */
    fromLink = false;
    /**
     * The saved chart id of the address on screen. Perspective can keep the bound chartId of an
     * earlier page after the component changed the address (New, Delete), so the chart keeps its own.
     */
    routeId: string | null = null;
    /** The default chart shown after a denied link: not written to the address. */
    private urlHold: ChartState | null = null;
    /**
     * The chart a link's entry named as the chart took it from the address (as it started, pasted
     * into the tab, or Back and Forward to it): a saved chart (`id`, for a chart that does not own
     * the path, whose path cannot name it) or an unsaved chart (`id` null). While the chart's entry
     * in the address still names it, it is what the chart is asked for, over its own chartId (a
     * binding that comes after the link opened) and the path; the chart showing another one, or its
     * entry naming another or none, ends it.
     */
    private taken: { id: string | null } | null = null;

    private urlTimer: ReturnType<typeof setTimeout> | undefined;
    /** Browser Back or Forward came while the chart was starting: taken up once it has started (started). */
    private popWaiting = false;
    private urlPending = false;
    private urlAt = 0;
    private urlClaim: { scope: object; key: string } | null = null;
    private pathClaim: object | null = null;
    private claimant: UrlKeyClaimant = {
        changed: () => {
            if (!this.host.mounted()) return;
            // The chart that kept this key left: this one keeps the address from now on.
            if (this.urlOn() && this.host.ready()) this.scheduleUrl();
            this.host.redraw();
        }
    };

    // ----- lining up for the address -----

    /** Lines up for this chart's URL key (with urlState on; a dashboard tile has it off), and for the path. */
    claim(): void {
        const p = this.host.props();
        const scope = this.host.pageScope();
        const pathScope = routesCharts(p) ? scope : null;
        if (pathScope !== this.pathClaim) {
            if (this.pathClaim) pathOwners.release(this.pathClaim, PATH_KEY, this.claimant);
            this.pathClaim = pathScope;
            if (pathScope) pathOwners.claim(pathScope, PATH_KEY, this.claimant);
        }
        const key = p.urlState ? p.urlKey : null;
        if (this.urlClaim?.key === key && this.urlClaim?.scope === scope) return;
        this.releaseKey();
        if (key === null) return;
        this.urlClaim = { scope, key };
        if (!urlKeys.claim(scope, key, this.claimant) && !this.host.isDesigner()) {
            console.warn(`PowerChart Ultra: another chart on this page keeps urlKey "${key}", so this chart stays out of the URL. `
                + 'Give it its own urlKey, or set urlState to false.');
        }
    }

    /** Leaves both lines, the path's and the URL key's, and drops a change still waiting (the chart goes away). */
    release(): void {
        clearTimeout(this.urlTimer);
        this.urlPending = false;
        if (this.pathClaim) {
            pathOwners.release(this.pathClaim, PATH_KEY, this.claimant);
            this.pathClaim = null;
        }
        this.releaseKey();
    }

    private releaseKey() {
        if (!this.urlClaim) return;
        urlKeys.release(this.urlClaim.scope, this.urlClaim.key, this.claimant);
        this.urlClaim = null;
    }

    /** This chart keeps its state in the URL: urlState is on and no other chart on the page keeps its key. */
    urlOn(): boolean {
        const c = this.urlClaim;
        const p = this.host.props();
        return p.urlState && !!c && c.key === p.urlKey && urlKeys.keeps(c.scope, c.key, this.claimant);
    }

    /** Another chart on the page keeps this chart's urlKey: this one stays out of the URL. */
    urlShared(): boolean {
        const c = this.urlClaim;
        return !!c && urlKeys.sharedWith(c.scope, c.key, this.claimant);
    }

    /**
     * Whether this chart owns the page's address path (see pathOwners): a full chart that opens and
     * saves charts on its own route (chartUrl with {chartId}), the first such on the page, that
     * also keeps its urlKey (a saved chart's page would otherwise open with another chart's state).
     */
    ownsPath(): boolean {
        return !this.host.isDesigner() && !!this.pathClaim && pathOwners.keeps(this.pathClaim, PATH_KEY, this.claimant) && !this.urlShared();
    }

    // ----- reading the address -----

    /** Base of this project's pages in the address bar, such as /data/perspective/client/demo. */
    private projectBase(): string | null {
        const m = /^(.*\/data\/perspective\/client\/[^/]+)/.exec(this.host.location().pathname);
        return m ? m[1] : null;
    }

    /** The page of a saved chart (or, for null, the new-chart page), when the props give one. */
    chartPath(id: string | null): string | null {
        const base = this.projectBase();
        if (!base) return null;
        const p = this.host.props();
        const tpl = id ? p.chartUrl : p.newChartUrl;
        if (!tpl) return null;
        const path = id ? tpl.replace('{chartId}', encodeURIComponent(id)) : tpl;
        return base + (path.startsWith('/') ? path : `/${path}`);
    }

    /** Guard only outgoing paths. Perspective matches the concrete path relative to the project. */
    private missingPage(path: string | null): boolean {
        if (!path) return false;
        const pages = this.host.pages();
        const base = this.projectBase();
        if (!pages || !base) return false;
        // Match what Perspective will see: the browser resolves the address (dot segments, escapes),
        // Perspective's router decodes the pathname with decodeURI, and only the pathname is matched.
        let pathname: string;
        try {
            pathname = decodeURI(new URL(path, this.host.location().origin).pathname);
        } catch {
            return true; // Perspective's router cannot decode this address either.
        }
        if (pathname !== base && !pathname.startsWith(base + '/')) return false; // outside this project: left as main has it
        const route = pathname.slice(base.length) || '/';
        return !pages.some(page => {
            try { return !!page.match(route); }
            catch { return false; } // A malformed escape can throw while matching a parameter.
        });
    }

    /** The saved chart id of one of this chart's page addresses, null for the new-chart page. */
    chartIdOfPath(pathname: string): string | null | undefined {
        const base = this.projectBase();
        if (!base || !pathname.startsWith(base)) return undefined;
        const rest = pathname.slice(base.length);
        const norm = (x: string) => (x.startsWith('/') ? x : `/${x}`);
        const p = this.host.props();
        if (p.chartUrl && p.chartUrl.includes('{chartId}')) {
            const [pre, post] = norm(p.chartUrl).split('{chartId}');
            if (rest.startsWith(pre) && rest.endsWith(post) && rest.length > pre.length + post.length) {
                try {
                    return decodeURIComponent(rest.slice(pre.length, rest.length - post.length));
                } catch {
                    return undefined; // a damaged address
                }
            }
        }
        // Any other address of the project where this chart still stands (its new-chart page,
        // or a landing page showing the same view) has no saved chart.
        return null;
    }

    /**
     * The saved chart the page asks for without a link, one rule for the start, a change of the
     * chartId prop, a switch of configuration and Back past a link. Perspective keeps a page
     * parameter when the chart itself changed the address (after Delete or New the address says
     * /trends while the parameter still holds the old id): a parameter the address does not show is
     * stale. An address on the saved-chart route (chartUrl) names its chart itself: for the chart
     * that keeps the address, that id counts first, also when a new page load first hands over an
     * earlier page's parameter, and while its chartId is still empty (a binding that arrives after
     * the chart started). Any other chart has its own chartId.
     */
    private pageChartId(): string {
        const id = this.host.props().chartId;
        // (Only the chart that owns the path reads it.)
        if (!this.ownsPath()) return id;
        const pathname = this.host.location().pathname;
        const inPath = this.chartIdOfPath(pathname);
        if (inPath) return inPath;
        if (!id) return id;
        const own = this.chartPath(id);
        const fresh = this.chartPath(null);
        return own && fresh && pathname !== own && pathname === fresh ? '' : id;
    }

    /**
     * What the chart is asked for now, without a new link: the chart a link's entry named while that
     * entry is the chart's (`linkNow`: a saved chart, or null for the unsaved chart it opened, which
     * stays), else the saved chart the page asks for (pageChartId), else the view's chart.
     */
    asked(): Navigation | null {
        const link = this.linkNow();
        if (link) return link.id ? { kind: 'saved', id: link.id, state: null } : null;
        const id = this.pageChartId();
        return id ? { kind: 'saved', id, state: null } : { kind: 'view' };
    }

    /** The saved chart id the chart is asked for now (asked), null for none: an unsaved chart or the view's. */
    askedId(): string | null {
        const a = this.asked();
        return a?.kind === 'saved' ? a.id : null;
    }

    /**
     * Where the chart goes as it starts (also again after a switch of configuration): a link's entry
     * in the address (not the chart's own, see linkedEntry) counts first, on the saved chart it
     * names, or the path's, with its state on top, or as an unsaved chart when it is one; else the
     * saved chart the page asks for, else the view's chart. `refused`: an entry that cannot be read,
     * and why. The saved chart asked for is the route's from now on (routeId).
     */
    atStart(now: number): { to: Navigation; refused: 'invalid' | 'newer' | null } {
        const d = this.linkedEntry(now);
        const refused = d && !d.ok ? d.reason : null;
        const state = d?.ok ? d.entry.state : null;
        const asked = this.asked();
        const to: Navigation = asked?.kind === 'saved' ? { ...asked, state }
            : state ? { kind: 'linked', state } : { kind: 'view' };
        this.routeId = to.kind === 'saved' ? to.id : null;
        return { to, refused };
    }

    /**
     * The chartId prop changed: where the chart goes now (asked), or null when that is what it was
     * asked for already (a late chartId binding beside the saved chart a link or the path names, or
     * beside the unsaved chart a link opened, changes nothing). The saved chart asked for is the
     * route's from now on (routeId).
     */
    onChartIdChange(): Navigation | null {
        const was = this.routeId;
        const asked = this.asked();
        if (!asked) return null;
        const id = asked.kind === 'saved' ? asked.id : null;
        this.routeId = id;
        return id === was ? null : asked;
    }

    /** A switch of configuration: a saved chart the route named that the page no longer asks for is not the route's. */
    configurationSwitched(): void {
        if (!this.askedId()) this.routeId = null;
    }

    /** The chart a decoded entry names for this chart: a saved chart's id, `unsaved`, or null (the path's, or none). */
    private targetOf(entry: LinkEntry): string | typeof UNSAVED | null {
        if (entry.unsaved) return UNSAVED;
        // (A chart that does not own the path names its saved chart in its entry: one without is no
        // saved chart, also in a link made before the mark. The path names the path owner's unless its page is missing.)
        if (this.ownsPath()) return entry.chartId && this.missingPage(this.chartPath(entry.chartId)) ? entry.chartId : null;
        return entry.chartId ?? (entry.state ? UNSAVED : null);
    }

    /** The chart the chart's entry in the address names now (null: none, or no entry it keeps). */
    private entryTarget(): string | typeof UNSAVED | null {
        const encoded = this.urlOn() && !this.host.isDesigner() ? stateOf(this.host.location().hash, this.host.props().urlKey) : undefined;
        const d = encoded ? decodeEntry(encoded, Date.now()) : null;
        return d?.ok ? this.targetOf(d.entry) : null;
    }

    /** The link while the chart's entry still names its chart; else it ends. */
    private linkNow(): { id: string | null } | null {
        if (this.taken && this.entryTarget() !== (this.taken.id ?? UNSAVED)) this.taken = null;
        return this.taken;
    }

    /** A link's entry read: the chart it names is the chart's from now on (see taken). */
    private takeLink(entry: LinkEntry): void {
        const target = this.targetOf(entry);
        this.taken = target === null ? null : { id: target === UNSAVED ? null : target };
    }

    /**
     * The chart's entry in the address's fragment under its key, read, if it keeps the URL and has
     * one that is not its own: the entry it wrote or applied last is what is on screen (a chart that
     * starts again after a switch of configuration keeps its chart, not the echo of it as a link).
     * A link's entry read is the chart's from now on (takeLink).
     */
    private linkedEntry(now: number): ReturnType<typeof decodeEntry> | null {
        const encoded = this.urlOn() && !this.host.isDesigner() ? stateOf(this.host.location().hash, this.host.props().urlKey) : undefined;
        const d = encoded && encoded !== this.lastHash ? decodeEntry(encoded, now) : null;
        if (d?.ok) this.takeLink(d.entry);
        return d;
    }

    /**
     * Whether this chart's entry carries the id of the saved chart on screen: it keeps an entry and
     * the path is not its own or its page is missing. A link always carries it, as does a state: whoever
     * opens it opens that chart with the state, whatever their own chartId binding asks for. Only
     * the address of a chart its own chartId asks for, as saved, keeps no entry.
     */
    private idInEntry(id: string, kept: ChartState | null, link: boolean): boolean {
        if (!this.urlOn()) return false;
        if (this.ownsPath()) return this.missingPage(this.chartPath(id));
        return link || kept !== null || id !== this.host.props().chartId;
    }

    // ----- writing the address -----

    /**
     * The address follows the chart: a change on its own at once (after the state it sets is on
     * screen), quick changes such as a zoom with the wheel at most every 400 ms.
     */
    scheduleUrl(): void {
        if (this.host.isDesigner() || this.urlPending) return;
        this.urlPending = true;
        this.urlTimer = setTimeout(this.writeUrl, Math.max(0, this.urlAt + 400 - Date.now()));
    }

    /** A change still waiting to reach the address goes there at once when the page is left or reloaded. */
    flushUrl = (): void => {
        if (!this.urlPending) return;
        clearTimeout(this.urlTimer);
        this.writeUrl();
    };

    /** Where the tab keeps the entry of this chart a sign-in would lose: by the page's path and the chart's key. */
    private keptKey(): string {
        return `${KEPT_PREFIX}${this.host.location().pathname}:${this.host.props().urlKey}`;
    }

    /**
     * The page is left (pagehide), after flushUrl: an anonymous session's entry in the address is
     * kept in the tab, since a sign-in loads the page again without the address's fragment
     * (Perspective returns to the page's path only, 8.3.6) and the unsaved chart would be lost.
     * A signed-in session keeps nothing, so a sign-out or another user never gets its chart. Nothing
     * either in the Designer, with URL state off, or before the chart started (until then the user
     * is a stand-in and the address holds no entry of this chart yet).
     */
    keepForSignIn(anonymous: boolean, now: number): void {
        const store = this.host.storage?.();
        if (!store || this.host.isDesigner() || !this.urlOn() || !this.host.ready()) return;
        const encoded = anonymous ? stateOf(this.host.location().hash, this.host.props().urlKey) : undefined;
        try {
            if (encoded) store.setItem(this.keptKey(), JSON.stringify({ at: now, entry: encoded }));
            else store.removeItem(this.keptKey());
        } catch {
            // (A store that is full or refused keeps nothing: the page starts as it always did.)
        }
    }

    /**
     * The first start of the page, before atStart: an entry kept as the page was left anonymous
     * (keepForSignIn) goes back into the address for a signed-in session, within SIGN_IN_KEEP_MS and
     * while the address has no entry of this chart's own, and atStart reads it as a link. Taken once:
     * read and cleared at the first start, whoever starts. An entry this module cannot read (one from
     * a later version, after a downgrade) is dropped without a word: the user opened no link. Entries
     * of other pages and keys past their time are cleared too, so none waits until the tab closes.
     */
    takeKeptEntry(signedIn: boolean, now: number): void {
        const store = this.host.storage?.();
        if (!store || this.host.isDesigner() || !this.urlOn()) return;
        let kept: { at?: unknown; entry?: unknown } | null = null;
        try {
            const raw = store.getItem(this.keptKey());
            store.removeItem(this.keptKey());
            kept = raw ? JSON.parse(raw) : null;
        } catch {
            kept = null;
        }
        this.sweepKept(store, now);
        if (!signedIn || !kept || typeof kept !== 'object' || !keptInTime(kept.at, now) || typeof kept.entry !== 'string' || !kept.entry) return;
        if (!decodeEntry(kept.entry, now).ok) return;
        const loc = this.host.location();
        const key = this.host.props().urlKey;
        if (stateOf(loc.hash, key) !== undefined) return;
        this.setAddress(false, loc.pathname + loc.search + withStateInHash(loc.hash, kept.entry, key));
    }

    /** Clears every entry kept for a sign-in that is past its time or cannot be read as one. */
    private sweepKept(store: Pick<Storage, 'getItem' | 'removeItem' | 'key' | 'length'>, now: number): void {
        try {
            const keys: string[] = [];
            for (let i = 0; i < store.length; i++) {
                const k = store.key(i);
                if (k !== null && k.startsWith(KEPT_PREFIX)) keys.push(k);
            }
            for (const k of keys) {
                let at: unknown;
                try {
                    at = (JSON.parse(store.getItem(k) ?? 'null') as { at?: unknown } | null)?.at;
                } catch {
                    at = undefined;
                }
                if (!keptInTime(at, now)) store.removeItem(k);
            }
        } catch {
            // (A store that refuses: what it holds goes when the tab closes.)
        }
    }

    private writeUrl = (): void => {
        this.urlPending = false;
        this.urlAt = Date.now();
        if (!this.host.mounted()) return;
        const { chart, saved } = this.host.shown();
        // After a denied link the address stays clean until the user changes the chart.
        if (this.urlHold) {
            if (!saved && sameInAddress(chart, this.urlHold)) return;
            this.urlHold = null;
        }
        const encoded = this.encoded();
        const loc = this.host.location();
        const hash = this.urlOn() ? withStateInHash(loc.hash, encoded, this.host.props().urlKey) : loc.hash;
        // (A chart out of the address has nothing there: browser Back on the page leaves it as it is.)
        const was = this.lastHash;
        this.lastHash = this.urlOn() ? encoded : null;
        // (Refused: the address stays as it was, and so does what this chart last wrote there.)
        if (hash !== loc.hash && !this.setAddress(false, loc.pathname + loc.search + hash)) this.lastHash = was;
    };

    /**
     * Writes the address (a new entry with `push`), false when the browser refuses (too many
     * writes in a short time, an address past its longest): the address then stays as it is, and
     * the chart change that asked for it goes on.
     */
    private setAddress(push: boolean, url: string): boolean {
        const h = this.host.history();
        try {
            if (push) h.pushState(h.state, '', url);
            else h.replaceState(h.state, '', url);
            return true;
        } catch (e) {
            console.warn('PowerChart Ultra: the browser did not take the new address', e);
            return false;
        }
    }

    /**
     * The chart's entry as the address keeps it and its link carries it (one rule for both,
     * keptState, with the saved chart's id where idInEntry says), or null: none.
     */
    private encoded(link = false): string | null {
        const { chart, saved } = this.host.shown();
        const kept = keptState(chart, saved?.state ?? null, this.host.blank());
        // (An unsaved chart's state is marked so: it never opens on a saved chart the page names.)
        return encodeEntry(kept, saved && this.idInEntry(saved.id, kept, link) ? saved.id : null, !saved);
    }

    /** The address of a saved chart (or a new one): the path changes only for the chart that owns it. */
    navigate(id: string | null, push: boolean): void {
        this.routeId = id;
        // (Another chart on screen than the saved chart a link named: that link no longer counts.
        // New and Save end an unsaved chart's link too.)
        if (!id || id !== this.taken?.id) this.taken = null;
        // Only the chart that owns the path changes it (see ownsPath).
        if (!this.ownsPath()) return;
        const path = this.chartPath(id);
        const loc = this.host.location();
        if (!path || path === loc.pathname || this.missingPage(path)) return;
        // Other charts' entries in the fragment stay; this chart's own goes (it opens anew).
        const url = path + loc.search + (this.urlOn() ? withStateInHash(loc.hash, null, this.host.props().urlKey) : loc.hash);
        this.setAddress(push, url);
    }

    /**
     * A link that could not be opened: the chart shown instead (the default) is not written to the
     * address until the user changes it; with `clearLink`, the link's state goes from the address.
     */
    refused(shown: ChartState, clearLink: boolean): void {
        this.urlHold = shown;
        if (!clearLink) return;
        this.lastHash = null;
        this.clearHash();
    }

    /** Drops the chart state from the address, keeping anything else in the fragment. */
    private clearHash() {
        if (!this.urlOn() || this.host.isDesigner()) return;
        const loc = this.host.location();
        const hash = withStateInHash(loc.hash, null, this.host.props().urlKey);
        if (hash === loc.hash) return;
        this.setAddress(false, loc.pathname + loc.search + hash);
    }

    /**
     * The link to what is on screen: the saved chart's page, with the view in the fragment as the
     * address keeps it (keptState: when it differs from the saved one; for an unsaved chart, when
     * it is more than the view's empty chart). The fragment holds this chart's entry only, not the
     * other charts' on the page. A chart that keeps an entry but not the path keeps the page's path
     * (another chart's saved chart there) and always carries its saved chart in its entry, also the
     * one its own chartId asks for (the recipient's may ask for another); one out of the URL links
     * to its saved chart's own page.
     */
    link(): string | null {
        const { saved } = this.host.shown();
        const loc = this.host.location();
        const encoded = this.urlOn() ? this.encoded(true) : null;
        const path = saved ? this.linkPath(saved.id) : null;
        if (path === undefined) return null;
        // (Only this chart's entry goes along, also to the same page: never another chart's state.)
        return loc.origin + (path ?? loc.pathname) + loc.search + linkHash(encoded, this.host.props().urlKey, this.urlOn());
    }

    /**
     * A link to the saved chart `id` as saved (a Charts row's Copy link to chart): its own page where this chart
     * owns the path (or keeps out of the URL), else the page's path with an entry naming that chart alone.
     */
    savedLink(id: string): string | null {
        const loc = this.host.location();
        const path = this.linkPath(id);
        if (path === undefined) return null;
        const encoded = !path && this.urlOn() ? encodeEntry(null, id) : null;
        return loc.origin + (path ?? loc.pathname) + loc.search + linkHash(encoded, this.host.props().urlKey, this.urlOn());
    }

    /** Copy to the saved page, the current page (null), or leave the clipboard alone (undefined). */
    private linkPath(id: string): string | null | undefined {
        const path = this.ownsPath() || !this.urlOn() ? this.chartPath(id) : null;
        if (!this.missingPage(path)) return path;
        if (!this.urlOn()) return undefined;
        this.host.notice('No matching chart page. This link uses the current page and carries the chart after #.', 'info');
        return null;
    }

    // ----- the address changed -----

    /** The chart has started: a Back or Forward that came meanwhile is taken up now. */
    started(): void {
        if (this.popWaiting) this.onPopState();
    }

    /**
     * Browser Back or Forward to an address this chart made (New, Open, Save): the chart of that
     * address comes back on screen, a saved chart with its access checked again.
     */
    onPopState = (): void => {
        // (A write still waiting was for the entry left behind: it never lands on this one. What this
        // chart last wrote is then not what is on screen, so the address is never taken as already shown.)
        if (this.urlPending) {
            clearTimeout(this.urlTimer);
            this.urlPending = false;
            this.lastHash = UNWRITTEN;
        }
        // (A chart out of the URL never changed the address, so going back through it is not its own.)
        if (!this.host.mounted() || !this.ownsPath()) return;
        // (Back while the chart starts, a switch of configuration for one: done once it has started.)
        if (!this.host.ready()) {
            this.popWaiting = true;
            return;
        }
        this.popWaiting = false;
        const loc = this.host.location();
        const pathId = this.chartIdOfPath(loc.pathname);
        if (pathId === undefined) return; // not an address of this project
        const encoded = this.urlOn() ? stateOf(loc.hash, this.host.props().urlKey) : undefined;
        const d = encoded ? decodeEntry(encoded, Date.now()) : null;
        if (d && !d.ok) {
            // (A link that cannot be read, pasted into this tab: the browser says popstate before
            // hashchange. The chart on screen stays, and the notice says why, once.)
            if (encoded === this.lastHash) return;
            this.lastHash = encoded ?? null;
            this.host.notice(linkRefused(d.reason));
            return;
        }
        // A missing chart page puts the saved id in the fragment instead.
        const target = d?.ok ? this.targetOf(d.entry) : null;
        const id = target === UNSAVED ? null : target ?? pathId;
        const shown = this.host.shown().saved?.id ?? this.routeId ?? null;
        // Nothing to do when the address shows what is on screen already.
        if (id === shown && (encoded ?? null) === this.lastHash) return;
        const state = d?.ok ? d.entry.state : null;
        this.lastHash = encoded ?? null;
        this.taken = target === null ? null : { id };
        this.routeId = id;
        // A saved chart, again with its access checked: with the entry's state, or as saved; else a
        // state as a link opens (the address stays), else the view's chart.
        this.host.go(id ? { kind: 'saved', id, state } : state ? { kind: 'linked', state } : { kind: 'view' }, 'history');
    };

    /**
     * A link pasted into the same tab only changes the hash: its chart is applied. For a chart that
     * does not own the path (browser Back and Forward are left to it here, see onPopState), an entry
     * it applied or wrote that is gone from the address (Back past a pasted link) takes the chart
     * back to the one the page asks for without it: its own chartId, access checked, or the view's
     * chart.
     */
    onHashChange = (): void => {
        if (!this.host.mounted() || !this.host.ready() || !this.urlOn() || this.host.isDesigner()) return;
        const encoded = stateOf(this.host.location().hash, this.host.props().urlKey);
        if (!encoded && this.lastHash !== null && !this.ownsPath()) {
            this.lastHash = null;
            this.taken = null;
            const id = this.pageChartId();
            this.routeId = id || null;
            this.host.go(id ? { kind: 'saved', id, state: null } : { kind: 'view' }, 'history');
            return;
        }
        if (!encoded || encoded === this.lastHash) return;
        const d = decodeEntry(encoded, Date.now());
        if (!d.ok) {
            this.host.notice(linkRefused(d.reason));
            return;
        }
        this.lastHash = encoded;
        this.takeLink(d.entry);
        const state = d.entry.state;
        // An unsaved chart's state opens as one. A saved chart's page (the one on screen, for the
        // chart that owns the path), or for any other chart the saved chart its entry names: the
        // state applies only once its access is checked again.
        const id = this.taken ? this.taken.id : this.ownsPath() ? this.host.shown().saved?.id ?? this.routeId : null;
        this.routeId = id;
        if (id) this.host.go({ kind: 'saved', id, state }, 'paste');
        else if (state) this.host.go({ kind: 'linked', state }, 'paste');
    };
}
