import { editorBox, editorKey, PHONE_WIDTH, SHEET_DOCKS, SHEET_MAX, SHEET_MIN, stepPen } from '../chart/editor';

const key = (k: string, mods: Partial<{ altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }> = {}) =>
    ({ key: k, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, ...mods });

describe('where an editor opens', () => {
    test('a phone: the whole component', () => {
        expect(editorBox(390, 320)).toEqual({ placement: 'takeover', width: 390 });
        expect(editorBox(PHONE_WIDTH - 1, 320).placement).toBe('takeover');
    });

    test('a desktop: docked in the side panel\'s place, the panel\'s width within bounds', () => {
        expect(editorBox(1440, 320)).toEqual({ placement: 'dock', width: 320 });
        expect(editorBox(1440, 360)).toEqual({ placement: 'dock', width: 360 });
        expect(editorBox(1440, 200).width).toBe(SHEET_MIN);
        expect(editorBox(1440, 900).width).toBe(SHEET_MAX);
    });

    test('too narrow for the sheet and a plot side by side: over the chart', () => {
        expect(editorBox(PHONE_WIDTH, 320)).toEqual({ placement: 'overlay', width: 320 });
        expect(editorBox(739, 320).placement).toBe('overlay');
    });

    test('under 900 px over the chart too, so the chart keeps its plots while the editor is open', () => {
        expect(editorBox(760, 320).placement).toBe('overlay');
        expect(editorBox(SHEET_DOCKS - 1, 320).placement).toBe('overlay');
        expect(editorBox(SHEET_DOCKS, 320).placement).toBe('dock');
        // (A wide sheet still leaves the plot its room.)
        expect(editorBox(SHEET_DOCKS, 420).placement).toBe('dock');
        expect(editorBox(SHEET_DOCKS, 500).placement).toBe('dock');
    });

    test('before the component is measured: docked', () => {
        expect(editorBox(0, 320).placement).toBe('dock');
    });
});

describe('stepping from pen to pen', () => {
    const ids = ['p1', 'p2', 'c1'];

    test('previous and next in the list, without wrapping', () => {
        expect(stepPen(ids, 'p2', 1)).toBe('c1');
        expect(stepPen(ids, 'p2', -1)).toBe('p1');
        expect(stepPen(ids, 'c1', 1)).toBeNull();
        expect(stepPen(ids, 'p1', -1)).toBeNull();
    });

    test('a pen no longer in the list: the first or the last', () => {
        expect(stepPen(ids, 'gone', 1)).toBe('p1');
        expect(stepPen(ids, 'gone', -1)).toBe('c1');
        expect(stepPen([], 'gone', 1)).toBeNull();
    });
});

describe('keys in an editor', () => {
    test('Escape closes, Alt+Up and Alt+Down step', () => {
        expect(editorKey(key('Escape'), 'INPUT')).toBe('close');
        expect(editorKey(key('ArrowUp', { altKey: true }), 'INPUT')).toBe('prev');
        expect(editorKey(key('ArrowDown', { altKey: true }), 'BUTTON')).toBe('next');
    });

    test('plain arrows, other modifiers and a select keep their own meaning', () => {
        expect(editorKey(key('ArrowDown'), 'INPUT')).toBeNull();
        expect(editorKey(key('ArrowDown', { altKey: true, shiftKey: true }), 'INPUT')).toBeNull();
        expect(editorKey(key('ArrowDown', { altKey: true, ctrlKey: true }), 'INPUT')).toBeNull();
        expect(editorKey(key('ArrowDown', { altKey: true }), 'SELECT')).toBeNull();
        expect(editorKey(key('ArrowDown', { altKey: true }), 'select')).toBeNull();
    });
});
