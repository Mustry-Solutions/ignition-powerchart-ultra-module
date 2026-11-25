import { defineConfig } from '@playwright/test';

// Where the dev gateway is published (GATEWAY_HTTP_PORT in ../.env; ops/e2e.sh exports it).
const baseURL = process.env.E2E_BASE_URL ?? 'http://localhost:9188';

export default defineConfig({
    testDir: './tests',
    // Perspective sessions are heavy on a trial gateway: a small worker pool.
    workers: 2,
    retries: process.env.CI ? 1 : 0,
    timeout: 120_000,
    expect: { timeout: 20_000 },
    reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : [['list']],
    use: {
        baseURL,
        viewport: { width: 1400, height: 900 },
        trace: 'retain-on-failure',
        screenshot: 'only-on-failure',
        acceptDownloads: true
    }
});
