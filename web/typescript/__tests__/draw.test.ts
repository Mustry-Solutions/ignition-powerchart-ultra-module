import { alpha, BLUR, EMPHASIS, group } from '../chart/draw';
import { LIGHT_INK } from '../chart/ink';

describe('what every series is drawn with', () => {
    test('a #rrggbb colour with opacity; any other colour as it is', () => {
        expect(alpha('#ff8000', 0.5)).toBe('rgba(255,128,0,0.5)');
        expect(alpha('#0B0B0B', 1)).toBe('rgba(11,11,11,1)');
        expect(alpha(LIGHT_INK.grid, 0)).toBe('rgba(230,229,224,0)');
        // (Not six hex digits: left alone, as ECharts reads it.)
        expect(alpha('#fff', 0.5)).toBe('#fff');
        expect(alpha('red', 0.5)).toBe('red');
        expect(alpha('rgba(1,2,3,0.4)', 0.5)).toBe('rgba(1,2,3,0.4)');
    });

    test('a custom item draws exactly its children, also none, so shapes changed since never stay', () => {
        const rect = { type: 'rect' };
        expect(group([rect])).toEqual({ type: 'group', $mergeChildren: false, children: [rect] });
        expect(group([])).toEqual({ type: 'group', $mergeChildren: false, children: [] });
    });

    test('a pen pointed at stands out over every plot; the others fade to 18%', () => {
        expect(EMPHASIS).toEqual({ focus: 'series', blurScope: 'global' });
        expect(BLUR.lineStyle.opacity).toBe(0.18);
        expect(BLUR.itemStyle.opacity).toBe(0.18);
        expect(BLUR.areaStyle.opacity).toBeLessThan(BLUR.lineStyle.opacity);
    });
});
