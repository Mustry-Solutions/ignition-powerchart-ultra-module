import { addTags, MAX_TAG, MAX_TAGS, removeLast, removeTag, suggestions, usedTags } from '../chart/tagInput';

const OPEN = { offered: ['Kiln', 'Energy'], usersCreate: true };
const ONLY = { offered: ['Kiln', 'Energy'], usersCreate: false };

describe('tagInput', () => {
    it('adds typed tags, trimmed, once whatever the case, in the configuration\'s spelling', () => {
        expect(addTags([], '  line   2 ', OPEN)).toEqual({ tags: ['line 2'], rest: '' });
        expect(addTags(['Line 2'], 'line 2', OPEN)).toEqual({ tags: ['Line 2'], rest: '' });
        expect(addTags([], 'kiln', OPEN)).toEqual({ tags: ['Kiln'], rest: '' });
    });

    it('adds several at once with commas', () => {
        expect(addTags(['A'], 'b, ,c,energy', OPEN)).toEqual({ tags: ['A', 'b', 'c', 'Energy'], rest: '' });
    });

    it('refuses a tag too long, past the limit, or not offered when users may not make tags', () => {
        const long = 'x'.repeat(MAX_TAG + 1);
        expect(addTags([], `ok, ${long}, after`, OPEN)).toEqual({ tags: ['ok'], refused: `A tag has at most ${MAX_TAG} characters.`, rest: `${long}, after` });
        const ten = Array.from({ length: MAX_TAGS }, (_, i) => `t${i}`);
        expect(addTags(ten, 'one more', OPEN).refused).toBe(`A chart has at most ${MAX_TAGS} tags.`);
        expect(addTags([], 'Mine', ONLY)).toEqual({ tags: [], refused: '"Mine" is not one of this configuration\'s tags.', rest: 'Mine' });
        expect(addTags([], 'energy', ONLY)).toEqual({ tags: ['Energy'], rest: '' });
    });

    it('lets a tag the chart carries already come back whatever the rules', () => {
        expect(addTags([], 'old folder', { ...ONLY, carried: ['Old Folder'] })).toEqual({ tags: ['Old Folder'], rest: '' });
    });

    it('removes the last tag or one by its chip', () => {
        expect(removeLast(['a', 'b'])).toEqual(['a']);
        expect(removeLast([])).toEqual([]);
        expect(removeTag(['Kiln', 'b'], 'kiln')).toEqual(['b']);
    });

    it('suggests the configuration\'s tags first, then those used, matching what is typed', () => {
        expect(suggestions([], '', OPEN, ['Shift', 'kiln'])).toEqual(['Kiln', 'Energy', 'Shift']);
        expect(suggestions(['Kiln'], 'i', OPEN, ['Shift', 'Pilot'])).toEqual(['Shift', 'Pilot']);
        // (Those starting with what is typed first.)
        expect(suggestions([], 'li', { offered: ['Quality', 'Line 1'], usersCreate: true }, ['Utilities', 'Line 2']))
            .toEqual(['Line 1', 'Line 2', 'Quality', 'Utilities']);
        expect(suggestions([], '', ONLY, ['Shift'])).toEqual(['Kiln', 'Energy']);
    });

    it('lists the tags in use, the most used first', () => {
        expect(usedTags([{ tags: ['b', 'A'] }, { tags: ['a'] }, { tags: [] }])).toEqual(['A', 'b']);
    });
});
