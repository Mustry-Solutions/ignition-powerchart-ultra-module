/**
 * Short pen names for boxes short of room: a word or two, and never the same for two pens
 * ("Line 1 outlet flow" and "Line 2 outlet flow" are "L1 flow" and "L2 flow"). Pure.
 */

const words = (name: string) => name.replace(/\(.*?\)/g, '').trim().split(/\s+/).filter(Boolean);

/** The pen's last word, or its last two when the last is short ("Line 2 PH" is "2 PH"). */
export function shortName(name: string): string {
    const w = words(name);
    if (!w.length) return '';
    const last = w[w.length - 1];
    const s = last.length < 4 && w.length > 1 ? `${w[w.length - 2]} ${last}` : last;
    return s.length > 12 ? `${s.slice(0, 11)}…` : s;
}

/**
 * Short names for a set of pens that tell them apart: where two would read the same, the
 * first word that differs is put in front, with the initial of the word before it.
 */
export function shortNames(names: string[]): string[] {
    const base = names.map(shortName);
    return names.map((name, i) => {
        const same = names.filter((_, j) => j !== i && base[j] === base[i]);
        if (!same.length) return base[i];
        const w = words(name);
        const others = same.map(words);
        const k = w.findIndex((x, idx) => others.some((o) => o[idx] !== x));
        if (k < 0) return base[i];
        const mark = `${k > 0 && /^\d/.test(w[k]) ? w[k - 1][0] : ''}${w[k]}`;
        // (A mark the short name already has tells nothing apart: "Lab Lab pH".)
        if (base[i].split(' ').includes(mark)) return base[i];
        return `${mark.length > 6 ? mark.slice(0, 6) : mark} ${base[i]}`;
    });
}
