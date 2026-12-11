import { addTag, composing, endsTags, enterPick, addTags, MAX_SUGGESTIONS, MAX_TAG, MAX_TAGS, removeLast, removeTag, squeeze, startTags, tagOffers, usedTags, noTagsToPick, chartsOwn, offerStep } from '../chart/tagInput';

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

    it('adds a tag picked whole, never split at a comma', () => {
        // (A tag the chart carries from a folder may hold a comma: picked, it comes back as it is.)
        expect(addTag([], 'Plant, east', { ...OPEN, carried: ['Plant, east'] })).toEqual({ tags: ['Plant, east'] });
        expect(addTag([], 'energy', ONLY)).toEqual({ tags: ['Energy'] });
        expect(addTag([], 'a, b', OPEN).refused).toBe('A tag has no comma: a comma separates tags.');
        expect(addTag(Array.from({ length: MAX_TAGS }, (_, i) => `t${i}`), 'Kiln', OPEN).refused).toBe(`A chart has at most ${MAX_TAGS} tags.`);
    });

    it('starts a new chart with the tags the rules allow now, and says which were left out', () => {
        expect(startTags(['Kiln', 'Mine', 'x'.repeat(MAX_TAG + 1)], ONLY)).toEqual({ tags: ['Kiln'], leftOut: ['Mine', 'x'.repeat(MAX_TAG + 1)] });
        expect(startTags(['Kiln', 'Mine'], OPEN)).toEqual({ tags: ['Kiln', 'Mine'], leftOut: [] });
    });

    it('removes the last tag or one by its chip', () => {
        expect(removeLast(['a', 'b'])).toEqual(['a']);
        expect(removeLast([])).toEqual([]);
        expect(removeTag(['Kiln', 'b'], 'kiln')).toEqual(['b']);
    });

    it('suggests a tag of another chart only when a save would take it', () => {
        const legacy = ['Line 1, Line 2', 'x'.repeat(MAX_TAG + 1), '  ', 'Kiln area'];
        expect(tagOffers([], '', { offered: [], usersCreate: true }, legacy).shown).toEqual(['Kiln area']);
        expect(tagOffers([], 'line', { offered: [], usersCreate: true }, legacy).shown).toEqual([]);
        // (The configuration's own and the chart's carried tags are offered as they are.)
        expect(tagOffers([], '', { offered: ['Kiln'], usersCreate: false, carried: ['Old, folder'] }, legacy).shown)
            .toEqual(['Kiln', 'Old, folder']);
    });

    it('suggests the configuration\'s tags first, then those used, matching what is typed', () => {
        expect(tagOffers([], '', OPEN, ['Shift', 'kiln']).shown).toEqual(['Kiln', 'Energy', 'Shift']);
        expect(tagOffers(['Kiln'], 'i', OPEN, ['Shift', 'Pilot']).shown).toEqual(['Shift', 'Pilot']);
        // (Those starting with what is typed first.)
        expect(tagOffers([], 'li', { offered: ['Quality', 'Line 1'], usersCreate: true }, ['Utilities', 'Line 2']).shown)
            .toEqual(['Line 1', 'Line 2', 'Quality', 'Utilities']);
        expect(tagOffers([], '', ONLY, ['Shift']).shown).toEqual(['Kiln', 'Energy']);
        // (Ranked before they are cut: a tag starting with what is typed is never cut for those that only hold it.)
        const holding = Array.from({ length: MAX_SUGGESTIONS + 3 }, (_, i) => `Area ${i} kiln`);
        const ranked = tagOffers([], 'kil', { offered: [], usersCreate: true }, [...holding, 'Kiln 9']).shown;
        expect(ranked).toHaveLength(MAX_SUGGESTIONS);
        expect(ranked[0]).toBe('Kiln 9');
    });

    it('shows every tag of a configuration that keeps charts to its own, filtered as typed', () => {
        const offered = Array.from({ length: 30 }, (_, i) => `Area ${i + 1}`);
        const only = { offered, usersCreate: false };
        expect(tagOffers([], '', only, [])).toEqual({ shown: offered, more: 0 });
        expect(tagOffers(['Area 2'], '', only, []).shown).toHaveLength(29);
        expect(tagOffers([], 'area 1', only, []).shown).toEqual(['Area 1', ...offered.filter((t) => /^Area 1\d$/.test(t))]);
    });

    it('says how many more match than are shown where users make their own tags', () => {
        const used = Array.from({ length: 30 }, (_, i) => `Area ${i + 1}`);
        const open = { offered: [], usersCreate: true };
        expect(tagOffers([], '', open, used)).toEqual({ shown: used.slice(0, MAX_SUGGESTIONS), more: 30 - MAX_SUGGESTIONS });
        expect(tagOffers([], 'area 2', open, used).more).toBe(11 - MAX_SUGGESTIONS);
        expect(tagOffers([], 'area 30', open, used)).toEqual({ shown: ['Area 30'], more: 0 });
    });

    it('offers the chart\'s own tags not on it, last and never cut, also where users make their own', () => {
        // (A folder's tag from before, with a comma, taken off in Rename: typing it would split it, so it is offered.)
        const used = Array.from({ length: 30 }, (_, i) => `Area ${i + 1}`);
        const rules = { offered: ['Energy'], usersCreate: true, carried: ['Plant, east', 'Energy'] };
        const all = tagOffers([], '', rules, used);
        expect(all.shown).toHaveLength(MAX_SUGGESTIONS + 1);
        expect(all.shown[0]).toBe('Energy');
        expect(all.shown[MAX_SUGGESTIONS]).toBe('Plant, east');
        expect(all.more).toBe(1 + 30 - MAX_SUGGESTIONS);
        expect(tagOffers([], 'plant', rules, used)).toEqual({ shown: ['Plant, east'], more: 0 });
        // (On the chart now: not offered.)
        expect(tagOffers(['plant, EAST'], '', rules, []).shown).toEqual(['Energy']);
        // (Kept to the configuration's tags: the same, after them.)
        expect(tagOffers([], '', { ...rules, usersCreate: false }, used).shown).toEqual(['Energy', 'Plant, east']);
        // (Picked whole, as it is.)
        expect(addTag([], 'Plant, east', rules)).toEqual({ tags: ['Plant, east'] });
    });

    it('takes on Enter the suggestion that is what was typed, else the first', () => {
        const offered = tagOffers([], 'line 1', { offered: ['Line 10', 'Line 1', 'Line 11'], usersCreate: false }, []).shown;
        expect(offered[0]).toBe('Line 10');
        expect(enterPick('line\u00a01 ', offered)).toBe('Line 1');
        expect(enterPick('line', offered)).toBe('Line 10');
        expect(enterPick('line 1', [])).toBeUndefined();
    });

    it('lists the tags in use, the most used first', () => {
        expect(usedTags([{ tags: ['b', 'A'] }, { tags: ['a'] }, { tags: [] }])).toEqual(['A', 'b']);
    });
    it('reads white space as the gateway does: a no-break space is a space', () => {
        expect(squeeze('\u00a0Line\u202f\u00a0 1\ufeff\u0085')).toBe('Line 1');
        expect(addTag([], 'Line\u00a01', { offered: ['Line 1'], usersCreate: false })).toEqual({ tags: ['Line 1'] });
        expect(addTag(['Line 1'], 'line\u00a01', { offered: [], usersCreate: true })).toEqual({ tags: ['Line 1'] });
    });

    it('compares tags by their letters alone, whatever the browser\'s language', () => {
        // (As the gateway's Locale.ROOT: in Turkish a capital I is no i.)
        const spy = jest.spyOn(String.prototype, 'toLocaleLowerCase').mockImplementation(function (this: string) {
            return this.replace(/I/g, 'ı').toLowerCase();
        });
        try {
            expect(addTag(['KILN'], 'kiln', OPEN).tags).toEqual(['KILN']);
            expect(addTag([], 'mixing', { ...ONLY, offered: ['MIXING'] }).tags).toEqual(['MIXING']);
        } finally {
            spy.mockRestore();
        }
    });
});

describe('an input method composing', () => {
    test('its Enter, comma and Backspace are its own, never a tag\'s', () => {
        expect(composing({ isComposing: true, keyCode: 13 })).toBe(true);
        // (Browsers that do not set isComposing on the keydown give key code 229.)
        expect(composing({ isComposing: false, keyCode: 229 })).toBe(true);
        expect(composing({ keyCode: 229 })).toBe(true);
        expect(composing({ isComposing: false, keyCode: 13 })).toBe(false);
        expect(composing({})).toBe(false);
    });

    test('a comma it put in ends the tag once the composition is committed, not before', () => {
        expect(endsTags('Line 1,', true)).toBe(false);
        expect(endsTags('Line 1,', false)).toBe(true);
        expect(endsTags('Line 1', false)).toBe(false);
    });

    it('takes a full-width or an ideographic comma for a comma where a tag is typed', () => {
        // (As an input method types them, at compositionend or in an input's change alike.)
        expect(endsTags('\u30E9\u30A4\u30F3\uFF0C', false)).toBe(true);
        expect(endsTags('\u7EBF\u4E00\u3001', false)).toBe(true);
        expect(endsTags('\u7EBF\u4E00\u3001', true)).toBe(false);
        expect(addTags([], 'Line 1\uFF0CLine 2\u3001Kiln', OPEN)).toEqual({ tags: ['Line 1', 'Line 2', 'Kiln'], rest: '' });
        expect(addTags([], 'Line 1\uFF0C', OPEN)).toEqual({ tags: ['Line 1'], rest: '' });
    });
});

describe('offerStep: the one tab stop of the tags to pick', () => {
    test('arrows step and stop at the ends, Home and End jump, other keys are not its', () => {
        expect(offerStep(0, 3, 'ArrowRight')).toBe(1);
        expect(offerStep(1, 3, 'ArrowDown')).toBe(2);
        expect(offerStep(2, 3, 'ArrowRight')).toBe(2);
        expect(offerStep(1, 3, 'ArrowLeft')).toBe(0);
        expect(offerStep(0, 3, 'ArrowUp')).toBe(0);
        expect(offerStep(1, 3, 'Home')).toBe(0);
        expect(offerStep(0, 3, 'End')).toBe(2);
        expect(offerStep(0, 3, 'Enter')).toBeNull();
        expect(offerStep(0, 0, 'End')).toBeNull();
        // (A stop past a list that shrank as the user typed: from its last.)
        expect(offerStep(9, 3, 'ArrowLeft')).toBe(1);
    });

    test('no tags to pick only when none are offered and none may be made', () => {
        expect(noTagsToPick({ offered: [], usersCreate: false })).toBe(true);
        expect(noTagsToPick({ offered: ['Energy'], usersCreate: false })).toBe(false);
        expect(noTagsToPick({ offered: [], usersCreate: true })).toBe(false);
        // (A tag the chart carries, taken off in Rename, can be put back.)
        expect(noTagsToPick({ offered: [], usersCreate: false, carried: ['Old'] })).toBe(false);
        expect(noTagsToPick({ offered: [], usersCreate: false, carried: [] })).toBe(true);
    });

    test('the chart\'s own tags are those it carries that the configuration does not offer', () => {
        const rules = { offered: ['Energy'], usersCreate: true, carried: ['energy', 'Plant, east'] };
        expect(chartsOwn('Plant, east', rules)).toBe(true);
        expect(chartsOwn('ENERGY', rules)).toBe(false);
        expect(chartsOwn('Kiln', rules)).toBe(false);
    });
});
