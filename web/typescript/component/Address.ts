/**
 * A chart's place in the browser's address: the saved chart's page in the path (chartUrl with
 * {chartId}, newChartUrl for a new chart) and the chart's state in the fragment under its urlKey.
 * It lines up for the page's path and its key with the other charts on the page (chart/urlKeys.ts),
 * keeps the address following what is on screen (quick changes at most every 400 ms), and turns
 * browser Back and Forward and a pasted link into what the chart shows. A chart that does not own the
 * page's path keeps the saved chart on screen in its entry instead (encodeEntry). The chart gives it its
 * props, the address bar and history, and what a change of the address does on screen (a host);
 * no React, so it is tested on its own.
 */
import { ChartState } from '../chart/state';
import { decodeEntry, encodeEntry, keptState, linkHash, sameInAddress, stateOf, withStateInHash } from '../chart/urlState';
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
    /** The tab's history (window.history). */
    history(): Pick<History, 'state' | 'pushState' | 'replaceState'>;
    /** Opens a saved chart again, its access checked, with a link's state on top (or as saved). */
    openChart(id: string, state: ChartState | null): void;
    /** Browser Back to the new-chart page: a new chart, the address left as it is. */
    newChart(): void;
    /**
     * A chart's state from the address on a page without a saved chart: a link pasted into the tab,
     * or browser Back or Forward to a new chart's address (`history`: the address is left as it is).
     * It opens as a link does.
     */
    linked(state: ChartState, history: boolean): void;
    /** A link that cannot be opened: why. */
    notice(text: string): void;
    /** Another chart took or left this chart's URL key: the chart is drawn again. */
    redraw(): void;
}

/** What a chart says of a link whose state it cannot read. */
export function linkRefused(reason: string): string {
    return reason === 'newer' ? 'This link was made by a newer version of PowerChart Ultra and cannot be opened here.'
        : 'The chart in this link could not be read.';
}

/** What this chart last wrote, when a change of it never reached the address: matches no entry. */
const UNWRITTEN = '\u0000unwritten';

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
     * For a chart that does not own the path: the saved chart a link's entry named as the chart
     * took it from the address (as it started, or pasted into the tab). While the chart's entry in
     * the address still names it, it is the chart this one is asked for, over its own chartId (a
     * binding that comes after the link opened); the chart showing another one, or its entry
     * naming another or none, ends it.
     */
    private linkedId: string | null = null;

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
     * The saved chart the page asks for, the one rule for the start, a change of the chartId prop,
     * a switch of configuration and a link pasted into the tab. Perspective keeps a page parameter
     * when the chart itself changed the address (after Delete or New the address says /trends
     * while the parameter still holds the old id): a parameter the address does not show is stale.
     * An address on the saved-chart route (chartUrl) names its chart itself: for the chart that
     * keeps the address, that id counts first, also when a new page load first hands over an
     * earlier page's parameter, and while its chartId is still empty (a binding that arrives after
     * the chart started), so a link to a saved chart opens on that chart with its state on top. For
     * any other chart, the saved chart a link's entry names counts before its own chartId while
     * that entry is the chart's (`linkedId`), also when the chartId binding comes after it opened.
     */
    requestedChartId(): string {
        const id = this.host.props().chartId;
        // (Only the chart that owns the path reads it: any other honours its link's entry, then its own chartId.)
        if (!this.ownsPath()) return this.linkedNow() || id;
        const pathname = this.host.location().pathname;
        const inPath = this.chartIdOfPath(pathname);
        if (inPath) return inPath;
        if (!id) return id;
        const own = this.chartPath(id);
        const fresh = this.chartPath(null);
        return own && fresh && pathname !== own && pathname === fresh ? '' : id;
    }

    /**
     * The chart's change of what its chartId asks for (the prop changed, or the chart starts): the
     * saved chart it is asked for now (requestedChartId), kept as the route's (routeId), and whether
     * that is another than the route's before. A late chartId binding beside the saved chart a link
     * or the path names already changes nothing.
     */
    reroute(): { id: string | null; changed: boolean } {
        const was = this.routeId;
        const id = this.requestedChartId() || null;
        this.routeId = id;
        return { id, changed: id !== was };
    }

    /** The saved chart the chart's entry in the address names now (null: none, or no entry it keeps). */
    private entryChartId(): string | null {
        const encoded = this.urlOn() && !this.host.isDesigner() ? stateOf(this.host.location().hash, this.host.props().urlKey) : undefined;
        const d = encoded ? decodeEntry(encoded, Date.now()) : null;
        return d?.ok ? d.entry.chartId : null;
    }

    /** linkedId while the chart's entry still names it; else it ends. */
    private linkedNow(): string | null {
        if (this.linkedId && this.entryChartId() !== this.linkedId) this.linkedId = null;
        return this.linkedId;
    }

    /**
     * The chart's entry in the address's fragment under its key, read, if it keeps the URL and has
     * one that is not its own: the entry it wrote or applied last is what is on screen (a chart that
     * starts again after a switch of configuration keeps its chart, not the echo of it as a link).
     * A link's entry read is the chart's from now on: the saved chart it names counts first
     * (requestedChartId).
     */
    linkedEntry(now: number): ReturnType<typeof decodeEntry> | null {
        const encoded = this.urlOn() && !this.host.isDesigner() ? stateOf(this.host.location().hash, this.host.props().urlKey) : undefined;
        const d = encoded && encoded !== this.lastHash ? decodeEntry(encoded, now) : null;
        if (d?.ok) this.linkedId = this.ownsPath() ? null : d.entry.chartId;
        return d;
    }

    /**
     * Whether this chart's entry carries the id of the saved chart on screen: it keeps an entry and
     * the path is not its own. A link always carries it, and so does an entry with a state: whoever
     * opens it opens that chart with the state, whatever their own chartId binding asks for. Only
     * the address of a chart its own chartId asks for, as saved, keeps no entry.
     */
    private idInEntry(id: string, kept: ChartState | null, link: boolean): boolean {
        return !this.ownsPath() && this.urlOn() && (link || kept !== null || id !== this.host.props().chartId);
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
        return encodeEntry(kept, saved && this.idInEntry(saved.id, kept, link) ? saved.id : null);
    }

    /** The address of a saved chart (or a new one): the path changes only for the chart that owns it. */
    navigate(id: string | null, push: boolean): void {
        this.routeId = id;
        // (Another chart on screen than the one a link named: that link no longer counts.)
        if (id !== this.linkedId) this.linkedId = null;
        // Only the chart that owns the path changes it (see ownsPath).
        if (!this.ownsPath()) return;
        const path = this.chartPath(id);
        const loc = this.host.location();
        if (!path || path === loc.pathname) return;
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
    link(): string {
        const { saved } = this.host.shown();
        const loc = this.host.location();
        const encoded = this.urlOn() ? this.encoded(true) : null;
        const inPath = saved && (this.ownsPath() || !this.urlOn());
        const path = (inPath ? this.chartPath(saved.id) : null) ?? loc.pathname;
        // (Only this chart's entry goes along, also to the same page: never another chart's state.)
        return loc.origin + path + loc.search + linkHash(encoded, this.host.props().urlKey, this.urlOn());
    }

    // ----- the address changed -----

    /** The chart has started: a Back or Forward that came meanwhile is taken up now. */
    started(): void {
        if (this.popWaiting) this.onPopState();
    }

    /**
     * Browser Back or Forward to an address this chart made (New, Open, Save): the chart of that
     * address comes back on screen, its access checked again.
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
        const id = this.chartIdOfPath(loc.pathname);
        if (id === undefined) return; // not an address of this project
        const encoded = this.urlOn() ? stateOf(loc.hash, this.host.props().urlKey) : undefined;
        const shown = this.host.shown().saved?.id ?? this.routeId ?? null;
        // Nothing to do when the address shows what is on screen already.
        if (id === shown && (encoded ?? null) === this.lastHash) return;
        const d = encoded ? decodeEntry(encoded, Date.now()) : null;
        if (d && !d.ok) {
            // (A link that cannot be read, pasted into this tab: the browser says popstate before
            // hashchange. The chart on screen stays, and the notice says why, once.)
            this.lastHash = encoded ?? null;
            this.host.notice(linkRefused(d.reason));
            return;
        }
        const state = d && d.ok ? d.entry.state : null;
        this.lastHash = encoded ?? null;
        if (id) {
            // A saved chart, again with its access checked: with the link's state, or as saved.
            this.routeId = id;
            this.host.openChart(id, state);
        } else if (state) {
            // A new chart's address with a state: that state, as a link opens (the address stays).
            this.routeId = null;
            this.host.linked(state, true);
        } else {
            this.host.newChart();
        }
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
            this.linkedId = null;
            const id = this.requestedChartId();
            if (id) this.host.openChart(id, null);
            else this.host.newChart();
            return;
        }
        if (!encoded || encoded === this.lastHash) return;
        const d = decodeEntry(encoded, Date.now());
        if (!d.ok) {
            this.host.notice(linkRefused(d.reason));
            return;
        }
        this.lastHash = encoded;
        if (!this.ownsPath()) this.linkedId = d.entry.chartId;
        // On a saved chart's page, or for a chart that does not own the path the saved chart its entry
        // names (else its own chartId's, as it starts): the state applies only once its access is checked again.
        const chartId = this.ownsPath() ? this.host.shown().saved?.id ?? this.routeId : this.requestedChartId() || null;
        if (chartId) {
            this.host.openChart(chartId, d.entry.state);
            return;
        }
        if (d.entry.state) this.host.linked(d.entry.state, false);
    };
}
