// Settings shared by astro.config.mjs and the scripts.

// Public address of the site (GitHub Pages with a custom domain). Set
// PCU_DOCS_URL to build for another address; a URL with a path (for example
// https://mustry-solutions.github.io/ignition-powerchart-ultra-module/) also
// sets the base path that every page and link is served under.
export const SITE_URL = process.env.PCU_DOCS_URL ?? 'https://powerchart-ultra.mustrysolutions.com/';

/** Base path derived from SITE_URL: `/` or `/ignition-powerchart-ultra-module/`. */
export const BASE = new URL(SITE_URL).pathname.replace(/\/?$/, '/');

export const REPO_URL = 'https://github.com/Mustry-Solutions/ignition-powerchart-ultra-module';

/** Branch whose files the "edit" and source links point to. */
export const REPO_BRANCH = 'main';
