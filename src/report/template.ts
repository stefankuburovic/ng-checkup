/**
 * The report templates: one HTML for every reader, in a different order and
 * with different CSS. A template never decides *what* is in the report, only
 * where it stands and how it looks, so a finding a check adds tomorrow is in
 * all of them and none can lose data (a test compares their content).
 *
 * They are built in on purpose: a template is code that runs over a private
 * codebase's findings, so there is no way to load someone else's.
 */
export type ReportTemplate = 'default' | 'executive' | 'print';

export const REPORT_TEMPLATES: readonly ReportTemplate[] = ['default', 'executive', 'print'];

export function isReportTemplate(value: string): value is ReportTemplate {
  return (REPORT_TEMPLATES as readonly string[]).includes(value);
}

/** The blocks between the overview and the areas; one that has nothing to say renders as nothing. */
export type ReportBlock = 'priorities' | 'projects' | 'changes' | 'migration' | 'plan';

/**
 * The order of the blocks. The developer's report goes from what to fix to
 * how to upgrade; the manager's puts the roadmap before the per-project
 * detail; the document tells what changed before what there is.
 */
export const BLOCK_ORDER: Record<ReportTemplate, readonly ReportBlock[]> = {
  default: ['priorities', 'projects', 'changes', 'migration', 'plan'],
  executive: ['priorities', 'migration', 'plan', 'projects', 'changes'],
  print: ['priorities', 'changes', 'projects', 'migration', 'plan'],
};

const EXECUTIVE_STYLES = `
/* executive: the first page is the verdict and what to act on; the areas are one line each until opened. */
.ov-summary { font-size: 21px; line-height: 1.45; }
.ov .priorities-block .section-title { margin-top: 0; }
.priorities li { padding: 16px 20px; font-size: 16px; }
.details-title { margin: 56px 0 4px; padding-top: 28px; border-top: 2px solid var(--border); font-size: 24px; letter-spacing: -0.01em; }
.details-title + p { margin: 0 0 16px; color: var(--muted); }
.check { margin-top: 10px; padding: 0; border: 1px solid var(--border); border-radius: 10px; background: var(--surface); }
.check.suppressed { padding: 16px 20px; }
.check-body > summary { padding: 14px 44px 14px 20px; cursor: pointer; list-style: none; position: relative; border-radius: 10px; }
.check-body > summary::-webkit-details-marker { display: none; }
.check-body > summary::after { content: ""; position: absolute; right: 22px; top: 22px; width: 8px; height: 8px; border: solid var(--muted); border-width: 0 2px 2px 0; transform: rotate(45deg); }
.check-body[open] > summary::after { transform: rotate(-135deg); top: 26px; }
.check-body > summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.check-body h2 { font-size: 17px; }
.check-body .check-summary { margin: 4px 0 0; font-size: 14px; }
.check-body > :not(summary) { margin-left: 20px; margin-right: 20px; }
.check-body > :last-child:not(summary) { margin-bottom: 20px; }
.check .metric, .check .finding { background: var(--bg); }
@media print {
  .details-title { break-before: page; border-top: 0; margin-top: 0; }
  .check { break-inside: auto; }
  .check-body > summary { break-after: avoid; }
  .check-body > summary::after { display: none; }
}
`;

const PRINT_STYLES = `
/* print: a document. The same page on screen as on paper, with its contents on it and page numbers in the PDF. */
main { max-width: 880px; margin: 32px auto; padding: 56px 64px; background: var(--surface); border: 1px solid var(--border); }
h1, h2, h3, .ov-title, .appendix-title { font-family: ui-serif, "Iowan Old Style", Georgia, Cambria, "Times New Roman", serif; }
.section-title { margin: 44px 0 14px; font-size: 22px; letter-spacing: 0; text-transform: none; color: var(--text); }
.ov-views { display: none; }
.ov .ov-tally { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.rt { background: var(--surface); }
.toc.toc-inline { display: block; position: static; width: auto; max-height: none; overflow: visible; margin: 40px 0; padding: 0; font-size: 14px; }
.toc-inline .toc-title { margin: 14px 0 6px; }
.toc-inline ul { columns: 2 240px; column-gap: 32px; }
.toc-inline li { break-inside: avoid; border-bottom: 1px solid var(--border); }
.toc-inline a { padding: 6px 0; border-radius: 0; color: var(--text); }
.check { margin-top: 48px; }
.priorities { gap: 0; }
.priorities li, .check .finding, .step { padding: 14px 0; border: 0; border-bottom: 1px solid var(--border); border-radius: 0; background: none; }
.findings, .steps { gap: 0; }
.metrics { gap: 0 24px; }
.metric { padding: 8px 0; border: 0; border-bottom: 1px solid var(--border); border-radius: 0; background: none; }
.metric dd { font-size: 17px; }
.table-wrap { border-width: 1px 0; border-radius: 0; background: none; }
.projects th:first-child, .projects td:first-child { padding-left: 0; }
.files { background: none; border-left: 2px solid var(--border); border-radius: 0; padding: 2px 0 2px 14px; }
@media (max-width: 700px) { main { margin: 0; padding: 24px 16px; border: 0; } }
@page { @bottom-right { content: counter(page) " / " counter(pages); font: 8pt ui-sans-serif, system-ui, sans-serif; color: #5d636e; } }
@media print {
  body { font-size: 10pt; }
  main { margin: 0; padding: 0; max-width: none; border: 0; }
  .toc.toc-inline { display: block !important; break-after: page; }
  .files { overflow: visible; }
  .files li { white-space: normal; overflow-wrap: anywhere; }
  .check-head, .check-summary, .section-title, .finding-head { break-after: avoid; }
  tr { break-inside: avoid; }
}
`;

/** What each template adds to the shared stylesheet. */
export const TEMPLATE_STYLES: Record<ReportTemplate, string> = { default: '', executive: EXECUTIVE_STYLES, print: PRINT_STYLES };
