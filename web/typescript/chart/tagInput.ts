/**
 * The tags input of the Save, Save a copy and Rename dialogs: what typing, a comma or Enter, a
 * suggestion and Backspace do to a chart's tags, by the gateway's rules (`ChartTags`): each tag
 * trimmed with its runs of white space one space, 1 to 40 characters, at most 10, two that differ
 * only in case one, the configuration's spelling of a tag it offers. When users may not make tags,
 * only the configuration's tags (and those the chart carries already) can be added. Pure.
 */

export const MAX_TAGS = 10;
export const MAX_TAG = 40;
/** Most suggestions shown under the input. */
export const MAX_SUGGESTIONS = 8;

/** What may be added: the configuration's tags, whether users make their own, and the chart's tags when the dialog opened. */
export interface TagRules {
    offered: string[];
    usersCreate: boolean;
    /** Tags the chart carries already: they may stay or come back whatever the rules. */
    carried?: string[];
}

const key = (t: string) => t.toLocaleLowerCase();

/** Trimmed, each run of white space one space. */
export function squeeze(t: string): string {
    return t.trim().replace(/\s+/g, ' ');
}

/**
 * The tags after `typed` was added (several when it holds commas): each in the configuration's or
 * the chart's spelling when it has one, a tag there already left alone. Stops at the first that
 * cannot be added, with why (`refused`); `rest` is what stays typed (that one and the rest).
 */
export function addTags(current: string[], typed: string, rules: TagRules): { tags: string[]; refused?: string; rest: string } {
    const parts = typed.split(',');
    const tags = [...current];
    for (let i = 0; i < parts.length; i++) {
        const t = squeeze(parts[i]);
        if (!t || tags.some((x) => key(x) === key(t))) continue;
        const offered = rules.offered.find((x) => key(x) === key(t));
        const carried = rules.carried?.find((x) => key(x) === key(t));
        const tag = offered ?? carried ?? t;
        const rest = parts.slice(i).join(',').trim();
        if (!offered && !carried) {
            if (!rules.usersCreate) return { tags, refused: `"${t}" is not one of this configuration's tags.`, rest };
            if (t.length > MAX_TAG) return { tags, refused: `A tag has at most ${MAX_TAG} characters.`, rest };
        }
        if (tags.length >= MAX_TAGS) return { tags, refused: `A chart has at most ${MAX_TAGS} tags.`, rest };
        tags.push(tag);
    }
    return { tags, rest: '' };
}

/** The tags without the last one (Backspace in an empty input). */
export function removeLast(current: string[]): string[] {
    return current.slice(0, -1);
}

/** The tags without this one (its chip's ×). */
export function removeTag(current: string[], tag: string): string[] {
    return current.filter((t) => key(t) !== key(tag));
}

/**
 * What to offer under the input: the configuration's tags first, then the tags already used in the
 * list (by how often), none the chart carries, those holding the typed text (ignoring case; those
 * starting with it first), at most `MAX_SUGGESTIONS`. When users may not make tags, the
 * configuration's tags only (and the chart's own).
 */
export function suggestions(current: string[], typed: string, rules: TagRules, used: string[]): string[] {
    const t = key(squeeze(typed));
    const seen = new Set(current.map(key));
    const out: string[] = [];
    const pool = rules.usersCreate ? [...rules.offered, ...used] : [...rules.offered, ...(rules.carried ?? [])];
    for (const s of pool) {
        if (out.length >= MAX_SUGGESTIONS) break;
        if (seen.has(key(s)) || (t && !key(s).includes(t))) continue;
        seen.add(key(s));
        out.push(s);
    }
    // (A stable sort: within each half the order above stays.)
    return t ? out.sort((a, b) => Number(!key(a).startsWith(t)) - Number(!key(b).startsWith(t))) : out;
}

/** The tags used in the list, the most used first (then by name), each once in its first spelling. */
export function usedTags(charts: Array<{ tags: string[] }>): string[] {
    const counts = new Map<string, { tag: string; n: number }>();
    charts.forEach((c) => c.tags.forEach((t) => {
        const k = key(t);
        const was = counts.get(k);
        if (was) was.n++;
        else counts.set(k, { tag: t, n: 1 });
    }));
    return [...counts.values()].sort((a, b) => b.n - a.n || a.tag.localeCompare(b.tag)).map((x) => x.tag);
}
