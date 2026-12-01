/**
 * The ng-checkup mark: one closed four-point path, the same in the README
 * banner, the store icons and the report. Solid fill only, so it holds from
 * a 16 px favicon up. The two accents are the "Angular pair".
 */
export const MARK_PATH = 'M5 32 L25 9 L59 32 L25 55 Z';
export const BRAND_A = '#F11653';
export const BRAND_B = '#8B2FB8';

/** The mark as inline SVG with its gradient; `id` keeps the gradient unique on the page. */
export function markSvg(size: number, id: string, label?: string): string {
  const a11y = label ? `role="img" aria-label="${label}"` : 'aria-hidden="true"';
  return `<svg class="mark" width="${size}" height="${size}" viewBox="0 0 64 64" ${a11y}><defs><linearGradient id="${id}" x1="5" y1="9" x2="59" y2="55" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="${BRAND_A}"/><stop offset="1" stop-color="${BRAND_B}"/></linearGradient></defs><path d="${MARK_PATH}" fill="url(#${id})"/></svg>`;
}

/**
 * The favicon as a data URI, so the report stays one self-contained file:
 * the mark knocked out of the gradient tile, as in the store icons. Brackets
 * are escaped too, so nothing on the page reads as a CSS `url(…)`.
 */
export const FAVICON = `<link rel="icon" href="data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs><linearGradient id="t" x1="0" y1="0" x2="64" y2="64" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="${BRAND_A}"/><stop offset="1" stop-color="${BRAND_B}"/></linearGradient></defs><rect width="64" height="64" rx="13" fill="url(#t)"/><path d="${MARK_PATH}" fill="#fff" transform="translate(11.5 11.5) scale(.64)"/></svg>`,
).replace(/\(/g, '%28').replace(/\)/g, '%29')}">`;
