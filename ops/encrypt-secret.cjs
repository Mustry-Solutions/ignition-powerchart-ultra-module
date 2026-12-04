// Encrypts a value with a running dev gateway's own key (POST /data/api/v1/encryption/encrypt, signed
// in to the gateway web UI as the dev admin) and prints the result: the "data" of an embedded secret.
// For gateways without the file secret provider (8.3.0 to 8.3.4 at least), whose dev config cannot read the
// database password from a file (ops/lib.sh seed_config_resources).
//
// Usage: NODE_PATH=e2e/node_modules node ops/encrypt-secret.cjs <gateway URL> <file holding the value>
const fs = require('fs');
const { chromium } = require('@playwright/test');

(async () => {
    const [base, file] = process.argv.slice(2);
    const value = fs.readFileSync(file, 'utf8');
    const browser = await chromium.launch();
    try {
        const page = await browser.newPage({ baseURL: base });
        // (Straight to the login: a fresh gateway opens its Quick Start dialog over /app/home.)
        await page.goto('/data/app/login');
        await page.waitForURL(/\/idp\//);
        await page.locator('input').first().fill('admin');
        await page.getByText(/^continue$/i).first().click();
        await page.locator('input[name="password"]').fill('password');
        await page.getByText(/^(continue|log in|sign in)$/i).last().click();
        await page.waitForURL(/\/app\//);
        const encrypted = await page.evaluate(async (plaintext) => {
            const session = await fetch('/data/app/session').then((r) => r.json());
            const r = await fetch('/data/api/v1/encryption/encrypt', {
                method: 'POST',
                headers: { 'Content-Type': 'text/plain', 'X-CSRF-Token': session.csrfToken },
                body: plaintext
            });
            if (r.status !== 200) throw new Error(`encrypt answered ${r.status}: ${await r.text()}`);
            return r.json();
        }, value);
        process.stdout.write(JSON.stringify(encrypted));
    } finally {
        await browser.close();
    }
})().catch((e) => {
    console.error(e.message || e);
    process.exit(1);
});
