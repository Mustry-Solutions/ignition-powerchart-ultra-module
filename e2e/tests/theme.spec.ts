import { Page } from '@playwright/test';
import { expect, openChart, test } from './helpers';

// Themes: the light colours unless the theme prop says dark, the canvas drawn in the same
// `--pcu-*` colours as the rest, and a colour set in the component's style winning over either
// theme's (/dark: theme bound to the session's, which the page switches to dark; /themed: a dark
// chart with its grid and accent set in its style).

/** The chart's canvas pixels near a colour (within a small distance). */
function pixelsNear(page: Page, hex: string, within = 6): Promise<number> {
    return page.evaluate(([h, near]) => {
        const want = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
        let n = 0;
        document.querySelectorAll<HTMLCanvasElement>('[data-testid=pcu-root] canvas').forEach((c) => {
            const ctx = c.getContext('2d');
            if (!ctx || !c.width) return;
            const d = ctx.getImageData(0, 0, c.width, c.height).data;
            for (let i = 0; i < d.length; i += 4) {
                if (d[i + 3] > 200 && Math.abs(d[i] - want[0]) + Math.abs(d[i + 1] - want[1]) + Math.abs(d[i + 2] - want[2]) < near) n++;
            }
        });
        return n;
    }, [hex, within] as const);
}

/** A computed style of the first element matching the selector. */
function styleOf(page: Page, selector: string, property: string): Promise<string> {
    return page.evaluate(([s, p]) => getComputedStyle(document.querySelector(s)!).getPropertyValue(p).trim(), [selector, property]);
}

test('light unless asked: the light surface, and the grid in the light grid colour', async ({ page }) => {
    const root = await openChart(page, '/trends');
    await expect(root).not.toHaveClass(/pcu--dark/);
    expect(await styleOf(page, '[data-testid=pcu-root]', 'background-color')).toBe('rgb(252, 252, 251)');
    await expect.poll(() => pixelsNear(page, '#e6e5e0')).toBeGreaterThan(200);
});

test('theme dark: the dark surface and panels, and the canvas in the dark grid colour, none of the light one', async ({ page }) => {
    const root = await openChart(page, '/dark');
    await expect(root).toHaveClass(/pcu--dark/);
    expect(await styleOf(page, '[data-testid=pcu-root]', 'background-color')).toBe('rgb(26, 26, 25)');
    expect(await styleOf(page, '.pcu-panel', 'background-color')).toBe('rgb(35, 35, 34)');
    await expect.poll(() => pixelsNear(page, '#2e2e2b')).toBeGreaterThan(200);
    // (A grid line is thousands of pixels; a few may match where text and lines blend. The dark
    // theme's own text, #ececea, smoothed over its ground comes within 5 of it: hence closer.)
    expect(await pixelsNear(page, '#e6e5e0', 4)).toBeLessThan(20);
    // (A menu over it is dark too.)
    await page.getByRole('button', { name: /^View/ }).first().click();
    expect(await styleOf(page, '.pcu-menu__list', 'background-color')).toBe('rgb(35, 35, 34)');
    await page.keyboard.press('Escape');
    // (The time picker's panel, drawn on the page outside the component, too.)
    await page.getByTestId('pcu-range').first().click();
    expect(await styleOf(page, '[data-testid=pcu-tp-panel]', 'background-color')).toBe('rgb(35, 35, 34)');
    await page.keyboard.press('Escape');
    // A stylesheet that arrives later as a link, as a Perspective theme or the project's stylesheet
    // does, wins as well, the canvas too, once it has loaded.
    const sheets: Record<string, string> = {
        '/pcu-e2e/one.css': '.pcu--dark { --pcu-grid: #00ffff; --pcu-surface: #101418; }',
        // (A colour the browser gives back as color(srgb ...), not rgb(): read through a pixel.)
        '/pcu-e2e/two.css': '.pcu--dark { --pcu-grid: color-mix(in srgb, #00ff00 100%, #000000); }'
    };
    await page.route('**/pcu-e2e/*.css', async (route) => {
        await new Promise((r) => setTimeout(r, 600));
        await route.fulfill({ contentType: 'text/css', body: sheets[new URL(route.request().url()).pathname] });
    });
    await page.evaluate(() => {
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.id = 'pcu-e2e-sheet';
        link.href = '/pcu-e2e/one.css';
        document.head.appendChild(link);
    });
    await expect.poll(() => pixelsNear(page, '#00ffff')).toBeGreaterThan(200);
    expect(await styleOf(page, '[data-testid=pcu-root]', 'background-color')).toBe('rgb(16, 20, 24)');
    // (Another sheet in the same link, as when the session's theme changes.)
    await page.evaluate(() => { (document.getElementById('pcu-e2e-sheet') as HTMLLinkElement).href = '/pcu-e2e/two.css'; });
    await expect.poll(() => pixelsNear(page, '#00ff00')).toBeGreaterThan(200);
    expect(await pixelsNear(page, '#00ffff')).toBeLessThan(20);
    expect(await styleOf(page, '[data-testid=pcu-root]', 'background-color')).toBe('rgb(26, 26, 25)');
});

test('a colour set in the component\'s style wins over the theme\'s, on the canvas too', async ({ page }) => {
    const root = await openChart(page, '/themed');
    await expect(root).toHaveClass(/pcu--dark/);
    // The view's style sets --pcu-grid and --pcu-accent on the dark chart.
    await expect.poll(() => pixelsNear(page, '#ff00ff')).toBeGreaterThan(200);
    expect(await pixelsNear(page, '#2e2e2b')).toBeLessThan(20);
    expect(await styleOf(page, '.pcu-tab--on', 'border-bottom-color')).toBe('rgb(0, 160, 80)');
    // (The accent's shades are mixed from the accent set there.)
    expect(await styleOf(page, '[data-testid=pcu-root]', '--pcu-accent-soft')).toMatch(/^color-mix\(in srgb,\s*#00a050 25%,/);
    // The rest of the dark theme stays.
    expect(await styleOf(page, '[data-testid=pcu-root]', 'background-color')).toBe('rgb(26, 26, 25)');
    // The Time Range component takes the theme prop as well.
    await expect(page.getByTestId('pcu-timerange')).toHaveClass(/pcu--dark/);
    expect(await styleOf(page, '[data-testid=pcu-timerange] [data-testid=pcu-range]', 'background-color')).toBe('rgb(35, 35, 34)');
    // Its panel, and the chart's, take the colours of their component, the style's too.
    await page.getByTestId('pcu-timerange').getByTestId('pcu-range').click();
    expect(await styleOf(page, '[data-testid=pcu-tp-panel]', 'background-color')).toBe('rgb(35, 35, 34)');
    await page.keyboard.press('Escape');
    await page.getByTestId('pcu-root').getByTestId('pcu-range').click();
    expect(await styleOf(page, '[data-testid=pcu-tp-panel]', '--pcu-accent')).toBe('#00a050');
    expect(await styleOf(page, '[data-testid=pcu-tp-panel]', '--pcu-accent-hover')).toMatch(/#00a050 89%/);
    expect(await styleOf(page, '[data-testid=pcu-tp-panel]', 'background-color')).toBe('rgb(35, 35, 34)');
});
