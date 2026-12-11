/**
 * The tags input of the Save, Save a copy and Rename dialogs: what typing, a comma or Enter, a
 * suggestion and Backspace do to a chart's tags, by the gateway's rules (`ChartTags`): each tag
 * trimmed with its runs of white space one space (`squeeze`), 1 to 40 characters, at most 10, two that differ
 * only in case one, the configuration's spelling of a tag it offers. When users may not make tags,
 * only the configuration's tags (and those the chart carries already) can be added. A comma separates
 * tags where they are typed (a full-width or an ideographic comma too, as an input method types one:
 * `SEPARATOR`), so a typed tag has none; a tag picked whole (a suggestion) is added as it
 * is (`addTag`), and the configuration's tags have none (the gateway refuses one with a comma). Pure.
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

const key = (t: string) => t.toLowerCase();

/**
 * What ends a typed tag: a comma, also the full-width one (U+FF0C) and the ideographic one (U+3001) an input
 * method types for it. The browser's only: the gateway refuses the ASCII comma alone, and a tag typed with
 * the others is split here before it is sent.
 */
export const SEPARATOR = /[,\uFF0C\u3001]/;

/**
 * Each run of white space one space, then trimmed: white space as the gateway's `ChartTags.squeeze`
 * reads it (Unicode's, a no-break space too, and the zero-width no-break space), so a tag typed with
 * a no-break space is the same tag as one typed with a space.
 */
export const SPACE = /[\s\u0085]+/g;

export function squeeze(t: string): string {
    return t.replace(SPACE, ' ').trim();
}

/**
 * The tags after `typed` was added (several when it holds commas): each in the configuration's or
 * the chart's spelling when it has one, a tag there already left alone. Stops at the first that
 * cannot be added, with why (`refused`); `rest` is what stays typed (that one and the rest).
 */
export function addTags(current: string[], typed: string, rules: TagRules): { tags: string[]; refused?: string; rest: string } {
    const parts = typed.split(SEPARATOR);
    let tags = [...current];
    for (let i = 0; i < parts.length; i++) {
        const r = addTag(tags, parts[i], rules);
        if (r.refused) return { tags, refused: r.refused, rest: parts.slice(i).join(',').trim() };
        tags = r.tags;
    }
    return { tags, rest: '' };
}

/**
 * The tags after the one tag `tag` was added whole (a suggestion picked: never split at a comma), in
 * the configuration's or the chart's spelling when it has one; a tag there already left alone. Refused
 * with why when it may not be added.
 */
export function addTag(current: string[], tag: string, rules: TagRules): { tags: string[]; refused?: string } {
    const t = squeeze(tag);
    if (!t || current.some((x) => key(x) === key(t))) return { tags: current };
    const offered = rules.offered.find((x) => key(x) === key(t));
    const carried = rules.carried?.find((x) => key(x) === key(t));
    if (!offered && !carried) {
        if (!rules.usersCreate) return { tags: current, refused: `"${t}" is not one of this configuration's tags.` };
        if (t.length > MAX_TAG) return { tags: current, refused: `A tag has at most ${MAX_TAG} characters.` };
        if (t.includes(',')) return { tags: current, refused: 'A tag has no comma: a comma separates tags.' };
    }
    if (current.length >= MAX_TAGS) return { tags: current, refused: `A chart has at most ${MAX_TAGS} tags.` };
    return { tags: [...current, offered ?? carried ?? t] };
}

/**
 * The tags a new chart (a copy too) starts with from `tags`, by the rules now: those that may be added,
 * and those left out with why (no longer offered, too long, past the limit), so the dialog says so.
 */
export function startTags(tags: string[], rules: TagRules): { tags: string[]; leftOut: string[] } {
    let kept: string[] = [];
    const leftOut: string[] = [];
    for (const t of tags) {
        const r = addTag(kept, t, { ...rules, carried: [] });
        if (r.refused) leftOut.push(t);
        else kept = r.tags;
    }
    return { tags: kept, leftOut };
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
 * starting with it first), at most `MAX_SUGGESTIONS`; a used tag only when a save would take it as a new
 * one (`savable`). When users may not make tags, the configuration's tags only (and the chart's own),
 * every one that matches (at most the configuration's own maximum, `ChartTags.MAX_OFFERED`).
 */
export function suggestions(current: string[], typed: string, rules: TagRules, used: string[]): string[] {
    return tagOffers(current, typed, rules, used).shown;
}

/**
 * The tag a key moves to in the list of tags to pick, one tab stop (a roving tabindex, as the usage
 * dialog's weeks): Right and Down the next, Left and Up the one before, Home and End the first and last,
 * stopping at either end; null for any other key or an empty list.
 */
export function offerStep(index: number, count: number, key: string): number | null {
    if (count <= 0) return null;
    const i = Math.min(Math.max(index, 0), count - 1);
    if (key === 'Home') return 0;
    if (key === 'End') return count - 1;
    if (key === 'ArrowRight' || key === 'ArrowDown') return Math.min(i + 1, count - 1);
    if (key === 'ArrowLeft' || key === 'ArrowUp') return Math.max(i - 1, 0);
    return null;
}

/**
 * Whether there is no tag to give a chart: users may not make tags, the configuration offers none and the chart
 * carries none it may keep (`carried`, Rename's: one taken off can be put back).
 */
export function noTagsToPick(rules: TagRules): boolean {
    return !rules.usersCreate && rules.offered.length === 0 && (rules.carried ?? []).length === 0;
}

/**
 * The name of the tags to pick (`tagOffers`' `shown`): "Suggested tags" when users make their own; else whose they
 * are, the configuration's, the chart's own it carries (`carried`), or both.
 */
export function offersLabel(shown: string[], rules: TagRules): string {
    if (rules.usersCreate) return 'Suggested tags';
    const offered = new Set(rules.offered.map(key));
    const own = shown.filter((t) => !offered.has(key(t))).length;
    if (own === 0) return "This configuration's tags";
    return own === shown.length ? "This chart's tags" : "This configuration's tags and this chart's";
}

/**
 * The suggestions shown (`suggestions`) and how many more match than are shown: when users make their own
 * tags, those past `MAX_SUGGESTIONS`, which typing finds ("22 more: type to find them"); else none, as every
 * one of the configuration's tags that matches is shown, in a list that scrolls.
 */
export function tagOffers(current: string[], typed: string, rules: TagRules, used: string[]): { shown: string[]; more: number } {
    const t = key(squeeze(typed));
    const seen = new Set(current.map(key));
    const out: string[] = [];
    // (A tag of another chart only as a save would take it: one from before the rules, too long or with a
    // comma, stays on its chart but is not offered for this one.)
    const pool = rules.usersCreate ? [...rules.offered, ...used.filter(savable)] : [...rules.offered, ...(rules.carried ?? [])];
    for (const s of pool) {
        if (seen.has(key(s)) || (t && !key(s).includes(t))) continue;
        seen.add(key(s));
        out.push(s);
    }
    // (Ranked, then cut: those starting with what was typed first, a stable sort keeping the order above
    // within each half.)
    const ranked = t ? out.sort((a, b) => Number(!key(a).startsWith(t)) - Number(!key(b).startsWith(t))) : out;
    if (!rules.usersCreate) return { shown: ranked, more: 0 };
    return { shown: ranked.slice(0, MAX_SUGGESTIONS), more: Math.max(0, ranked.length - MAX_SUGGESTIONS) };
}

/** Whether a save takes `tag` as a tag a user makes (the gateway's `ChartTags.clean`): not empty, not too long, no comma. */
export function savable(tag: string): boolean {
    const t = squeeze(tag);
    return t.length > 0 && t.length <= MAX_TAG && !t.includes(',');
}

/**
 * What Enter adds from the suggestions when users may not make tags: the one that is what was typed (as
 * tags are compared: white space squeezed, ignoring case), else the first; none without suggestions.
 */
export function enterPick(typed: string, offered: string[]): string | undefined {
    const t = key(squeeze(typed));
    return offered.find((s) => key(squeeze(s)) === t) ?? offered[0];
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

/**
 * Whether a key or input event is part of an IME composition (a Japanese, Chinese or Korean input method
 * still choosing what it types): its Enter or comma picks a candidate, never a tag. `keyCode` 229 is what
 * browsers that do not set `isComposing` on the keydown give.
 */
export function composing(e: { isComposing?: boolean; keyCode?: number }): boolean {
    return e.isComposing === true || e.keyCode === 229;
}

/**
 * Whether the text typed ends one or more tags (a comma in it) as it stands: never while an input method
 * composes, and again once its composition is committed (`compositionend`), so a comma it put in ends the tag
 * then, not at the next key.
 */
export function endsTags(value: string, composingNow: boolean): boolean {
    return !composingNow && SEPARATOR.test(value);
}
