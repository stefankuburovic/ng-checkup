import { existsSync, readFileSync } from 'node:fs';
import { dirname, extname, resolve } from 'node:path';

/** What a `url(...)` in a report stylesheet may pull in, with the type its data URI gets. Nothing else is read. */
const EMBEDDABLE: Record<string, string> = {
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
};

/**
 * Reads the stylesheet of `--report-css` so it can go into the page.
 *
 * The report stays one file that loads nothing: a logo or font named with a
 * path relative to the stylesheet becomes a data URI, and anything that would
 * come from the network, or an `@import`, is an error rather than a report
 * that looks different on another machine.
 *
 * @throws An `Error` whose message is meant for the user.
 */
export function loadReportCss(path: string): string {
  if (!existsSync(path)) throw new Error(`Report stylesheet not found: ${path}`);
  const css = readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  if (/@import\b/i.test(css)) throw new Error(`${path}: @import is not possible in a report, which is one file; put the rules into the stylesheet itself`);
  return css.replace(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"']*))\s*\)/gi, (whole, double?: string, single?: string, bare?: string) => {
    const target = (double ?? single ?? bare ?? '').trim();
    if (target === '' || target.startsWith('data:') || target.startsWith('#')) return whole;
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(target)) throw new Error(`${path}: ${target} would be loaded from outside the report, which loads nothing; save the file next to the stylesheet and name it with a relative path`);
    const type = EMBEDDABLE[extname(target).toLowerCase()];
    if (!type) throw new Error(`${path}: ${target} is not an image or a font a report can embed (${Object.keys(EMBEDDABLE).join(', ')})`);
    const file = resolve(dirname(path), target);
    if (!existsSync(file)) throw new Error(`${path}: ${target} not found, looked for ${file}`);
    return `url("data:${type};base64,${readFileSync(file).toString('base64')}")`;
  });
}

/**
 * The stylesheet as it goes into the page, after everything else, with what
 * makes one set of names enough: the overview block has its own `--ov-*`
 * tokens, so they are pointed at the report's, and the radar takes the accent
 * once the stylesheet sets one.
 */
export function reportCssBlock(css: string): string {
  const bridge = `:root:root:root { ${['text', 'muted', 'border', 'surface', 'accent', 'good', 'good-bg', 'fair', 'fair-bg', 'poor', 'poor-bg', 'info', 'info-bg'].map((name) => `--ov-${name}: var(--${name});`).join(' ')} --ov-page: var(--bg); }`;
  const radar = /--accent\s*:/.test(css)
    ? '\n:root:root:root .ov:has(#ov-view-radial:checked) { --ov-accent: var(--accent); --ov-brand-a: var(--accent); --ov-brand-b: var(--accent); --ov-brand-fill: color-mix(in srgb, var(--accent) 14%, transparent); }'
    : '';
  // `<\/` reads as `</` in CSS, so a stylesheet can never close the element it sits in.
  return `\n${bridge}${radar}\n${LOGO_STYLES}${css.replace(/<\//g, '<\\/')}\n`;
}

const LOGO_STYLES = '.report-logo { width: 220px; height: 44px; margin-bottom: 24px; background: var(--report-logo) left center / contain no-repeat; -webkit-print-color-adjust: exact; print-color-adjust: exact; }\n';

/** The logo's place at the top of the page, when the stylesheet sets `--report-logo`. */
export function reportLogo(css: string | undefined): string {
  return css !== undefined && /--report-logo\s*:/.test(css) ? '<div class="report-logo"></div>' : '';
}
