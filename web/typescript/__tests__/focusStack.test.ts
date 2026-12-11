import { afterRestore, FocusStack, focusBack, menuStep, pickOpener, restoreFocusTarget } from '../chart/focusStack';

describe('focus stack', () => {
    const chart1 = { name: 'chart 1' };
    const chart2 = { name: 'chart 2' };

    test('an editor in each of two charts: each keeps the focus in its own chart only', () => {
        const s = new FocusStack<string, object>();
        s.push('editor 1', chart1);
        s.push('editor 2', chart2);
        // The focus moving into the other chart's editor is not pulled back by either.
        expect(s.pulls('editor 1', { inScope: false, inItem: false })).toBe(false);
        expect(s.pulls('editor 2', { inScope: true, inItem: true })).toBe(false);
        // A click on its own chart's plot is.
        expect(s.pulls('editor 1', { inScope: true, inItem: false })).toBe(true);
        expect(s.pulls('editor 2', { inScope: true, inItem: false })).toBe(true);
    });

    test('a confirmation over an editor keeps the focus; the editor takes it again once it closes', () => {
        const s = new FocusStack<string, object>();
        s.push('editor', chart1);
        s.push('confirm', chart1);
        expect(s.top(chart1)).toBe('confirm');
        // The focus in the confirmation is outside the editor, and the editor leaves it there.
        expect(s.pulls('editor', { inScope: true, inItem: false })).toBe(false);
        expect(s.pulls('confirm', { inScope: true, inItem: false })).toBe(true);
        s.remove('confirm');
        expect(s.top(chart1)).toBe('editor');
        expect(s.pulls('editor', { inScope: true, inItem: false })).toBe(true);
        s.remove('editor');
        expect(s.top(chart1)).toBeUndefined();
        expect(s.pulls('editor', { inScope: true, inItem: false })).toBe(false);
    });

    test('pushed again, a part becomes the newest of its scope once', () => {
        const s = new FocusStack<string, object>();
        s.push('a', chart1);
        s.push('b', chart1);
        s.push('a', chart1);
        expect(s.top(chart1)).toBe('a');
        s.remove('a');
        expect(s.top(chart1)).toBe('b');
    });

    test('the opener is the control pressed, else the focused one, else the one handed off', () => {
        expect(pickOpener('pencil', 'field of the other editor', null)).toBe('pencil');
        expect(pickOpener(null, 'pencil', 'earlier opener')).toBe('pencil');
        expect(pickOpener(null, null, 'earlier opener')).toBe('earlier opener');
        expect(pickOpener(null, null, null)).toBeNull();
    });
});

describe('the keys of an open menu', () => {
    test('the arrows go round its items, Home and End to either end, any other key nowhere', () => {
        expect(menuStep(-1, 3, 'ArrowDown')).toBe(0);
        expect(menuStep(-1, 3, 'ArrowUp')).toBe(2);
        expect(menuStep(2, 3, 'ArrowDown')).toBe(0);
        expect(menuStep(0, 3, 'ArrowUp')).toBe(2);
        expect(menuStep(1, 3, 'Home')).toBe(0);
        expect(menuStep(1, 3, 'End')).toBe(2);
        expect(menuStep(0, 1, 'ArrowDown')).toBe(0);
        expect(menuStep(0, 3, 'Tab')).toBeNull();
        expect(menuStep(-1, 0, 'ArrowDown')).toBeNull();
    });
});

describe('where the focus goes as a dialog opened from a row of the Charts list closes', () => {
    const more = 'row ⋯', row = 'row', list = 'list filter', toolbar = 'toolbar';
    test('cancelled: back on the ⋯ that opened it', () => {
        expect(focusBack(more, true, row, list, toolbar)).toBe(more);
    });
    test('done, the ⋯ gone with its row: the list, never the toolbar', () => {
        expect(focusBack(null, true, null, list, toolbar)).toBe(list);
    });
    test('the ⋯ gone, the row still there (listed elsewhere too): the row', () => {
        expect(focusBack(null, true, row, list, toolbar)).toBe(row);
    });
    test('a dialog opened elsewhere (a toolbar menu item gone): the chart\'s own place, as before', () => {
        expect(focusBack(null, false, null, null, toolbar)).toBe(toolbar);
    });
});

describe('where the focus goes once a chart of Recently deleted was restored by its Restore', () => {
    const rows = ['a', 'b', 'c'];
    test('the next row\'s Restore', () => {
        expect(afterRestore(rows, 'b', ['a', 'c'])).toBe('c');
    });
    test('the last row restored: the one before', () => {
        expect(afterRestore(rows, 'c', ['a', 'b'])).toBe('b');
    });
    test('the next one cannot take the focus (not the user\'s to restore, or gone meanwhile): the one after it', () => {
        expect(afterRestore(['a', 'b', 'c', 'd'], 'b', ['a', 'd'])).toBe('d');
        expect(afterRestore(['a', 'b', 'c'], 'b', ['a'])).toBe('a');
    });
    test('a restore that failed: back on its own Restore, its row still there', () => {
        expect(afterRestore(rows, 'b', ['a', 'b', 'c'])).toBe('b');
        expect(afterRestore(['a'], 'a', ['a'])).toBe('a');
    });
    test('none left: null, the heading', () => {
        expect(afterRestore(['a'], 'a', [])).toBeNull();
        expect(afterRestore(rows, 'b', [])).toBeNull();
    });
});

describe('restoreFocusTarget: the focus a restore took, given back', () => {
    const rows = ['a', 'b', 'c'];

    test('failed, the focus on nothing or on its own Restore: back on that Restore', () => {
        expect(restoreFocusTarget('nothing', rows, 'b', ['a', 'b', 'c'])).toBe('b');
        expect(restoreFocusTarget('own', rows, 'b', ['a', 'b', 'c'])).toBe('b');
    });

    test('never taken from another control (Show more, another row, the filter)', () => {
        expect(restoreFocusTarget('elsewhere', rows, 'b', ['a', 'b', 'c'])).toBeUndefined();
        expect(restoreFocusTarget('elsewhere', rows, 'b', ['a', 'c'])).toBeUndefined();
    });

    test('the list read after a failure no longer has its row (restored elsewhere): the next row, else the heading', () => {
        // (Its button gone with its row, the focus is on nothing.)
        expect(restoreFocusTarget('nothing', rows, 'b', ['a', 'c'])).toBe('c');
        expect(restoreFocusTarget('nothing', rows, 'c', ['a', 'b'])).toBe('b');
        expect(restoreFocusTarget('nothing', ['b'], 'b', [])).toBeNull();
    });
});
