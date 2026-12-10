import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ConfirmDialog, confirmKey } from '../component/Dialogs';

const lost = (since: string) => `Some opens since ${since} could not be recorded, so this chart may have been opened. Delete it anyway.`;
const props = (check: string | undefined, checkKey?: string) => ({ title: 'Delete chart', text: 'Delete "Kiln"?', ok: 'Delete',
    busy: false, error: null, check, checkKey, onOk: () => undefined, onClose: () => undefined });

describe('the confirmation box of a clean-up delete', () => {
    test('a tick holds for the warning it was given for; another warning unticks it and Delete needs a new tick', () => {
        const first = props(lost('Mon 7 Dec 10:00'), '1000:2000');
        let state = { sure: false, key: confirmKey(first) };
        // Ticked.
        state = { ...state, sure: true };
        // (The same warning drawn again: the tick stays.)
        expect(ConfirmDialog.getDerivedStateFromProps(first, state)).toBeNull();
        // Refused as unconfirmed: the list read again says opens were lost from earlier.
        const earlier = props(lost('Sun 6 Dec 09:00'), '500:2100');
        const next = { ...state, ...ConfirmDialog.getDerivedStateFromProps(earlier, state) };
        expect(next.sure).toBe(false);
        // (Delete is off until the box is ticked again.)
        const html = renderToStaticMarkup(React.createElement(ConfirmDialog, earlier));
        expect(html).toMatch(/<button[^>]*disabled=""[^>]*data-testid="pcu-dialog-ok"/);
        expect(html).toContain('Sun 6 Dec 09:00');
    });

    test('the same words for another list (read for another time) untick it too', () => {
        const words = lost('Mon 7 Dec 10:00');
        const state = { sure: true, key: confirmKey(props(words, '1000:2000')) };
        expect(ConfirmDialog.getDerivedStateFromProps(props(words, '1000:3000'), state)).toEqual({ sure: false, key: confirmKey(props(words, '1000:3000')) });
    });

    test('a dialog without a box has nothing to untick', () => {
        expect(confirmKey(props(undefined))).toBeNull();
        expect(ConfirmDialog.getDerivedStateFromProps(props(undefined), { sure: false, key: null })).toBeNull();
    });
});
