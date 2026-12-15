export type Translate = (term: string, ...values: (string | number)[]) => string;

/** Translate the fixed term before inserting names and values. A translated term may reorder them. */
export function translator(lookup: (term: string) => string): Translate {
    return (term, ...values) => {
        let text = lookup(term);
        if (!values.length) return text;
        // Never lose a name or value (for example the chart being deleted) to a missing placeholder.
        if (text !== term) {
            const expected = new Set(term.match(/\{\d+\}/g));
            const actual = new Set(text.match(/\{\d+\}/g));
            if (actual.size !== expected.size || [...expected].some((key) => !actual.has(key))) text = term;
        }
        return text.replace(/\{(\d+)\}/g, (token, index) => String(values[Number(index)] ?? token));
    };
}

export const english = translator((term) => term);
