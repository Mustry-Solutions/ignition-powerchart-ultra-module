import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { BoundedRows, ChartsNotAll, cleanUpSection, DeletedTags, focusNewRow, type RowList } from '../component/SidePanel';
import { GROUP_ROWS, GROUP_STEP } from '../chart/chartList';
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

describe('the clean-up list', () => {
    const chart = (i: number) => ({ id: `c${i}`, title: `Chart ${i}`, mine: false, owner: 'bob', visibility: 'everyone' }) as never;

    test('draws its first rows in the gateway\'s order and the rest only on asking', () => {
        const charts = Array.from({ length: 5000 }, (_, i) => chart(i));
        const draw = (rows: Record<string, number>) => renderToStaticMarkup(React.createElement(BoundedRows, {
            section: cleanUpSection(charts), rows,
            item: (c: { id: string }) => React.createElement('li', { key: c.id }, c.id), onMore: () => undefined }));
        const first = draw({});
        const rows = first.match(/<li>c\d+<\/li>/g)!;
        expect(rows).toHaveLength(GROUP_ROWS);
        // (In the order the gateway gave: least recently opened first, never sorted here.)
        expect(rows.map((r) => r.replace(/<\/?li>/g, ''))).toEqual(charts.slice(0, GROUP_ROWS).map((c: { id: string }) => c.id));
        expect(first.replace(/<[^>]+>/g, '')).toContain('Show 200 more of 4,980');
        expect(draw({ unused: GROUP_ROWS + GROUP_STEP }).match(/<li>/g)).toHaveLength(GROUP_ROWS + GROUP_STEP);
        expect(draw({ unused: 5000 }).match(/<li>/g)).toHaveLength(5000);
        expect(draw({ unused: 5000 })).not.toContain('pcu-group-more');
    });
});

describe('Show more', () => {
    const chart = (i: number) => ({ id: `c${i}`, title: `Chart ${i}`, mine: false, owner: 'bob', visibility: 'everyone' }) as never;
    const list = (key: string, rows: number) => {
        const buttons = Array.from({ length: rows }, () => ({ focus: jest.fn() }));
        const asked: string[] = [];
        const el: RowList = { dataset: { key }, querySelectorAll: (sel: string) => { asked.push(sel); return buttons; } };
        return { el, buttons, asked };
    };

    test('says how many rows it drew before, so the first new one takes the focus, also on its last click', () => {
        const charts = Array.from({ length: 230 }, (_, i) => chart(i));
        const onMore = jest.fn();
        const draw = (rows: Record<string, number>) => BoundedRows({ section: cleanUpSection(charts), rows,
            item: (c: { id: string }) => React.createElement('li', { key: c.id }, c.id), onMore }) as React.ReactElement;
        const button = (tree: React.ReactElement) => (React.Children.toArray((tree.props as { children: React.ReactNode }).children)
            .find((x) => React.isValidElement(x) && (x.props as Record<string, unknown>)['data-testid'] === 'pcu-group-more')) as React.ReactElement | undefined;
        (button(draw({}))!.props as { onClick(): void }).onClick();
        expect(onMore).toHaveBeenLastCalledWith(GROUP_ROWS);
        (button(draw({ unused: GROUP_ROWS + GROUP_STEP }))!.props as { onClick(): void }).onClick();
        expect(onMore).toHaveBeenLastCalledWith(GROUP_ROWS + GROUP_STEP);
        // (All drawn: the button is gone, the focus already on the first row its last click drew.)
        expect(button(draw({ unused: GROUP_ROWS + 2 * GROUP_STEP }))).toBeUndefined();
    });

    test('focuses the first row a group drew, in that group only', () => {
        const a = list('tag:a', 220);
        const b = list('tag:b', 220);
        expect(focusNewRow([a.el, b.el], 'tag:b', GROUP_ROWS)).toBe(true);
        expect(b.buttons[GROUP_ROWS].focus).toHaveBeenCalled();
        expect(b.buttons.filter((x) => x.focus.mock.calls.length > 0)).toHaveLength(1);
        expect(a.buttons.some((x) => x.focus.mock.calls.length > 0)).toBe(false);
        // (Its own rows' chart buttons only, never a nested group's or a row's other buttons.)
        expect(b.asked).toEqual([':scope > li > [data-testid="pcu-chart-item"]']);
        // (The list changed meanwhile: no such row, no focus moved.)
        expect(focusNewRow([a.el], 'tag:a', 500)).toBe(false);
        expect(focusNewRow([a.el], 'tag:c', 0)).toBe(false);
    });
});

describe('a recently deleted row', () => {
    test('shows the chart\'s tags as chips, so two of one title are told apart', () => {
        const html = renderToStaticMarkup(React.createElement(DeletedTags, { tags: ['Line 1', 'Daily'] }));
        expect(html.match(/data-testid="pcu-deleted-tag"/g)).toHaveLength(2);
        expect(html.replace(/<[^>]+>/g, '|').split('|').filter(Boolean)).toEqual(['Line 1', 'Daily']);
        expect(html).not.toContain('<button');
        // (Announced as a list of tags.)
        expect(html).toContain('role="list" aria-label="Tags"');
        expect(html.match(/role="listitem"/g)).toHaveLength(2);
    });

    test('shows nothing for a chart without tags', () => {
        expect(renderToStaticMarkup(React.createElement(DeletedTags, { tags: [] }))).toBe('');
    });
});
