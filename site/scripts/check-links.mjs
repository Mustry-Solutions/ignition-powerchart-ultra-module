// Checks the built site (dist/): every internal link, image and anchor of every
// page resolves to a file of the build. External links are listed, not fetched.
//
//   npm run build && npm run check-links

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { BASE } from '../site.config.mjs';

const DIST = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist');

function htmlFiles(dir) {
	return readdirSync(dir).flatMap((name) => {
		const path = join(dir, name);
		if (statSync(path).isDirectory()) return htmlFiles(path);
		return name.endsWith('.html') ? [path] : [];
	});
}

/** The file of the build a root-relative URL path is served from, or null. */
function fileOf(pathname) {
	if (!pathname.startsWith(BASE)) return null;
	const rel = decodeURIComponent(pathname.slice(BASE.length));
	const path = join(DIST, rel);
	if (existsSync(path) && statSync(path).isFile()) return path;
	if (existsSync(join(path, 'index.html'))) return join(path, 'index.html');
	return null;
}

const ids = new Map();
function idsOf(file) {
	if (!ids.has(file)) {
		const html = readFileSync(file, 'utf8');
		ids.set(file, new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1])));
	}
	return ids.get(file);
}

const pages = htmlFiles(DIST);
const problems = [];
const external = new Set();
let checked = 0;
for (const page of pages) {
	const html = readFileSync(page, 'utf8');
	const pageUrl = new URL(`https://site.invalid${BASE}${page.slice(DIST.length + 1).replace(/index\.html$/, '')}`);
	for (const [, attr, raw] of html.matchAll(/\s(href|src)="([^"]*)"/g)) {
		const value = raw.replace(/&amp;/g, '&');
		if (!value || value.startsWith('data:') || value.startsWith('mailto:') || value.startsWith('javascript:')) continue;
		const url = new URL(value, pageUrl);
		if (url.host !== 'site.invalid') {
			external.add(url.href);
			continue;
		}
		checked++;
		const file = url.pathname === pageUrl.pathname ? page : fileOf(url.pathname);
		const where = `${page.slice(DIST.length + 1)}: ${attr}="${raw}"`;
		if (!file) {
			problems.push(`${where} (not found)`);
			continue;
		}
		if (url.hash && file.endsWith('.html') && !idsOf(file).has(decodeURIComponent(url.hash.slice(1)))) {
			problems.push(`${where} (no anchor ${url.hash})`);
		}
	}
}

console.log(`check-links: ${pages.length} pages, ${checked} internal links and images, ${external.size} external links (not fetched)`);
if (process.argv.includes('--external')) for (const href of [...external].sort()) console.log(`  ${href}`);
if (problems.length) {
	for (const p of problems) console.error(`  ${p}`);
	console.error(`check-links: ${problems.length} broken`);
	process.exit(1);
}
