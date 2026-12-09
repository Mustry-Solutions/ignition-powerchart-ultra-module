// Copies the documentation that lives next to the code into the site, before
// every `npm run dev` and `npm run build`, so nothing is written twice:
//
// * sections of README.md -> the pages in README_PAGES (a `##` section with
//   its `###` subsections; the headings move up one level);
// * CHANGELOG.md -> project/changelog.md;
// * the component's props schemas (common/src/main/resources/*.props.json)
//   -> a table of types and defaults under the props pages;
// * the annotations of the gateway configuration record
//   (gateway/.../config/ChartConfiguration.java) -> reference/configuration.md.
//
// A page can start with a few lines written for the site (a screenshot, say):
// src/leads/<slug>.md, put between the page's frontmatter and the copied text.
// Image paths there are written `assets/<file>`.
//
// The copies are gitignored: edit the sources, never the copies. Links to
// README sections that are pages become site links; links to other
// repository files point to GitHub.

import { mkdirSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';

import { REPO_BRANCH, REPO_URL } from '../site.config.mjs';

const SITE_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = join(SITE_DIR, '..');
const CONTENT = join(SITE_DIR, 'src', 'content', 'docs');
const LEADS = join(SITE_DIR, 'src', 'leads');

const CONFIG_RECORD =
	'gateway/src/main/java/com/mustrysolutions/powerchartultra/gateway/config/ChartConfiguration.java';
const TABLE_PREFIX =
	'gateway/src/main/java/com/mustrysolutions/powerchartultra/gateway/charts/TablePrefix.java';
const CHART_SCHEMA = 'common/src/main/resources/powerchartultra.props.json';
const TIME_RANGE_SCHEMA = 'common/src/main/resources/powerchartultra.timerange.props.json';

/** README sections (by their `##` heading) that are pages of the site. */
const README_PAGES = [
	{
		heading: 'What it does',
		slug: 'features',
		title: 'Features',
		description: 'Everything PowerChart Ultra does, in one list.',
	},
	{
		heading: 'Install',
		slug: 'admin/install',
		title: 'Install the module',
		description: 'Install PowerChart Ultra on an Ignition 8.3 gateway, create a configuration and put the chart on a view.',
	},
	{
		heading: 'Gateway configuration',
		slug: 'admin/gateway-configuration',
		title: 'Gateway configuration',
		description: 'Named configurations on the gateway: database, roles, historians, tag roots, limits, state colours, alarm journal, and the chart tables.',
	},
	{
		heading: 'Saved charts and sharing',
		slug: 'reference/saved-charts',
		title: 'Saved charts and sharing',
		description: 'Who owns a chart, who may open, change and share it, and how favourites work.',
	},
	{
		heading: 'Legend',
		slug: 'reference/legend',
		title: 'Legend',
		description: 'How the legend names, lays out and marks the pens, on a desktop, a dashboard tile and a phone.',
	},
	{
		heading: 'Editors',
		slug: 'reference/editors',
		title: 'Editors',
		description: 'Where pen settings, chart settings, calculated pens and comparisons open, and how they apply.',
	},
	{
		heading: 'Component props',
		slug: 'reference/props',
		title: 'Chart props',
		description: 'Every prop of the PowerChart Ultra component, the quick ranges and comparisons from a binding.',
		schema: CHART_SCHEMA,
	},
	{
		heading: 'Bars per period',
		slug: 'reference/bars',
		title: 'Bars per period',
		description: 'How bars per period are cut, read from each historian and drawn.',
	},
	{
		heading: 'Limits',
		slug: 'reference/limits',
		title: 'Limits',
		description: 'HiHi, Hi, Lo and LoLo per pen: from the tag, a binding or typed, how they are drawn and stored.',
	},
	{
		heading: 'Time Range component',
		slug: 'reference/time-range',
		title: 'Time Range props',
		description: 'The PowerChart Ultra Time Range component: one time picker for a whole dashboard.',
		schema: TIME_RANGE_SCHEMA,
	},
	{
		heading: 'Themes and colours',
		slug: 'integrate/themes',
		title: 'Themes and colours',
		description: 'The light and dark themes, and every colour as a CSS variable you can set from a view.',
	},
	{
		heading: 'Synchronised charts',
		slug: 'integrate/sync',
		title: 'Synchronised charts',
		description: 'Charts on one page that share their time: hover, x-traces, zoom, pan and a Time Range.',
	},
	{
		heading: 'Bound pens',
		slug: 'integrate/bound-pens',
		title: 'Bound pens',
		description: 'Trend data that is not in a historian: the exact format of a bound pen, with a script transform and a named query.',
	},
	{
		heading: 'Calculated pens and conditions',
		slug: 'reference/calculated-pens',
		title: 'Calculated pens and conditions',
		description: 'The expressions calculated pens and conditions take, conditions, Chain View and Capsule Time.',
	},
	{
		heading: 'URL state',
		slug: 'reference/url-state',
		title: 'URL state',
		description: 'How a chart is kept in the address, and several charts on one page.',
	},
	{
		heading: 'Development',
		slug: 'project/development',
		title: 'Development',
		description: 'Build the module, run the dev stack and the tests.',
	},
];

/** GitHub's anchor for a heading. */
export function anchorOf(heading) {
	return heading
		.trim()
		.toLowerCase()
		.replace(/[^\p{L}\p{N}\s_-]/gu, '')
		.replace(/\s/g, '-');
}

/** Splits README.md into its `##` sections, each with the anchors of its headings. */
function readmeSections() {
	const text = readFileSync(join(REPO_ROOT, 'README.md'), 'utf8');
	const sections = new Map();
	let current = null;
	let fence = null;
	for (const line of text.split('\n')) {
		const open = line.match(/^\s*(```+|~~~+)/);
		if (open) {
			if (fence === null) fence = open[1];
			else if (line.trim().startsWith(fence)) fence = null;
		}
		const h2 = fence === null && line.match(/^## (.+)$/);
		if (h2) {
			current = { heading: h2[1].trim(), lines: [], anchors: [anchorOf(h2[1])] };
			sections.set(current.heading, current);
			continue;
		}
		if (!current) continue;
		const sub = fence === null && line.match(/^###+ (.+)$/);
		if (sub) current.anchors.push(anchorOf(sub[1]));
		current.lines.push(line);
	}
	return sections;
}

const sections = readmeSections();

/** README anchor -> site link (root-relative, before the base path). */
const README_ANCHORS = {};
for (const page of README_PAGES) {
	const section = sections.get(page.heading);
	if (!section) throw new Error(`README.md has no section "## ${page.heading}"`);
	section.anchors.forEach((anchor, i) => {
		README_ANCHORS[anchor] = i === 0 ? `/${page.slug}/` : `/${page.slug}/#${anchor}`;
	});
}

/** Repository files that are pages of the site, by repository path. */
const PAGES = { 'CHANGELOG.md': 'project/changelog' };

/** The site link (root-relative, before the base path) for a repository path. */
function siteLink(repoPath, anchor) {
	if (repoPath === 'README.md' && anchor && README_ANCHORS[anchor]) return README_ANCHORS[anchor];
	const page = PAGES[repoPath];
	if (page) return `/${page}/${anchor ? `#${anchor}` : ''}`;
	const kind = /\.[a-z0-9]+$/i.test(repoPath) ? 'blob' : 'tree';
	return `${REPO_URL}/${kind}/${REPO_BRANCH}/${repoPath}${anchor ? `#${anchor}` : ''}`;
}

/** Rewrites the Markdown links of `text`, read from `repoPath`, outside code. */
function rewriteLinks(text, repoPath) {
	const from = posix.dirname(repoPath);
	// A README section named in italics (*Synchronised charts*) becomes a link to its page.
	const italics = (part) =>
		repoPath !== 'README.md'
			? part
			: part.replace(/(?<![*\w])\*([A-Z][^*\n]{2,60})\*(?![*\w])/g, (match, name) => {
					const link = README_ANCHORS[anchorOf(name)];
					return link ? `[*${name}*](${link})` : match;
				});
	const rewriteText = (part) =>
		italics(part).replace(/\]\(([^)\s]+)\)/g, (match, target) => {
			if (/^[a-z]+:/i.test(target) || target.startsWith('/')) return match;
			if (target.startsWith('#')) {
				const anchor = target.slice(1);
				if (repoPath === 'README.md' && README_ANCHORS[anchor]) return `](${README_ANCHORS[anchor]})`;
				return match;
			}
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

/** Moves every heading up one level (`### Tables` becomes `## Tables`), outside code. */
function raiseHeadings(text) {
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
			return fence === null ? line.replace(/^#(#{2,}) /, '$1 ') : line;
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
	let out = '\n\n## Types and defaults\n\n';
	out += 'As the Designer gets them from the component\'s props schema.\n\n';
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

// README sections.
for (const page of README_PAGES) {
	const section = sections.get(page.heading);
	const body = rewriteLinks(raiseHeadings(section.lines.join('\n').trim()), 'README.md');
	write(
		page.slug,
		frontmatter({ title: page.title, description: page.description, editUrl: `${REPO_URL}/edit/${REPO_BRANCH}/README.md` }) +
			lead(page.slug) +
			body.trimEnd() +
			(page.schema ? schemaTable(page.schema) : '') +
			sourceNote(
				page.schema ? `README.md` : 'README.md',
				`Copied from the section "${page.heading}" of the README when the site is built${page.schema ? `; the types and defaults from \`${page.schema}\`` : ''}.`,
			),
	);
}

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

console.log(`sync-docs: ${README_PAGES.length} README sections, the changelog and the configuration settings`);
