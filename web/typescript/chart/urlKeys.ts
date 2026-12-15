/**
 * Which chart keeps a urlKey. Two charts on one page with the same urlKey would read and write
 * one entry of the address: each would open with the other's pens and range. The first chart
 * that claims a key keeps it; a later one with the same key stays out of the address (it
 * neither reads nor writes it). When the keeper goes, the next in line takes the key over.
 */

export interface UrlKeyClaimant {
    /** Whether this chart keeps its key changed (another chart left, or joined before it). */
    changed(): void;
}

export class UrlKeys {
    private scopes = new WeakMap<object, Map<string, UrlKeyClaimant[]>>();

    private line(scope: object, key: string): UrlKeyClaimant[] {
        let keys = this.scopes.get(scope);
        if (!keys) {
            keys = new Map();
            this.scopes.set(scope, keys);
        }
        let l = keys.get(key);
        if (!l) {
            l = [];
            keys.set(key, l);
        }
        return l;
    }

    /** Joins the line for a key; returns whether this chart keeps it. */
    claim(scope: object, key: string, who: UrlKeyClaimant): boolean {
        const l = this.line(scope, key);
        if (!l.includes(who)) l.push(who);
        return l[0] === who;
    }

    release(scope: object, key: string, who: UrlKeyClaimant): void {
        const keys = this.scopes.get(scope);
        const l = keys?.get(key);
        if (!keys || !l) return;
        const i = l.indexOf(who);
        if (i < 0) return;
        l.splice(i, 1);
        if (!l.length) keys.delete(key);
        else if (i === 0) l[0].changed();
    }

    keeps(scope: object, key: string, who: UrlKeyClaimant): boolean {
        return this.scopes.get(scope)?.get(key)?.[0] === who;
    }

    /** Whether another chart keeps this key (this one is in line behind it). */
    sharedWith(scope: object, key: string, who: UrlKeyClaimant): boolean {
        const l = this.scopes.get(scope)?.get(key);
        return !!l && l.includes(who) && l[0] !== who;
    }
}

/** The urlKeys of every chart in this browser window. */
export const urlKeys = new UrlKeys();

/**
 * Which chart owns the page's address path (its key is always PATH_KEY): of the charts on a page
 * that open and save charts on their own route (a full chart with a chartUrl), the first. Only it
 * reads its saved chart from the path and changes the path after Open, Save, New and Delete; every
 * other chart on the page opens the chart its own chartId names (a dashboard tile bound to another
 * chart on /trends/A).
 */
export const pathOwners = new UrlKeys();
export const PATH_KEY = 'path';

/** Whether a chart opens and saves charts on its own route, and so lines up for the path: a full, editable chart with a chartUrl. */
export function routesCharts(p: { display: string; readOnly: boolean; chartUrl: string }): boolean {
    return p.display !== 'clean' && !p.readOnly && p.chartUrl.includes('{chartId}');
}
