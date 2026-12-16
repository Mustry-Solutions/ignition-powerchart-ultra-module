/**
 * What a chart knows of its tag pens' tags beyond their paths: each tag's info (name, unit,
 * format, data type, historian) and the limits of the tags whose pens draw them (alarm setpoints,
 * engineering range). It asks only for what is not known or asked yet, reads followed limits
 * again on request, and keeps replies in order: a slow older reply never puts back what a newer
 * one replaced, and once the chart's configuration changed (reset) nothing read under the old one
 * lands. The chart gives it a request function and its state; no React, so its races are tested
 * on their own.
 */
import { TagLimitsRead, TagNodeInfo } from '../chart/penFacts';
import { ReplyOrder } from '../chart/replyOrder';

/** The part of the chart's state the tag info loader writes. */
export interface TagInfoState {
    /** Tag info by lower-case path, as read (or why it could not be). */
    tagInfo: Record<string, TagNodeInfo | { error: string }>;
    /** Tags' limits as last read, by lower-case path. */
    tagLimits: Record<string, TagLimitsRead>;
}

export interface TagInfoHost {
    request<T = unknown>(op: string, payload: Record<string, unknown>): Promise<T>;
    state(): TagInfoState;
    /** Changes the chart's state from its latest value; null: no change. */
    update(fn: (s: TagInfoState) => Partial<TagInfoState> | null): void;
    mounted(): boolean;
}

/** One tag in a tagInfo answer: its info, or why it could not be read, with its limits when they were asked. */
type TagInfoItem = TagNodeInfo & { error?: string; message?: string; limitsTruncated?: boolean };

const low = (x: string) => x.toLowerCase();

export class TagInfoLoader {
    constructor(private host: TagInfoHost) {}

    /** Orders replies per tag (and per kind: info, limits). */
    private order = new ReplyOrder();
    /** Reads asked for and not answered yet ("info:" or "limits:" and the lower-case path), so they are not asked again meanwhile. */
    private asking = new Set<string>();
    /** Counts the configurations the chart switched to (see reset). */
    private generation = 0;

    /**
     * Reads what the chart does not know yet: the info of the tags in `tags`, and the limits of
     * those in `limitPaths` (a tag whose info could not be read has no limits to read).
     */
    async read(tags: string[], limitPaths: string[]): Promise<void> {
        const s = this.host.state();
        const known = (path: string) => s.tagInfo[low(path)];
        const failed = (path: string) => { const i = known(path); return !!i && 'error' in i; };
        const info = tags.filter((x) => !known(x) && !this.asking.has(`info:${low(x)}`));
        const limits = limitPaths.filter((x) => !s.tagLimits[low(x)] && !failed(x) && !this.asking.has(`limits:${low(x)}`));
        await this.send(info, limits, false);
    }

    /** Reads these tags' info and limits again from the tags themselves (limits that follow the tag). */
    async readAgain(paths: string[]): Promise<void> {
        await this.send(paths, paths, true);
    }

    /**
     * The chart's configuration changed in place: every one of these tags' info is read again
     * (also a tag whose read failed: it may be allowed now) with these limits. What is known
     * stays on screen until its answer replaces it; replies to reads before are dropped.
     */
    async renew(tags: string[], limitPaths: string[]): Promise<void> {
        this.generation++;
        this.order.reset();
        this.asking.clear();
        await this.send(tags, limitPaths, false);
    }

    /** A typed path must be readable under the current configuration before it replaces a pen. */
    async checkPath(path: string): Promise<string | null> {
        const items = await this.send([path], [path], true);
        const info = items?.[path];
        if (!info) return 'The gateway could not verify this tag. Try again.';
        return info.error ? info.message ?? info.error : null;
    }

    /** A tag's info that came with a browse or search answer: kept unless the chart knows it already. */
    learned(path: string, info: TagNodeInfo): void {
        const k = low(path);
        this.host.update((s) => (s.tagInfo[k] ? null : { tagInfo: { ...s.tagInfo, [k]: info } }));
    }

    /**
     * The chart's configuration switched, or what it allows to be read changed: what was read
     * before goes (it may allow other tags and historians), and so does every reply still on its way.
     */
    reset(): void {
        this.generation++;
        this.order.reset();
        this.asking.clear();
        this.host.update((s) => (Object.keys(s.tagInfo).length || Object.keys(s.tagLimits).length ? { tagInfo: {}, tagLimits: {} } : null));
    }

    private async send(infoPaths: string[], limitPaths: string[], fresh: boolean): Promise<Record<string, TagInfoItem> | undefined> {
        const paths = [...new Map([...infoPaths, ...limitPaths].map((x) => [low(x), x])).values()];
        if (!paths.length) return;
        const asked = [...infoPaths.map((x) => `info:${low(x)}`), ...limitPaths.map((x) => `limits:${low(x)}`)];
        if (!fresh) asked.forEach((k) => this.asking.add(k));
        const seq = this.order.issue();
        const generation = this.generation;
        try {
            const r = await this.host.request<{ items: Record<string, TagInfoItem> }>('tagInfo',
                fresh ? { paths, limits: limitPaths, fresh: true } : { paths, limits: limitPaths });
            if (!this.host.mounted() || generation !== this.generation) return;
            // Each tag's reply only when no later read's reply for it is in yet (decided here, in the
            // order replies land), merged into the latest state.
            const infos: Record<string, TagNodeInfo | { error: string }> = {};
            const limits: Record<string, TagLimitsRead> = {};
            for (const [path, i] of Object.entries(r.items ?? {})) {
                const k = low(path);
                if (this.order.accept(`info:${k}`, seq)) {
                    if (i.error) infos[k] = { error: i.message ?? i.error };
                    else {
                        const { limits: _l, limitsTruncated: _t, ...basic } = i;
                        void _l;
                        void _t;
                        infos[k] = basic;
                    }
                }
                if (!i.error && i.limits !== undefined && this.order.accept(`limits:${k}`, seq)) {
                    limits[k] = { levels: i.limits, ...(i.eng ? { eng: i.eng } : {}), ...(i.limitsTruncated ? { truncated: true } : {}) };
                }
            }
            this.host.update((s) => {
                const tagInfo = { ...s.tagInfo };
                const tagLimits = { ...s.tagLimits };
                let changed = false;
                // (A read again that says the same keeps the info as it was, so nothing redraws.)
                for (const [k, v] of Object.entries(infos)) {
                    if (JSON.stringify(tagInfo[k]) === JSON.stringify(v)) continue;
                    tagInfo[k] = v;
                    changed = true;
                }
                for (const [k, v] of Object.entries(limits)) {
                    if (JSON.stringify(tagLimits[k]) === JSON.stringify(v)) continue;
                    tagLimits[k] = v;
                    changed = true;
                }
                return changed ? { tagInfo, tagLimits } : null;
            });
            return r.items;
        } catch {
            // Pens still show with their path; history requests report their own errors.
            return undefined;
        } finally {
            // (After a reset these reads are no longer asked: the new configuration's are its own.)
            if (generation === this.generation) asked.forEach((k) => this.asking.delete(k));
        }
    }
}
