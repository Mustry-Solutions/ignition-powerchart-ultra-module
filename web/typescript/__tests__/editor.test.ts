import { ChartGenerations, editorBox, editorKey, editorOn, PHONE_WIDTH, SHEET_DOCKS, SHEET_MAX, SHEET_MIN, stepPen } from '../chart/editor';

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

    test('a tablet (600 to 900 px): under the chart, as the side panel is, so the chart keeps its width and plots', () => {
        expect(editorBox(PHONE_WIDTH, 320)).toEqual({ placement: 'below', width: PHONE_WIDTH });
        expect(editorBox(640, 320).placement).toBe('below');
        expect(editorBox(760, 320)).toEqual({ placement: 'below', width: 760 });
        expect(editorBox(SHEET_DOCKS - 1, 320).placement).toBe('below');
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

describe('the chart an editor belongs to while another chart is on its way', () => {
    test('a pen editor opened on chart A during a slow open of chart B (both with a pen p1 on other tags) is A\'s: closed and refused once B is on screen', () => {
        const gens = new ChartGenerations();
        // Chart A on screen, its p1 on [default]A/Flow.
        gens.replace();
        const before = { kind: 'pen', id: 'p1', gen: gens.shown };
        // Chart B is asked for (its answer slow): A stays on screen, and its editors stay A's.
        const opening = gens.ask();
        expect(editorOn(before, gens.shown)).toBe(true);
        // An editor (a pen's, a calculated pen's draft) opened during the wait belongs to A.
        const during = { kind: 'pen', id: 'p1', gen: gens.shown };
        const draft = { kind: 'calc', editId: null, gen: gens.shown };
        expect(editorOn(during, gens.shown)).toBe(true);
        // B comes (its p1 on [default]B/Level), as asked: every editor of A closes, its submit refused.
        expect(gens.asked).toBe(opening);
        gens.show();
        expect(editorOn(before, gens.shown)).toBe(false);
        expect(editorOn(during, gens.shown)).toBe(false);
        expect(editorOn(draft, gens.shown)).toBe(false);
        // An editor opened on B is B's.
        const onB = { kind: 'pen', id: 'p1', gen: gens.shown };
        expect(editorOn(onB, gens.shown)).toBe(true);
    });

    test('an open that never comes (another chart asked for meanwhile) leaves the editors of the chart on screen', () => {
        const gens = new ChartGenerations();
        gens.replace();
        const editor = { kind: 'settings', gen: gens.shown };
        gens.ask();
        gens.ask();
        expect(editorOn(editor, gens.shown)).toBe(true);
        // A chart put on screen at once (New, a link, a switch of configuration) closes them at once.
        gens.replace();
        expect(editorOn(editor, gens.shown)).toBe(false);
    });
});
