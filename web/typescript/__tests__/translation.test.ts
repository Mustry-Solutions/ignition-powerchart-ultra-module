import { english, translator } from '../chart/translation';

test('a translated phrase can reorder arguments without looking up or interpreting their contents', () => {
    const lookup = jest.fn(() => '{1} sur {0} ({1})');
    const t = translator(lookup);
    expect(t('{0} of {1}', 'Flow {1} $&', 0)).toBe('0 sur Flow {1} $& (0)');
    expect(lookup.mock.calls).toEqual([['{0} of {1}']]);
});

test('English fallback keeps the same placeholders and literal braces', () => {
    expect(english('Pens')).toBe('Pens');
    expect(english('{0} plots', 3)).toBe('3 plots');
    expect(english('{tag} > 0')).toBe('{tag} > 0');
});

test('a translation with missing or unknown placeholders falls back to the full English prompt', () => {
    for (const translation of ['Supprimer ?', 'Supprimer {1} ?', 'Supprimer {0} et {1} ?']) {
        const t = translator(() => translation);
        expect(t('Delete {0}?', 'Flow')).toBe('Delete Flow?');
    }
});
