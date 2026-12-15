// Copies the documentation that lives next to the code into the site, before
// every `npm run dev` and `npm run build`, so nothing is written twice:
//
// * CHANGELOG.md -> project/changelog.md;
// * the component's props schemas (common/src/main/resources/*.props.json)
//   -> a table of types and defaults (src/generated/<name>-types.md) that the
//   props pages import;
// * the annotations of the gateway configuration record
//   (gateway/.../config/ChartConfiguration.java) -> reference/configuration.md.
//
// A generated page can start with a few lines written for the site (a
// screenshot, say): src/leads/<slug>.md, put between the page's frontmatter
// and the generated text. Image paths there are written `assets/<file>`.
//
// The copies are gitignored: edit the sources, never the copies. Links to
// repository files point to GitHub.

import { mkdirSync, readFileSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';

import { REPO_BRANCH, REPO_URL } from '../site.config.mjs';

const SITE_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = join(SITE_DIR, '..');
const CONTENT = join(SITE_DIR, 'src', 'content', 'docs');
const LEADS = join(SITE_DIR, 'src', 'leads');
const GENERATED = join(SITE_DIR, 'src', 'generated');

const CONFIG_RECORD =
	'gateway/src/main/java/com/mustrysolutions/powerchartultra/gateway/config/ChartConfiguration.java';
const TABLE_PREFIX =
	'gateway/src/main/java/com/mustrysolutions/powerchartultra/gateway/charts/TablePrefix.java';
const CHART_SCHEMA = 'common/src/main/resources/powerchartultra.props.json';
const TIME_RANGE_SCHEMA = 'common/src/main/resources/powerchartultra.timerange.props.json';

/** Props schemas whose types and defaults the props pages import. */
const SCHEMA_TABLES = [
	{ schema: CHART_SCHEMA, name: 'props-types' },
	{ schema: TIME_RANGE_SCHEMA, name: 'time-range-types' },
];

/** Repository files that are pages of the site, by repository path. */
const PAGES = { 'CHANGELOG.md': 'project/changelog' };

/** The site link (root-relative, before the base path) for a repository path. */
function siteLink(repoPath, anchor) {
	const page = PAGES[repoPath];
	if (page) return `/${page}/${anchor ? `#${anchor}` : ''}`;
	const kind = /\.[a-z0-9]+$/i.test(repoPath) ? 'blob' : 'tree';
	return `${REPO_URL}/${kind}/${REPO_BRANCH}/${repoPath}${anchor ? `#${anchor}` : ''}`;
}

/** Rewrites the Markdown links of `text`, read from `repoPath`, outside code. */
function rewriteLinks(text, repoPath) {
	const from = posix.dirname(repoPath);
	const rewriteText = (part) =>
		part.replace(/\]\(([^)\s]+)\)/g, (match, target) => {
			if (/^[a-z]+:/i.test(target) || target.startsWith('/') || target.startsWith('#')) return match;
			const [path, anchor] = target.split('#');
			const resolved = posix.normalize(posix.join(from, path));
			return `](${siteLink(resolved, anchor)})`;
		});
	// Inline code spans are left as they are.
	const rewrite = (line) =>
		line
			.split(/(`+[^`]*`+)/)
			.map((part, i) => (i % 2 === 1 ? part : rewriteText(part)))
			.join('');
	let fence = null;
	return text
		.split('\n')
		.map((line) => {
			const open = line.match(/^\s*(```+|~~~+)/);
			if (open) {
				if (fence === null) fence = open[1];
				else if (line.trim().startsWith(fence)) fence = null;
				return line;
			}
			return fence === null ? rewrite(line) : line;
		})
		.join('\n');
}

const yaml = (value) => JSON.stringify(value);

function frontmatter(fields) {
	const lines = Object.entries(fields).map(([key, value]) => `${key}: ${yaml(value)}`);
	return `---\n${lines.join('\n')}\n---\n\n`;
}

function write(slug, content) {
	const file = join(CONTENT, `${slug}.md`);
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, content);
}

/** The page's lead (src/leads/<slug>.md), with `assets/` image paths made relative to the page. */
function lead(slug) {
	const file = join(LEADS, `${slug}.md`);
	if (!existsSync(file)) return '';
	const up = '../'.repeat(slug.split('/').length);
	return `${readFileSync(file, 'utf8').trim().replace(/\]\(assets\//g, `](${up}../assets/`)}\n\n`;
}

const sourceNote = (repoPath, how) =>
	`\n\n---\n\n*${how} Source: [\`${repoPath}\`](${REPO_URL}/blob/${REPO_BRANCH}/${repoPath}).*\n`;

const cell = (text) => String(text).replace(/\|/g, '\\|').replace(/\n/g, ' ');

/** A table of the props in a component's schema: type and default. */
function schemaTable(repoPath) {
	const schema = JSON.parse(readFileSync(join(REPO_ROOT, repoPath), 'utf8'));
	let out = `As the Designer gets them from the component's props schema ([\`${repoPath}\`](${REPO_URL}/blob/${REPO_BRANCH}/${repoPath}), read when the site is built).\n\n`;
	out += '| Prop | Type | Default |\n|---|---|---|\n';
	for (const [name, prop] of Object.entries(schema.properties ?? {})) {
		if (name === 'style') continue;
		const type = Array.isArray(prop.type) ? prop.type.join(' or ') : (prop.type ?? '');
		let fallback = prop.default === undefined || prop.default === null ? '' : JSON.stringify(prop.default);
		if (name === 'quickRanges' && fallback === '') fallback = 'the 12 built-in quick ranges';
		if (fallback.length > 90) fallback = `${fallback.slice(0, 87)}...`;
		out += `| \`${name}\` | ${type} | ${fallback ? (fallback.startsWith('the ') ? fallback : `\`${cell(fallback)}\``) : ''} |\n`;
	}
	return out;
}

// The props schemas' tables.
mkdirSync(GENERATED, { recursive: true });
for (const { schema, name } of SCHEMA_TABLES) writeFileSync(join(GENERATED, `${name}.md`), schemaTable(schema));

// These pages were generated (and gitignored) before they became MDX files.
// A checkout that built the old way still has the copies, and Astro would
// serve them in place of the MDX pages: remove them.
for (const old of ['reference/props.md', 'reference/time-range.md']) rmSync(join(CONTENT, old), { force: true });

// CHANGELOG.md.
{
	const repoPath = 'CHANGELOG.md';
	const body = readFileSync(join(REPO_ROOT, repoPath), 'utf8').replace(/^# .*\n+/, '');
	write(
		PAGES[repoPath],
		frontmatter({ title: 'Changelog', description: 'Notable changes to PowerChart Ultra.', editUrl: `${REPO_URL}/edit/${REPO_BRANCH}/${repoPath}` }) +
			rewriteLinks(body, repoPath).trimEnd() +
			sourceNote(repoPath, 'Copied from the repository when the site is built.'),
	);
}

// The configuration settings, from the annotations on ChartConfiguration.
{
	const source = readFileSync(join(REPO_ROOT, CONFIG_RECORD), 'utf8');
	const prefixSource = readFileSync(join(REPO_ROOT, TABLE_PREFIX), 'utf8');
	const constants = {};
	for (const [, name, value] of source.matchAll(/static final String (\w+) = "([^"]*)";/g)) constants[name] = value;
	const prefixDefault = prefixSource.match(/DEFAULT = "([^"]*)"/)?.[1];
	const constant = (expr) => {
		if (expr.startsWith('"')) return expr.slice(1, -1);
		if (expr === 'TablePrefix.DEFAULT') return prefixDefault;
		if (expr === 'TablePrefix.PATTERN') return 'a letter, then letters, digits and underscores, at most 20';
		return constants[expr] ?? expr;
	};
	const header = source.indexOf('public record ChartConfiguration(');
	const end = source.indexOf(') {', header);
	if (header < 0 || end < 0) throw new Error(`${CONFIG_RECORD}: the record's components were not found`);
	const components = source.slice(header, end);
	const fields = [];
	const re = /((?:\s*@\w+(?:\((?:[^()"]|"[^"]*")*\))?)+)\s*([\w<>]+)\s+(\w+)\s*(?:,|$)/g;
	for (const [, annotations, type, name] of components.matchAll(re)) {
		const ann = {};
		for (const [, key, arg] of annotations.matchAll(/@(\w+)(?:\(((?:[^()"]|"[^"]*")*)\))?/g)) {
			ann[key] = arg === undefined ? '' : arg;
		}
		const text = (arg) =>
			arg === undefined
				? ''
				: [...arg.matchAll(/"((?:[^"\\]|\\.)*)"|([A-Za-z_][\w.]*)/g)]
						.map(([, literal, ref]) => (literal !== undefined ? literal : constant(ref)))
						.join('');
		fields.push({
			name,
			type,
			category: ann.FormCategory ? constant(ann.FormCategory.trim()) : '',
			label: text(ann.Label),
			field: (ann.FormField ?? '').replace('FormFieldType.', '').toLowerCase(),
			description: text(ann.Description),
			fallback: ann.DefaultValue !== undefined ? text(ann.DefaultValue) : '',
			min: ann.Minimum !== undefined ? text(ann.Minimum) : '',
			max: ann.Maximum !== undefined ? text(ann.Maximum) : '',
		});
	}
	if (fields.length < 10) throw new Error(`${CONFIG_RECORD}: only ${fields.length} settings read`);
	const kind = (f) =>
		f.type.startsWith('List<')
			? 'list of text'
			: f.type === 'boolean'
				? 'true or false'
				: f.type === 'Integer'
					? `whole number${f.min ? `, ${Number(f.min).toLocaleString('en-US')} to ${Number(f.max).toLocaleString('en-US')}` : ''}`
					: 'text';
	let body = frontmatter({
		title: 'Configuration settings',
		description: 'Every setting of a PowerChart Ultra gateway configuration, with its key in config.json.',
		editUrl: false,
	});
	body += lead('reference/configuration');
	body += 'Every setting of a configuration, in the sections of the edit drawer on the gateway page (**Services > PowerChart Ultra**). ';
	body += 'The key is the field\'s name in the resource\'s `config.json` and in the platform\'s REST API ';
	body += '(`/data/api/v1/resources/com.mustrysolutions.powerchartultra/configuration`). ';
	body += 'A list is typed one entry per line on the page; in `config.json` it is a JSON array (text with one entry per line is read too). What each setting does in practice is explained in [Gateway configuration](/admin/gateway-configuration/).\n\n';
	const order = [];
	for (const f of fields) if (!order.includes(f.category)) order.push(f.category);
	for (const category of order) {
		body += `## ${category}\n\n| Setting | Key | Type | Default | Meaning |\n|---|---|---|---|---|\n`;
		for (const f of fields.filter((x) => x.category === category)) {
			body += `| ${cell(f.label)} | \`${f.name}\` | ${cell(kind(f))} | ${f.fallback ? `\`${cell(f.fallback)}\`` : f.type === 'boolean' ? 'off' : 'empty'} | ${cell(f.description)} |\n`;
		}
		body += '\n';
	}
	body += '## Example\n\nA `config.json` as the gateway stores it, at `data/config/resources/core/com.mustrysolutions.powerchartultra/configuration/<name>/config.json`:\n\n';
	body += '```json\n' + JSON.stringify(
		{
			databaseConnection: 'powerchart',
			tablePrefix: prefixDefault,
			adminRole: 'Administrator',
			saveRoles: [],
			shareRoles: ['Engineer'],
			historianProviders: [],
			browseRoots: ['[default]Plant'],
			maxPens: 20,
			maxRangeDays: 366,
			alarmJournal: 'Journal',
			noteRoles: [],
			stateColors: ['Cleaning = #2f6fb0'],
		},
		null,
		2,
	) + '\n```\n';
	body += sourceNote(CONFIG_RECORD, 'Generated from the annotations of the configuration record (the same ones the gateway page\'s form is built from) when the site is built.');
	write('reference/configuration', body);
}

console.log('sync-docs: the changelog, the props tables and the configuration settings');
