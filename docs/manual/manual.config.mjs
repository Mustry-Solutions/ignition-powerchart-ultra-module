// The PowerChart Ultra manual: the pages in this folder, built into
// https://powerchart-ultra.mustrysolutions.com/ and the PDF attached to each
// release by mustry-docs-kit (`npm run dev` here to work on it). The Docs
// workflow publishes the site from the newest release tag.
const SITE_URL = 'https://powerchart-ultra.mustrysolutions.com/';

export default {
	site: SITE_URL,
	title: 'PowerChart Ultra',
	description:
		'A free, open source trend component for Ignition 8.3 Perspective: raw historian data, one time model, saved charts you can share.',
	repo: 'https://github.com/Mustry-Solutions/ignition-powerchart-ultra-module',
	editBranch: 'main',
	// Writes the changelog, the props tables and the configuration settings from the code.
	generate: './generate.mjs',
	customCss: ['./styles.css'],
	// The link preview card, the same as the repository's (docs/assets/social-preview.png).
	head: [
		{ tag: 'meta', attrs: { property: 'og:image', content: new URL('social-preview.png', SITE_URL).href } },
		{ tag: 'meta', attrs: { property: 'og:image:width', content: '1280' } },
		{ tag: 'meta', attrs: { property: 'og:image:height', content: '640' } },
		{ tag: 'meta', attrs: { name: 'twitter:image', content: new URL('social-preview.png', SITE_URL).href } },
	],
	pdf: { eyebrow: 'Ignition 8.3+ Perspective component' },
	sidebar: [
		{
			label: 'Start here',
			items: [
				{ label: 'Introduction', slug: 'introduction' },
				{ label: 'A first chart', slug: 'first-chart' },
				{ label: 'Features', slug: 'features' },
			],
		},
		{
			label: 'Using the chart',
			items: [
				{ label: 'The chart at a glance', slug: 'guide/chart' },
				{ label: 'Time range and live', slug: 'guide/time' },
				{ label: 'Adding pens', slug: 'guide/pens' },
				{ label: 'Pen settings', slug: 'guide/pen-settings' },
				{ label: 'Plots and axes', slug: 'guide/plots-and-axes' },
				{ label: 'Zoom and pan', slug: 'guide/zoom-and-pan' },
				{ label: 'X-trace and readings', slug: 'guide/x-trace' },
				{ label: 'Range brush', slug: 'guide/range-brush' },
				{ label: 'Bars per period', slug: 'guide/bars' },
				{ label: 'Limits', slug: 'guide/limits' },
				{ label: 'Comparing periods', slug: 'guide/comparisons' },
				{ label: 'Calculated pens', slug: 'guide/calculated-pens' },
				{ label: 'Conditions, Chain View and Capsule Time', slug: 'guide/conditions' },
				{ label: 'Notes and alarms', slug: 'guide/notes-and-alarms' },
				{ label: 'Saved charts and favourites', slug: 'guide/saved-charts' },
				{ label: 'Sharing and links', slug: 'guide/sharing' },
				{ label: 'Export', slug: 'guide/export' },
				{ label: 'Phone and tablet', slug: 'guide/mobile' },
			],
		},
		{
			label: 'Integrating and administering',
			items: [
				{ label: 'Install the module', slug: 'admin/install' },
				{ label: 'The sample project', slug: 'admin/sample-project' },
				{ label: 'Gateway configuration', slug: 'admin/gateway-configuration' },
				{ label: 'Views and pages', slug: 'integrate/views-and-pages' },
				{ label: 'Bound pens', slug: 'integrate/bound-pens' },
				{ label: 'Dashboards', slug: 'integrate/dashboards' },
				{ label: 'Themes and colours', slug: 'integrate/themes' },
				{ label: 'Synchronised charts', slug: 'integrate/sync' },
				{ label: 'Several charts on a page', slug: 'integrate/several-charts' },
				{ label: 'Historians, gaps and quality', slug: 'admin/historians' },
				{ label: 'Security and permissions', slug: 'admin/security' },
				{ label: 'Limits and performance', slug: 'admin/performance' },
				{ label: 'Upgrading', slug: 'admin/upgrade' },
				{ label: 'Troubleshooting', slug: 'admin/troubleshooting' },
			],
		},
		{
			label: 'Reference',
			items: [
				{ label: 'Chart props', slug: 'reference/props' },
				{ label: 'Time Range props', slug: 'reference/time-range' },
				{ label: 'Configuration settings', slug: 'reference/configuration' },
				{ label: 'Legend', slug: 'reference/legend' },
				{ label: 'Editors', slug: 'reference/editors' },
				{ label: 'Saved charts and sharing', slug: 'reference/saved-charts' },
				{ label: 'Bars per period', slug: 'reference/bars' },
				{ label: 'Limits', slug: 'reference/limits' },
				{ label: 'Calculated pens and conditions', slug: 'reference/calculated-pens' },
				{ label: 'URL state', slug: 'reference/url-state' },
				{ label: 'Changelog', slug: 'project/changelog' },
			],
		},
		{
			label: 'Project',
			items: [
				{ label: 'FAQ', slug: 'project/faq' },
				{ label: 'Development', slug: 'project/development' },
				{ label: 'License', slug: 'project/license' },
			],
		},
	],
};
