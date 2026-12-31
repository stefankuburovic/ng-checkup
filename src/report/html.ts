import { formatCount, plural } from '../checks/context.js';
import type { CheckResult, Finding, Grade, Report } from '../types.js';

export { escape };
import { CHART_STYLES, historySection } from './charts.js';
import { escape } from './escape.js';
import { FAVICON } from './brand.js';
import { renderNotes } from './notes.js';
import { CHECKS_DOCS, formatDuration, gradeLabel, migrationTarget, overallScore, projectAreas, remainingCount, SCORE_EXPLANATION, severityLabel, suppressedSentence, topPriorities } from './summary.js';
import { editorUrl, type Editor } from './editor.js';
import { OVERVIEW_STYLES } from './overview-css.js';
import { fileLink, OVERVIEW_CHANGE_LIMIT, projectAnchor, renderOverview, type OverviewVariant } from './overview.js';
import type { FileRef } from '../types.js';
import { BLOCK_ORDER, TEMPLATE_STYLES, type ReportBlock, type ReportTemplate } from './template.js';
import { reportCssBlock, reportLogo } from './report-css.js';
import { contentSecurityPolicy, reportTools, TOOLS_SCRIPT, TOOLS_STYLES } from './tools.js';

/** How the HTML report links files and lays out its overview. */
export interface HtmlOptions {
  /** Where a file link opens (default VS Code); `none` leaves paths as text. */
  editor?: Editor;
  /** The overview layout (default `radial`, with `base` and `tiles` as tabs beside it). */
  overview?: OverviewVariant;
  /**
   * How many files of a finding show before "and N more" (default 5). The
   * report may carry every file: the rest are behind that line, which opens
   * them in batches of `FILE_BATCH`, so a finding with 300 files stays short
   * until someone asks for them.
   */
  examples?: number;
  /** The report template (default `default`). A client report is always `print`, with its cover. */
  template?: ReportTemplate;
  /** The text of a stylesheet for the company's colours and logo, as `loadReportCss` returns it. */
  css?: string;
}

/** How many more files each "and N more" opens. */
export const FILE_BATCH = 50;

/** Renders one file location: a link to the editor, or text. */
type FileRenderer = (ref: FileRef) => string;

/** How a finding's files render: each one, and how many show before the rest fold away. */
interface FileList {
  link: FileRenderer;
  examples: number;
}

/**
 * Renders the report as one self-contained HTML file.
 *
 * Self-contained is a hard requirement, not a style choice: the report is
 * meant to be mailed to a client, attached to a ticket or opened on a machine
 * without network, and it describes a private codebase. So there is no
 * external font, script, stylesheet or image, and nothing on the page phones
 * home, which its content security policy enforces. The one script is inline
 * and only filters what is already there (see `tools.ts`); without it the page
 * is complete. It follows the system light/dark preference and prints cleanly, since
 * "save as PDF" is how many readers will pass it on.
 */
export function renderHtml(report: Report, options: HtmlOptions = {}): string {
  const requested = options.editor ?? 'vscode';
  // A remote run has no folder on this machine to open a file from, so the page must not promise it.
  const editor = editorUrl(requested, report.root, { path: '.' }) ? requested : 'none';
  const links: FileRenderer = (ref) => fileLink(ref, report.root, editor);
  const file: FileList = { link: links, examples: options.examples ?? 5 };
  if (report.client) return renderClientHtml(report, report.client, file, options.css);
  const { project } = report;
  const score = overallScore(report);
  const priorities = topPriorities(report);
  const changes = report.baseline ? report.baseline.regressions.length + report.baseline.improvements.length : 0;
  const template = options.template ?? 'default';
  const order = BLOCK_ORDER[template];
  const contents = tableOfContents(report, { priorities: priorities.length > 0, changes: changes > OVERVIEW_CHANGE_LIMIT }, order, template === 'print');
  const blocks: Record<ReportBlock, string> = {
    priorities: priorities.length === 0 ? '' : prioritiesSection(priorities),
    projects: report.projects ? projectsSection(report) : '',
    changes: report.baseline && changes > OVERVIEW_CHANGE_LIMIT ? baselineSection(report.baseline) : '',
    migration: report.migration ? migrationSection(report.migration) : '',
    plan: report.plan ? planSection(report.plan) : '',
  };
  // The manager's first page holds the verdict and what to act on, so there the priorities stand inside the overview.
  const executive = template === 'executive';
  const tools = reportTools(report);

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
${contentSecurityPolicy(tools ? TOOLS_SCRIPT : undefined)}
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="${escape(`${report.tool.name} ${report.tool.version}`)}">
${FAVICON}
<title>Angular checkup: ${escape(project.name)}</title>
<style>${STYLES}${OVERVIEW_STYLES}${tools ? TOOLS_STYLES : ''}${TEMPLATE_STYLES[template]}${contents.style}${options.css === undefined ? '' : reportCssBlock(options.css)}</style>
</head>
<body data-template="${template}">
${template === 'print' ? '' : contents.nav}
<main>
  ${reportLogo(options.css)}
  ${renderOverview(report, { editor, variant: options.overview ?? 'radial', ...(executive ? { afterVerdict: blocks.priorities } : {}) })}

  ${template === 'print' ? contents.nav : ''}

  ${order
    .filter((block) => !(executive && block === 'priorities'))
    .map((block) => blocks[block])
    .filter(Boolean)
    .join('\n\n  ')}

  ${executive ? `<h2 class="details-title">Details for the team</h2>\n  <p>Every area with its measures and findings. An area opens to its findings.</p>` : ''}

  ${tools}

  ${report.checks.map((check) => checkSection(check, file, { fold: executive })).join('\n  ')}

  ${report.suppressed && report.suppressed.length > 0 ? suppressedSection(report.suppressed, file) : ''}

  <footer>
    <p>${score === undefined ? '' : `Score: ${escape(SCORE_EXPLANATION)} `}File counts are static and need no build; deprecations come from the installed packages' own <code>@deprecated</code> tags.</p>
    <p>Generated by ${escape(report.tool.name)} ${escape(report.tool.version)} in ${escape(formatDuration(report.durationMs))}.</p>
  </footer>
</main>
${tools ? `<script>${TOOLS_SCRIPT}</script>` : ''}
</body>
</html>
`;
}

/**
 * The client report (`--client`): the deliverable of a paid Health Check.
 *
 * Built for two readers. Management reads the first pages: a cover, a
 * summary in sentences, the key figures, what to act on and the roadmap,
 * then the consultant's own recommendations, estimates and price from the
 * notes file. The team reads the appendix, which is the full standard report.
 * Everything up to the notes is generated from the measurements; nothing in
 * it is an estimate, which is why the estimate column lives in the notes.
 * It is the `print` template with a cover in front: the cover and the appendix
 * are pages of their own in the PDF.
 */
function renderClientHtml(report: Report, client: NonNullable<Report['client']>, file: FileList, css: string | undefined): string {
  const { project } = report;
  const score = overallScore(report);
  const graded = report.checks.filter((check) => check.grade !== 'info');
  const count = (grade: Grade): number => graded.filter((check) => check.grade === grade).length;
  // An AngularJS app is first of all that; its summary opens the report instead of the Angular version's.
  const version = report.checks.find((check) => check.id === 'primo-nde' || check.id === 'angularjs') ?? report.checks.find((check) => check.id === 'version');
  const migration = report.migration;
  // A Primo package is not an Angular codebase; the deliverable is named after what it is for.
  const checkName = migration?.mode === 'primo-nde' ? 'Primo NDE Migration Check' : 'Angular Health Check';
  const actions = report.checks
    .flatMap((check) => check.findings.filter((finding) => finding.severity === 'high' || finding.severity === 'medium').map((finding) => ({ check, finding })))
    .sort((left, right) => (left.finding.severity === right.finding.severity ? 0 : left.finding.severity === 'high' ? -1 : 1));
  const plan = report.plan;
  // The version is already the summary's first sentence; the urgent list names the rest.
  const urgent = actions.filter(({ check, finding }) => finding.severity === 'high' && check.id !== version?.id).slice(0, 3);
  // "Unit tests run…" reads as one sentence once joined; an acronym, code or a name (Angular, AngularJS) stays as it is.
  const clause = (message: string): string => message.replace(/\.$/, '').replace(/^(?!Angular)([A-Z])(?=[a-z])/, (letter) => letter.toLowerCase());
  const summary = [
    version ? version.summary : undefined,
    `Of ${plural(graded.length, 'graded area')}, ${formatCount(count('poor'))} ${count('poor') === 1 ? 'is' : 'are'} poor, ${formatCount(count('fair'))} fair and ${formatCount(count('good'))} good${score === undefined ? '' : `, for an overall score of ${score} out of 100`}.`,
    migration ? `${migration.mode === 'primo-nde' ? 'Moving to Primo NDE' : 'Leaving AngularJS'} takes ${plural(migration.phases.length, 'phase')} with ${plural(migration.phases.reduce((sum, phase) => sum + phase.items.length, 0), 'piece')} of work, each shipping on its own.` : undefined,
    plan ? `Reaching Angular ${plan.to} takes ${plural(plan.steps.length, '`ng update` step')}, with ${plural(plan.before.length + plan.steps.reduce((sum, step) => sum + step.items.length, 0), 'piece')} of work along the way, listed below.` : undefined,
    urgent.length > 0 ? `The most urgent: ${urgent.map(({ finding }) => clause(finding.message)).join('; ')}.` : undefined,
  ].filter((sentence): sentence is string => sentence !== undefined);
  const date = report.generatedAt.slice(0, 10);
  // Two figures 1.0 and 1.1 added: known vulnerabilities, and what the next major removes among the imports.
  const vulnerabilities = report.checks.find((check) => check.id === 'security')?.metrics.find((metric) => metric.label === 'Known vulnerabilities');
  const nextMajor = report.checks.find((check) => check.id === 'deprecated-apis')?.metrics.find((metric) => /^Angular \d+$/.test(metric.label));
  const hotspots = report.checks.find((check) => check.id === 'architecture')?.findings.find((finding) => finding.message.startsWith('Hotspots'));
  const places = (finding: Finding): string => (finding.count !== undefined ? formatCount(finding.count) : finding.files && finding.files.length > 0 ? formatCount(finding.files.length) : '-');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
${contentSecurityPolicy(undefined)}
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="${escape(`${report.tool.name} ${report.tool.version}`)}">
${FAVICON}
<title>${escape(checkName)}: ${escape(client.name)}</title>
<style>${STYLES}${OVERVIEW_STYLES}${TEMPLATE_STYLES.print}${CLIENT_STYLES}${report.history ? CHART_STYLES : ''}${css === undefined ? '' : reportCssBlock(css)}</style>
</head>
<body data-template="print">
<main>
  <header class="cover">
    ${reportLogo(css)}
    <p class="eyebrow">${escape(checkName)}</p>
    <h1>${escape(client.name)}</h1>
    <p class="cover-project">${escape(project.name)}${project.angularVersion ? ` · Angular ${escape(project.angularVersion)}` : ''}</p>
    <dl class="cover-meta">
      <div><dt>Codebase</dt><dd>${escape(report.root)}</dd></div>
      <div><dt>Date</dt><dd>${escape(date)}</dd></div>
      ${client.preparedBy ? `<div><dt>Prepared by</dt><dd>${escape(client.preparedBy)}</dd></div>` : ''}
    </dl>
    ${score === undefined ? '' : scoreRing(score)}
  </header>

  <section aria-labelledby="summary-title">
    <h2 id="summary-title" class="section-title">Summary</h2>
    <p class="lead">${summary.map(inline).join(' ')}</p>
    <dl class="metrics">
      ${[
        ['Score', score === undefined ? '-' : `${score}/100`, 'average of the graded areas'],
        ...(migration && !project.angularVersion
          ? [
              migration.mode === 'primo-nde' ? ['Primo', 'VE', 'moving to NDE'] : ['AngularJS', migration.from.replace(/^AngularJS ?/, '') || '-', `moving to ${migrationTarget(migration)}`],
              ['Migration phases', formatCount(migration.phases.length), 'each shipping on its own'],
            ]
          : [
              ['Angular', project.angularVersion ?? '-', plan ? `latest is ${plan.to}` : ''],
              ['Upgrade steps', plan ? formatCount(plan.steps.length) : '-', 'one major at a time'],
            ]),
        ...(vulnerabilities && vulnerabilities.value !== 'not checked' ? [['Known vulnerabilities', String(vulnerabilities.value), 'in direct dependencies, from osv.dev']] : []),
        ...(nextMajor ? [[`Next: ${nextMajor.label}`, `${String(nextMajor.value).split(',')[0]}`, 'imports the next major no longer exports']] : []),
        ['To act on', formatCount(actions.length), `${formatCount(actions.filter(({ finding }) => finding.severity === 'high').length)} high priority`],
        ['Code', formatCount(project.linesOfCode), `lines in ${formatCount(project.sourceFiles + (project.javascriptFiles ?? 0))} files`],
      ]
        .map(([label, value, hint]) => `<div class="metric"><dt>${escape(label!)}</dt><dd>${escape(value!)}</dd>${hint ? `<dd class="hint">${escape(hint)}</dd>` : ''}</div>`)
        .join('\n      ')}
    </dl>
  </section>

  ${historySection(report.history)}

  ${
    actions.length === 0
      ? ''
      : `<section aria-labelledby="actions-title">
    <h2 id="actions-title" class="section-title">What to act on</h2>
    <div class="table-wrap"><table class="projects actions">
      <thead><tr><th>Priority</th><th>Finding</th><th>Area</th><th class="num">Places</th></tr></thead>
      <tbody>
      ${actions.map(({ check, finding }) => `<tr><td><span class="chip sev-${finding.severity}">${severityLabel(finding.severity)}</span></td><td>${inline(finding.message)}</td><td><a href="#${check.id}">${escape(check.title)}</a></td><td class="num">${places(finding)}</td></tr>`).join('\n      ')}
      </tbody>
    </table></div>
  </section>`
  }

  ${
    migration
      ? `<section aria-labelledby="migration-roadmap-title">
    <h2 id="migration-roadmap-title" class="section-title">Roadmap: ${escape(migration.from)} → ${escape(migrationTarget(migration))}</h2>
    <div class="table-wrap"><table class="projects roadmap">
      <thead><tr><th>Phase</th><th>What it involves</th></tr></thead>
      <tbody>
      ${migration.phases.map((phase, index) => `<tr><td><strong>${index + 1}. ${escape(phase.title)}</strong></td><td>${phase.items.map((item) => `${inline(item.title)}${item.count !== undefined ? ` <span class="muted">(${formatCount(item.count)})</span>` : ''}`).join('<br>')}</td></tr>`).join('\n      ')}
      </tbody>
    </table></div>
    <p class="check-summary">Counts are places in the code each change touches. What each phase achieves is in the appendix.</p>
  </section>`
      : ''
  }

  ${
    plan
      ? `<section aria-labelledby="roadmap-title">
    <h2 id="roadmap-title" class="section-title">Roadmap: Angular ${plan.from} → ${plan.to}</h2>
    <div class="table-wrap"><table class="projects roadmap">
      <thead><tr><th>Step</th><th>What it involves</th><th>Toolchain</th></tr></thead>
      <tbody>
      ${plan.before.length > 0 ? `<tr><td><strong>First</strong></td><td>${plan.before.map((item) => `${inline(item.title)}${item.count !== undefined ? ` <span class="muted">(${formatCount(item.count)})</span>` : ''}`).join('<br>')}</td><td></td></tr>` : ''}
      ${plan.steps
        .map(
          (step) =>
            `<tr><td><strong>Angular ${step.to}</strong></td><td>${step.items.length === 0 ? '<span class="muted">The update itself</span>' : step.items.map((item) => `${inline(item.title)}${item.count !== undefined ? ` <span class="muted">(${formatCount(item.count)})</span>` : ''}`).join('<br>')}</td><td>${step.requirements.filter((requirement) => requirement.satisfied === false).map((requirement) => `${escape(requirement.name)} ${escape(requirement.range)}`).join('<br>') || '<span class="muted">no change</span>'}</td></tr>`,
        )
        .join('\n      ')}
      </tbody>
    </table></div>
    <p class="check-summary">Counts are places in the code each change touches. Commands and details per step are in the appendix.</p>
  </section>`
      : ''
  }

  ${
    hotspots
      ? `<section aria-labelledby="hotspots-title">
    <h2 id="hotspots-title" class="section-title">Where refactoring pays off first</h2>
    <p class="check-summary">${inline(hotspots.detail ?? '')}</p>
    <ul class="files">${(hotspots.files ?? []).map((ref) => `<li>${file.link(ref)}</li>`).join('')}</ul>
  </section>`
      : ''
  }

  ${client.notes ? `<section class="notes" aria-labelledby="notes-title">\n    <h2 id="notes-title" class="section-title">Recommendations${client.preparedBy ? ` by ${escape(client.preparedBy.split(',')[0]!.trim())}` : ''}</h2>\n    ${renderNotes(client.notes)}\n  </section>` : ''}

  <div class="appendix">
    <h2 class="appendix-title">Appendix: area by area</h2>
    <div class="cards">
      ${report.checks.map(overviewCard).join('\n      ')}
    </div>
    ${report.projects ? projectsSection(report) : ''}
    ${report.migration ? migrationSection(report.migration) : ''}
    ${plan ? planSection(plan) : ''}
    ${report.checks.map((check) => checkSection(check, file, { ids: false })).join('\n  ')}
  </div>

  <footer>
    <p>${score === undefined ? '' : `Score: ${escape(SCORE_EXPLANATION)} `}Measured by static analysis of the source, without building or running it and without the code leaving the machine. Deprecations come from the Angular packages' own <code>@deprecated</code> tags for the versions in use.</p>
    <p>Generated with ${escape(report.tool.name)} ${escape(report.tool.version)} on ${escape(date)}.</p>
  </footer>
</main>
</body>
</html>
`;
}

/** The findings to act on first, each linking to its area. */
function prioritiesSection(priorities: ReturnType<typeof topPriorities>): string {
  return `<section class="priorities-block" aria-labelledby="priorities">
    <h2 id="priorities" class="section-title">Top priorities</h2>
    <ol class="priorities">
      ${priorities
        .map(
          ({ check, finding }) =>
            `<li><span class="chip sev-${finding.severity}">${severityLabel(finding.severity)}</span><span><strong>${inline(finding.message)}</strong> <a href="#${check.id}" class="area">${escape(check.title)}</a></span></li>`,
        )
        .join('\n      ')}
    </ol>
  </section>`;
}

/** The score as a ring: the arc length is the score, the colour its band. */
function scoreRing(score: number): string {
  const radius = 42;
  const circumference = 2 * Math.PI * radius;
  const band: Grade = score >= 80 ? 'good' : score >= 50 ? 'fair' : 'poor';
  return `<figure class="score" aria-label="Score ${score} out of 100">
      <svg viewBox="0 0 100 100" width="112" height="112" aria-hidden="true">
        <circle cx="50" cy="50" r="${radius}" class="ring-track"/>
        <circle cx="50" cy="50" r="${radius}" class="ring-value grade-${band}" stroke-dasharray="${((score / 100) * circumference).toFixed(1)} ${circumference.toFixed(1)}" transform="rotate(-90 50 50)"/>
      </svg>
      <figcaption><span class="score-value">${score}</span><span class="score-unit">/100</span></figcaption>
    </figure>`;
}

/**
 * The contents column: every section of the report, the areas with their
 * grade shape, each a link that scrolls to it. Fixed beside the report on a
 * wide screen, hidden on a narrow one (the overview lists the areas there)
 * and in print. The `print` template has it on the page instead, after the
 * overview (`inPage`). No script: the entry of the section a click went to is marked
 * through `:target`, from one rule written for this report's ids.
 */
function tableOfContents(report: Report, has: { priorities: boolean; changes: boolean }, order: readonly ReportBlock[], inPage: boolean): { nav: string; style: string } {
  const entries: Record<ReportBlock, { id: string; label: string } | undefined> = {
    priorities: has.priorities ? { id: 'priorities', label: 'Top priorities' } : undefined,
    projects: report.projects ? { id: 'projects', label: 'Projects' } : undefined,
    changes: has.changes ? { id: 'changes', label: 'All changes' } : undefined,
    migration: report.migration ? { id: 'migration-title', label: 'Migration plan' } : undefined,
    plan: report.plan ? { id: 'plan-title', label: `Upgrade plan to ${report.plan.to}` } : undefined,
  };
  const sections = [{ id: 'overview', label: 'Overview' }, ...order.flatMap((block) => entries[block] ?? [])];
  const nav = `<nav class="toc${inPage ? ' toc-inline' : ''}" aria-label="Contents">
  <p class="toc-title">Contents</p>
  <ul>
    ${sections.map((section) => `<li><a href="#${section.id}">${escape(section.label)}</a></li>`).join('\n    ')}
  </ul>
  <p class="toc-title">Areas</p>
  <ul class="toc-areas">
    ${report.checks.map((check) => `<li class="g-${check.grade}"><a href="#${escape(check.id)}"><span class="ov-glyph" aria-hidden="true"></span><span>${escape(check.title)}</span><span class="ov-vh">, ${gradeLabel(check.grade)}</span></a></li>`).join('\n    ')}
  </ul>
</nav>`;
  const ids = [...sections.map((section) => section.id), ...report.checks.map((check) => check.id)].filter((id) => /^[A-Za-z][\w-]*$/.test(id));
  const style = `\n${ids.map((id) => `body:has(#${id}:target) .toc a[href="#${id}"]`).join(',\n')} { color: var(--text); font-weight: 650; background: var(--surface); box-shadow: inset 2px 0 0 var(--accent); }\n`;
  return { nav, style };
}

/** The AngularJS migration plan: one card per phase, with its goal and its work in this codebase. */
function migrationSection(migration: NonNullable<Report['migration']>): string {
  const item = (entry: { title: string; command?: string; detail?: string; count?: number }): string =>
    `<li><strong>${inline(entry.title)}</strong>${entry.count !== undefined ? ` <span class="count">${formatCount(entry.count)}</span>` : ''}${entry.command ? `<code class="command">${escape(entry.command)}</code>` : ''}${entry.detail ? `<p>${inline(entry.detail)}</p>` : ''}</li>`;
  return `<section aria-labelledby="migration-title">
    <h2 id="migration-title" class="section-title">Migration plan: ${escape(migration.from)} → ${escape(migrationTarget(migration))}</h2>
    <p class="check-summary">${plural(migration.phases.length, 'phase')}, each shipping on its own, ${migration.mode === 'primo-nde' ? 'from deciding what NDE still needs to switching view by view' : 'in the order of the Angular upgrade guide: prepare on AngularJS, run both frameworks side by side, move the code bottom up, remove AngularJS'}.</p>
    <ol class="steps">
      ${migration.phases
        .map(
          (phase, index) => `<li class="finding step">
        <div class="finding-head"><span class="chip sev-low">${index + 1}</span><strong>${escape(phase.title)}</strong></div>
        <p class="requirements">${inline(phase.goal)}</p>
        <ul class="plan-items">${phase.items.map(item).join('')}</ul>
      </li>`,
        )
        .join('\n      ')}
    </ol>
  </section>`;
}

/** The upgrade plan: what to settle first, then one card per major. */
function planSection(plan: NonNullable<Report['plan']>): string {
  const item = (entry: { title: string; command?: string; detail?: string; count?: number }): string =>
    `<li><strong>${inline(entry.title)}</strong>${entry.count !== undefined ? ` <span class="count">${formatCount(entry.count)}</span>` : ''}${entry.command ? `<code class="command">${escape(entry.command)}</code>` : ''}${entry.detail ? `<p>${inline(entry.detail)}</p>` : ''}</li>`;
  return `<section aria-labelledby="plan-title">
    <h2 id="plan-title" class="section-title">Upgrade plan: Angular ${plan.from} → ${plan.to}</h2>
    <p class="check-summary">${plural(plan.steps.length, 'step')}, one major at a time, as <code>ng update</code> requires. Requirements come from each version's published package metadata.</p>
    ${plan.before.length > 0 ? `<div class="finding step before"><div class="finding-head"><span class="chip sev-medium">First</span><strong>Before you start</strong></div><ul class="plan-items">${plan.before.map(item).join('')}</ul></div>` : ''}
    <ol class="steps">
      ${plan.steps
        .map(
          (step) => `<li class="finding step">
        <div class="finding-head"><span class="chip sev-low">→ ${step.to}</span><strong>Angular ${escape(step.version)}</strong></div>
        <code class="command">${escape(step.command)}</code>
        <p class="requirements">${step.requirements.map((requirement) => `<span class="${requirement.satisfied === false ? 'req req-move' : 'req'}">${escape(requirement.name)} ${escape(requirement.range)}${requirement.satisfied === false ? ` (now ${escape(requirement.current ?? '')})` : ''}</span>`).join('')}</p>
        ${step.items.length > 0 ? `<ul class="plan-items">${step.items.map(item).join('')}</ul>` : ''}
      </li>`,
        )
        .join('\n      ')}
    </ol>
  </section>`;
}

/** The per-project table of a monorepo, worst score first, with a pill per poor or fair area. */
function projectsSection(report: Report): string {
  const rows = report.projects ?? [];
  const pills = (titles: string[], grade: Grade): string => titles.map((title) => `<span class="pill grade-${grade}">${escape(title)}</span>`).join(' ');
  return `<section id="projects" aria-labelledby="projects-title">
    <h2 id="projects-title" class="section-title">Projects</h2>
    <p class="check-summary">${plural(rows.length, 'project')}, worst first. Each is graded on its own code; the Angular version and the third-party packages are shared and graded below.</p>
    <div class="table-wrap"><table class="projects">
      <thead><tr><th>Project</th><th>Type</th><th class="num">Score</th><th class="num">Files</th><th class="num">High</th><th>Areas to work on</th></tr></thead>
      <tbody>
      ${rows
        .map((row) => {
          const { poor, fair } = projectAreas(row, report);
          const band: Grade = row.score === undefined ? 'info' : row.score >= 80 ? 'good' : row.score >= 50 ? 'fair' : 'poor';
          return `<tr id="${projectAnchor(row.name)}"><td><strong>${escape(row.name)}</strong><br><code class="project-root">${escape(row.root || '.').replaceAll('/', '/<wbr>')}</code></td><td>${escape(row.type)}</td><td class="num"><span class="pill grade-${band}">${row.score ?? '-'}</span></td><td class="num">${formatCount(row.sourceFiles)}</td><td class="num">${row.highFindings}</td><td>${pills(poor, 'poor')} ${pills(fair, 'fair')}</td></tr>`;
        })
        .join('\n      ')}
      </tbody>
    </table></div>
  </section>`;
}

/** The comparison with the baseline: what got worse first, then what got better. */
function baselineSection(comparison: NonNullable<Report['baseline']>): string {
  const rows = [
    ...comparison.regressions.map((delta) => ({ delta, kind: 'worse' as const })),
    ...comparison.improvements.map((delta) => ({ delta, kind: 'better' as const })),
  ];
  const summary =
    rows.length === 0
      ? 'No change since the baseline.'
      : `${comparison.regressions.length} worse, ${comparison.improvements.length} better than the baseline.`;
  return `<section id="changes" aria-labelledby="baseline-title">
    <h2 id="baseline-title" class="section-title">Compared with the baseline</h2>
    <p class="check-summary">${escape(summary)}</p>
    ${
      rows.length === 0
        ? ''
        : `<ul class="findings">
      ${rows
        .map(
          ({ delta, kind }) =>
            `<li class="finding"><div class="finding-head"><span class="chip ${kind === 'worse' ? 'sev-high' : 'sev-good'}">${kind === 'worse' ? 'Worse' : 'Better'}</span><strong>${escape(delta.label)}: ${delta.before} → ${delta.after}</strong></div><p>${escape(delta.check)}</p></li>`,
        )
        .join('\n      ')}
    </ul>`
    }
  </section>`;
}

/** One card of the overview grid, linking to its section. */
function overviewCard(check: CheckResult): string {
  return `<a class="card" href="#${check.id}"><span class="pill grade-${check.grade}">${gradeLabel(check.grade)}</span><strong>${escape(check.title)}</strong><span class="card-summary">${inline(check.summary)}</span></a>`;
}

/**
 * The full section of one check: summary, metric grid, findings. `fold` puts
 * the last two behind the first, opened by a click; `ids` are left out for a
 * client, who will not silence anything.
 */
function checkSection(check: CheckResult, file: FileList, { ids = true, fold = false }: { ids?: boolean; fold?: boolean } = {}): string {
  const head = `<div class="check-head">
      <h2 id="${check.id}-title">${escape(check.title)}</h2>
      <span class="pill grade-${check.grade}">${gradeLabel(check.grade)}</span>
    </div>
    <p class="check-summary">${inline(check.summary)}</p>`;
  const body = `${
    check.metrics.length === 0
      ? ''
      : `<dl class="metrics">
      ${check.metrics.map((metric) => `<div class="metric"><dt>${escape(metric.label)}</dt><dd>${escape(String(metric.value))}</dd>${metric.hint ? `<dd class="hint">${escape(metric.hint)}</dd>` : ''}</div>`).join('\n      ')}
    </dl>`
  }
    ${check.findings.length === 0 ? '' : `<ul class="findings">\n      ${check.findings.map((finding) => findingItem(finding, file, ids ? `${check.id}.${finding.rule}` : undefined)).join('\n      ')}\n    </ul>`}`;
  return `<section class="check" id="${check.id}" aria-labelledby="${check.id}-title">
    ${fold && body.trim() ? `<details class="check-body"><summary>${head}</summary>\n    ${body}</details>` : `${head}\n    ${body}`}
  </section>`;
}

/** One finding with its detail and example files, and its id when the reader is the one who would silence it. */
function findingItem(finding: Finding, file: FileList, id?: string): string {
  const files = finding.files ?? [];
  // Files the run counted but did not keep (an API caller's capped report) can only be named, not opened.
  const unlisted = remainingCount(finding);
  return `<li class="finding" data-severity="${finding.severity}">
        <div class="finding-head"><span class="chip sev-${finding.severity}">${severityLabel(finding.severity)}</span><strong>${inline(finding.message)}</strong>${id ? `<a class="finding-id" href="${CHECKS_DOCS}#${escape(id)}" title="Finding id: what an ng-checkup-ignore comment names"><code>${escape(id)}</code></a>` : ''}</div>
        ${finding.detail ? `<p>${inline(finding.detail)}</p>` : ''}
        ${files.length === 0 ? '' : `<ul class="files">${files.slice(0, file.examples).map((ref) => `<li>${file.link(ref)}</li>`).join('')}${moreFiles(files.slice(file.examples), unlisted, file.link)}</ul>`}
      </li>`;
}

/** What ignore comments took out, each location with its id and reason, so silencing stays visible to whoever reads the report. */
function suppressedSection(suppressed: NonNullable<Report['suppressed']>, file: FileList): string {
  const rows = suppressed.map((entry) => `<tr><td><a href="${CHECKS_DOCS}#${escape(entry.id)}"><code>${escape(entry.id)}</code></a></td><td>${file.link({ path: entry.path, ...(entry.line !== undefined ? { line: entry.line } : {}) })}</td><td>${escape(entry.reason)}</td></tr>`);
  return `<section class="check suppressed" id="suppressed">
    <h2>Silenced</h2>
    <p class="check-summary">${inline(suppressedSentence({ suppressed }) ?? '')}</p>
    <div class="table-wrap"><table class="projects"><thead><tr><th>Finding</th><th>Where</th><th>Reason</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>
  </section>`;
}

/**
 * "and N more" for the files past the examples: a disclosure that opens the
 * next `FILE_BATCH`, which ends in the next "and N more", so a long list opens
 * a batch at a time and needs no script. A closed one prints as its line.
 */
function moreFiles(hidden: FileRef[], unlisted: number, link: FileRenderer): string {
  const total = hidden.length + unlisted;
  if (total === 0) return '';
  if (hidden.length === 0) return `<li class="more">and ${formatCount(unlisted)} more</li>`;
  const batch = hidden.slice(0, FILE_BATCH);
  return `<li class="more"><details><summary>and ${formatCount(total)} more</summary><ul class="files-batch">${batch.map((ref) => `<li>${link(ref)}</li>`).join('')}${moreFiles(hidden.slice(FILE_BATCH), unlisted, link)}</ul></details></li>`;
}

/** Escapes text and turns backtick spans into `<code>`, the only markup finding text uses. */
export function inline(text: string): string {
  return escape(text).replace(/`([^`]+)`/g, '<code>$1</code>');
}


/** Extra rules for the client report: the cover, the lead paragraph, notes, and page breaks for print. */
const CLIENT_STYLES = `
.cover { position: relative; padding: 48px 0 40px; border-bottom: 1px solid var(--border); }
.cover h1 { font-size: 40px; margin-bottom: 6px; }
.cover-project { margin: 0 0 28px; font-size: 18px; color: var(--muted); }
.cover-meta { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 10px 24px; margin: 0; max-width: 720px; }
.cover-meta dt { color: var(--muted); font-size: 12.5px; }
.cover-meta dd { margin: 2px 0 0; overflow-wrap: anywhere; }
.cover .score { position: absolute; top: 48px; right: 0; }
.lead { font-size: 17px; line-height: 1.6; margin: 0 0 18px; }
.muted { color: var(--muted); }
.roadmap td:first-child, .actions td:first-child { white-space: nowrap; }
.notes h3 { font-size: 18px; margin: 24px 0 8px; } .notes h4 { font-size: 15px; margin: 18px 0 6px; }
.notes p, .notes li { font-size: 15px; } .notes .table-wrap { margin: 10px 0; }
.appendix { margin-top: 56px; padding-top: 28px; border-top: 2px solid var(--border); }
.appendix-title { margin: 0 0 16px; font-size: 26px; }
@media (max-width: 600px) { .cover .score { position: static; margin-top: 24px; } .cover h1 { font-size: 30px; } }
@media print {
  .cover { min-height: 60vh; border-bottom: 0; break-after: page; }
  .appendix { break-before: page; border-top: 0; }
  .notes { break-before: page; }
}
`;

/**
 * The stylesheet. Colours are tokens on `:root`, redefined for dark mode, so
 * the grade and severity colours stay legible on both backgrounds.
 */
export const STYLES = `
:root {
  --bg: #f7f7f5; --surface: #ffffff; --text: #1b1d21; --muted: #5d636e; --border: #e3e3df; --code-bg: #f0f0ec;
  --good: #1f7a4d; --good-bg: #e3f3ea; --fair: #8a5a00; --fair-bg: #fbf0d9; --poor: #b42318; --poor-bg: #fde8e6; --info: #5d636e; --info-bg: #ececea;
  --accent: #3b5bdb; --ring-track: #e7e7e3;
  color-scheme: light;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #121316; --surface: #1b1d21; --text: #ececec; --muted: #9aa0aa; --border: #2c2f35; --code-bg: #25282e;
    --good: #5cc98f; --good-bg: #173326; --fair: #e8b54d; --fair-bg: #3a2d10; --poor: #f17a6e; --poor-bg: #3d1a17; --info: #9aa0aa; --info-bg: #2a2c31;
    --accent: #8ea6ff; --ring-track: #2c2f35;
    color-scheme: dark;
  }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text); font: 15px/1.55 ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif; -webkit-font-smoothing: antialiased; }
main { max-width: 960px; margin: 0 auto; padding: 40px 16px 56px; }
code, .files { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.88em; }
code { background: var(--code-bg); padding: 1px 5px; border-radius: 4px; overflow-wrap: anywhere; }
a { color: inherit; }
.masthead { display: flex; justify-content: space-between; align-items: center; gap: 24px; padding-bottom: 28px; border-bottom: 1px solid var(--border); }
.eyebrow { margin: 0 0 4px; color: var(--accent); font-size: 13px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; }
h1 { margin: 0 0 8px; font-size: 32px; line-height: 1.15; letter-spacing: -0.01em; overflow-wrap: anywhere; }
.meta { margin: 0; color: var(--muted); font-size: 14px; }
.score { margin: 0; position: relative; width: 112px; height: 112px; flex: none; }
.score svg { display: block; }
.ring-track { fill: none; stroke: var(--ring-track); stroke-width: 9; }
.ring-value { fill: none; stroke-width: 9; stroke-linecap: round; }
.ring-value.grade-good { stroke: var(--good); } .ring-value.grade-fair { stroke: var(--fair); } .ring-value.grade-poor { stroke: var(--poor); }
.score figcaption { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; }
.score-value { font-size: 30px; font-weight: 700; font-variant-numeric: tabular-nums; }
.score-unit { color: var(--muted); font-size: 13px; margin-left: 1px; padding-top: 10px; }
.table-wrap { overflow-x: auto; background: var(--surface); border: 1px solid var(--border); border-radius: 10px; }
.projects { width: 100%; border-collapse: collapse; font-size: 14px; }
.projects th, .projects td { text-align: left; vertical-align: top; padding: 10px 14px; border-bottom: 1px solid var(--border); }
.projects tbody tr:last-child td { border-bottom: 0; }
.projects th { color: var(--muted); font-weight: 600; font-size: 12.5px; }
.projects .num { text-align: right; white-space: nowrap; }
.projects code { color: var(--muted); font-size: 12.5px; }
/* Breaks after a slash or a hyphen, and the column widens before a name breaks. */
.projects .project-root { overflow-wrap: break-word; }
.projects .pill { margin: 0 4px 4px 0; }
.section-title { font-size: 13px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; color: var(--muted); margin: 36px 0 12px; }
.cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 12px; }
.card { display: flex; flex-direction: column; gap: 6px; padding: 16px; background: var(--surface); border: 1px solid var(--border); border-radius: 10px; text-decoration: none; transition: border-color 0.15s; }
.card:hover { border-color: var(--accent); }
.card strong { font-size: 15px; }
.card-summary { color: var(--muted); font-size: 13.5px; }
.pill, .chip { display: inline-block; width: fit-content; border-radius: 999px; font-size: 12px; font-weight: 600; padding: 2px 10px; }
.grade-good.pill { color: var(--good); background: var(--good-bg); } .grade-fair.pill { color: var(--fair); background: var(--fair-bg); }
.grade-poor.pill { color: var(--poor); background: var(--poor-bg); } .grade-info.pill { color: var(--info); background: var(--info-bg); }
.chip { flex: none; padding: 1px 8px; font-size: 11.5px; }
.sev-high { color: var(--poor); background: var(--poor-bg); } .sev-medium { color: var(--fair); background: var(--fair-bg); }
.sev-low, .sev-info { color: var(--info); background: var(--info-bg); }
.sev-good { color: var(--good); background: var(--good-bg); }
.steps { list-style: none; margin: 0; padding: 0; display: grid; gap: 10px; }
.step.before { margin-bottom: 10px; }
.step code.command { display: block; margin: 8px 0 0; padding: 6px 10px; border-radius: 6px; background: var(--code-bg); overflow-x: auto; white-space: nowrap; }
.requirements { display: flex; flex-wrap: wrap; gap: 6px; }
.req { font-size: 12.5px; padding: 2px 8px; border-radius: 999px; background: var(--info-bg); color: var(--info); }
.req-move { background: var(--fair-bg); color: var(--fair); }
.plan-items { margin: 8px 0 0; padding-left: 18px; color: var(--text); font-size: 14px; }
.plan-items li { margin: 6px 0; }
.plan-items p { margin: 2px 0 0; }
.plan-items .count { color: var(--muted); font-size: 13px; }
.priorities { margin: 0; padding: 0; list-style: none; display: grid; gap: 8px; counter-reset: priority; }
.priorities li { display: flex; gap: 10px; align-items: baseline; padding: 12px 16px; background: var(--surface); border: 1px solid var(--border); border-radius: 10px; }
.priorities .area { color: var(--muted); font-size: 13px; margin-left: 6px; white-space: nowrap; }
.check { margin-top: 40px; padding-top: 28px; border-top: 1px solid var(--border); }
.check-head { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.check-head h2 { margin: 0; font-size: 22px; letter-spacing: -0.005em; }
.check-summary { margin: 8px 0 16px; color: var(--muted); }
.metrics { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 10px; margin: 0 0 18px; }
.metric { padding: 12px 14px; background: var(--surface); border: 1px solid var(--border); border-radius: 10px; }
.metric dt { color: var(--muted); font-size: 12.5px; }
.metric dd { margin: 2px 0 0; font-size: 20px; font-weight: 650; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.metric dd.hint { font-size: 12.5px; font-weight: 400; color: var(--muted); }
.findings { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; }
.finding { min-width: 0; padding: 14px 16px; background: var(--surface); border: 1px solid var(--border); border-radius: 10px; break-inside: avoid; }
.finding-head { display: flex; gap: 10px; align-items: baseline; }
.finding-id { margin-left: auto; flex: none; font-size: 12px; color: var(--muted); text-decoration: none; }
.finding-id:hover { text-decoration: underline; }
.suppressed td { vertical-align: top; }
.finding p { margin: 6px 0 0; color: var(--muted); font-size: 14px; }
.files { margin: 8px 0 0; padding: 8px 12px; list-style: none; background: var(--code-bg); border-radius: 6px; color: var(--muted); overflow-x: auto; }
.files li { white-space: nowrap; line-height: 1.7; }
.files .more { font-family: inherit; font-style: italic; }
.files a { color: inherit; text-decoration: underline dotted; text-decoration-color: var(--border); text-underline-offset: 3px; }
.files a:hover { color: var(--text); text-decoration-style: solid; text-decoration-color: currentColor; }
.files-batch { margin: 0; padding: 0; list-style: none; }
@media (prefers-reduced-motion: no-preference) { html { scroll-behavior: smooth; } }
:target { scroll-margin-top: 20px; }
.toc { display: none; }
/* Contents (224) + gap (32) + report (960) = 1216, centred together; the report moves right to make room. */
@media (min-width: 1248px) {
  .toc {
    display: block; position: fixed; top: 24px; left: max(16px, calc((100vw - 1216px) / 2)); width: 224px;
    max-height: calc(100vh - 48px); overflow-y: auto; overscroll-behavior: contain;
    padding: 4px 4px 12px; font-size: 13.5px;
  }
  .toc ~ main { margin-left: max(272px, calc((100vw - 1216px) / 2 + 256px)); margin-right: auto; }
}
.toc-title { margin: 14px 8px 6px; color: var(--muted); font-size: 11.5px; font-weight: 650; letter-spacing: .06em; text-transform: uppercase; }
.toc ul { margin: 0; padding: 0; list-style: none; }
.toc a { display: flex; align-items: center; gap: 8px; padding: 5px 8px; border-radius: 6px; color: var(--muted); text-decoration: none; line-height: 1.35; }
.toc a:hover { color: var(--text); background: var(--surface); }
.toc a:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.toc .ov-glyph { font-size: 11px; }
@media print { .toc { display: none !important; } }
.files details > summary { display: inline-block; cursor: pointer; list-style: none; color: var(--accent); font-style: normal; text-decoration: underline; text-underline-offset: 2px; }
.files details > summary::-webkit-details-marker { display: none; }
.files details > summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: 4px; }
.files details[open] > summary { display: none; }
.files .more:has(> details) { font-style: normal; }
footer { margin-top: 48px; padding-top: 20px; border-top: 1px solid var(--border); color: var(--muted); font-size: 13px; }
footer p { margin: 4px 0; }
@media (max-width: 600px) {
  main { padding-top: 24px; }
  .masthead { flex-direction: column-reverse; align-items: flex-start; }
  h1 { font-size: 26px; }
  .priorities li, .finding-head { flex-direction: column; gap: 6px; }
  .priorities .area { margin-left: 0; }
}
@media print {
  /* Printing from a dark-mode browser must still give black on white. */
  :root {
    --bg: #fff; --surface: #fff; --text: #1b1d21; --muted: #5d636e; --border: #e3e3df; --code-bg: #f0f0ec;
    --good: #1f7a4d; --good-bg: #e3f3ea; --fair: #8a5a00; --fair-bg: #fbf0d9; --poor: #b42318; --poor-bg: #fde8e6; --info: #5d636e; --info-bg: #ececea;
    --accent: #3b5bdb; --ring-track: #e7e7e3; color-scheme: light;
  }
  main { padding: 0; max-width: none; }
  .card:hover { border-color: var(--border); }
  .check { break-before: auto; }
  .card, .metric, .priorities li, tr { break-inside: avoid; }
  .table-wrap { overflow: visible; }
  .check-head, .check-summary, .section-title { break-after: avoid; }
  .step code.command { white-space: normal; overflow: visible; }
}
`;
