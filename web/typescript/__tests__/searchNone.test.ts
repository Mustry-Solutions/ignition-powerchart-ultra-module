import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChartsNotAll } from '../component/SidePanel';
import { SearchNone } from '../component/TagTree';

const say = (query: string, complete: boolean, roots: string[] = []) =>
    renderToStaticMarkup(React.createElement(SearchNone, { query, complete, roots })).replace(/<[^>]+>/g, '').replace(/&quot;/g, '"');

describe('a search that found nothing', () => {
    test('says no tag matches when it saw every tag', () => {
        expect(say('flow', true)).toBe('No tags match "flow".');
    });

    test('says only that none matched in the part it saw when it stopped early', () => {
        const text = say('flow', false);
        expect(text).toMatch(/^No tags match "flow" in the tags searched, but the search stopped before it saw every tag\./);
        expect(text).not.toBe('No tags match "flow".');
    });

    test('a path typed outside the roots names them', () => {
        expect(say('[default]Other/Flow', true, ['[default]Plant'])).toBe(
            'No tags match "[default]Other/Flow". This chart shows tags under [default]Plant only.');
        expect(say('flow', true, ['[default]Plant'])).toBe('No tags match "flow".');
    });
});

describe('a chart list the gateway cut', () => {
    test('says not every chart is listed, that the filter looks in those only, and how to reach another', () => {
        const text = renderToStaticMarkup(React.createElement(ChartsNotAll)).replace(/<[^>]+>/g, '');
        expect(text).toBe('Not every chart is listed: there are more than the list holds. The filter looks in the charts listed only. '
            + 'Open another chart by its link, and star it to keep it under Favourites.');
    });
});
