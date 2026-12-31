#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { BASELINE_FILE, baselineDecreases, baselineIncreases, baselineMeasures, compareWithBaseline, createBaseline, measuresOf, readBaseline, serializeBaseline, type Baseline } from './baseline.js';
import { createAnalysisCache } from './cache.js';
import { CONFIG_FILE, isReportPath, loadConfig, mergeConfig, parseInlineConfig, type CheckupConfig } from './config.js';
import { BUNDLED_LATEST_ANGULAR_MAJOR, CHECK_IDS, fetchLatestAngularMajor, ProjectNotFoundError, runCheckup, SinceError, TOOL, UNCAPPED_EXAMPLES, UnknownCheckError } from './index.js';
import { planInit, type CiChoice, type InitPlan } from './init.js';
import { cloneRemote, describeCheckout, parseRemote, type RemoteRepository } from './remote.js';
import { renderHtml, type HtmlOptions } from './report/html.js';
import { detectEditor, EDITORS, isEditor, type Editor } from './report/editor.js';
import { loadReportCss } from './report/report-css.js';
import { isReportTemplate, REPORT_TEMPLATES, type ReportTemplate } from './report/template.js';
import { isOverviewVariant, OVERVIEW_VARIANTS, type OverviewVariant } from './report/overview.js';
import { renderCodeQuality } from './report/codequality.js';
import { renderComment } from './report/comment.js';
import { renderMarkdown } from './report/markdown.js';
import { notesTemplate } from './report/notes.js';
import { renderSarif } from './report/sarif.js';
import { renderTerminal } from './report/terminal.js';
import type { Grade, Report } from './types.js';
import { describeProgress, watchCheckup } from './watch.js';
import { renderSiteTerminal, type SiteReport } from './report/site.js';
import { collectHistory, HistoryUnavailableError, type HistoryReport } from './history.js';
import { readTrend, recordTrend, summarizeTrend, trendPoint } from './trend.js';
import { renderHistoryHtml, renderHistoryMarkdown, renderHistoryTerminal } from './report/history.js';
import { assessSite, probeSite } from './site.js';
import { serveMcp } from './mcp.js';
import { readFleetList, runFleet } from './fleet.js';
import { renderFleetForFile, renderFleetTerminal } from './report/fleet.js';
import { diffReports, readSavedReport } from './diff.js';
import { renderDiffForFile, renderDiffTerminal } from './report/diff.js';
import { renderBadgeJson, renderBadgeSvg } from './report/badge.js';
import { capExamples, isIssuesReport, renderIssuesCsv, renderIssuesMarkdown } from './report/issues.js';
import { RuleTimeoutError } from './rules.js';
import { runWizard, toJson } from './wizard.js';
import { createInterface } from 'node:readline/promises';

const HELP = `Usage: ng-checkup [path | repository] [options]
       ng-checkup init [path] [init options]
       ng-checkup baseline [path] [--force]
       ng-checkup url <address> [--json] [--offline]
       ng-checkup history [path] [--points <n>] [--report <file>] [--json]
       ng-checkup fleet <list> [--report <file>] [--online] [--json]
       ng-checkup diff <before.json> <after.json> [--report <file>] [--json]
       ng-checkup mcp

A one-minute modernization report for an Angular codebase. Reads the code,
never changes it, and sends nothing anywhere except package names and
versions: to the npm registry, to look up the latest Angular and compatible
releases, and to osv.dev, for known vulnerabilities (skip both with --offline).

Arguments:
  path                   Repository root (default: current directory)
  repository             Or a remote repository, cloned shallow into a temporary
                         folder and removed afterwards: github:owner/repo,
                         gitlab:owner/repo, a GitHub/GitLab URL, or any .git URL;
                         #<branch|tag|sha> picks a revision

Options:
  -r, --report <file>    Write the full report; format from the extension:
                         .html, .md, .json, .sarif (GitHub code scanning),
                         .codequality.json (GitLab merge request widget),
                         .comment.md (a short pull-request comment), .svg (a
                         README badge), badge.json (the badge for shields.io),
                         .issues.csv or .issues.md (a backlog, one item per
                         finding, with all its files). Repeatable.
      --json             Print the report as JSON to stdout instead of the summary
  -v, --verbose          Print every finding with its files
      --plan             Add an upgrade plan to the latest Angular, one major
                         at a time, with the migrations this code needs, and
                         the migration plan for AngularJS code
  -p, --project <name>   Analyse one project of an Angular CLI or Nx workspace.
                         Without it, a multi-project workspace also gets a
                         per-project table
      --client <name>    Write the HTML report as a client deliverable: a cover,
                         a management summary, what to act on and the roadmap,
                         with the full report as an appendix (implies --plan)
      --prepared-by <text>
                         Name on the cover (default: $NG_CHECKUP_PREPARED_BY)
      --notes <file.md>  Your recommendations, estimates and price, in Markdown,
                         placed after the roadmap. A missing file is created as
                         a template prefilled with the upgrade steps
      --history          Add the last twelve months from git to the client
                         report: the score and the measures that moved most
      --trend <file>     Compare with a trend file: the score, the initial
                         bundle and the measures over the last 30 days, in
                         every report (the CI integrations keep this file)
      --trend-record     Also add this run to the trend file (on the default
                         branch)
  -w, --watch            Re-run on every change and show how the score and the
                         measures moved since the watch started
      --fail-on <grade>  Exit with code 1 if any area is graded <grade> or worse
                         (poor or fair), or with regression if a measure is
                         worse than the baseline (for CI)
      --only <ids>       Report only these areas, comma-separated check ids
                         (security,testing); the rest stay out of the score
      --skip <ids>       Leave these areas out of the report and the score
      --max-examples <n> Example files listed per finding (default 5)
      --editor <name>    Where file links in the HTML report open: vscode,
                         cursor, windsurf, idea, webstorm, file (the system's
                         app, no line) or none. Default: $NG_CHECKUP_EDITOR,
                         else the editor whose terminal runs it, else vscode;
                         none on CI, where the paths are the runner's
      --overview <layout>
                         Layout of the HTML overview. radial (default), base
                         and tiles are tabs of one overview, and this picks
                         the one open first; ledger (one row per area),
                         columns (by grade) and changes (what moved since the
                         baseline first) stand alone
      --template <name>  Template of the HTML report: default, executive (the
                         first page for a manager, areas folded to one line) or
                         print (a document for PDF, contents and page numbers).
                         Same content in all of them; a client report is print
      --report-css <file.css>
                         Your colours and logo on the HTML report: a stylesheet
                         that sets --accent, --report-logo: url(logo.svg) and
                         the like. It and its images go into the report file
      --since <ref>      Keep only the findings in files changed since the merge
                         base of <ref> and HEAD (origin/main); grades, score
                         and baseline stay the whole repository's
      --staged           Keep only the findings in files staged for commit, for a
                         pre-commit hook; grades, score and baseline stay the
                         whole repository's
      --attribute-selectors
                         Also list directives, and components with an attribute
                         selector ([appTooltip], button[mat-button]), that no
                         template matches, and inputs and outputs no template
                         binds
      --offline          Nothing online: no npm registry, no osv.dev lookup
      --config <file>    Config file (default: ng-checkup.config.json in the root)
      --config-json <json>
                         Settings for this run only, with the keys of the config
                         file, laid over it: '{"rules":[{"id":"no-moment",
                         "forbidImport":"moment"}]}'. Rules are merged by id.
                         - reads the JSON from standard input
  -i, --interactive      Ask for every setting one at a time, rules included,
                         the config file's value as the default, and offer to
                         save the answers to the config file for the next runs
      --no-color         Plain output (also off when NO_COLOR is set or not a TTY)
  -h, --help             Show this help
      --version          Show the version

Init options (ng-checkup init):
      --ci <provider>    auto (default), github, gitlab, azure, bitbucket or none
      --dry-run          Show what would change without writing anything
      --force            Replace an existing "checkup" script

Baseline options (ng-checkup baseline):
                         Records the whole workspace and, in a workspace with
                         several projects, each project: --project runs then
                         compare with their own numbers
      --force            Accept measures that went up since the last baseline
      --config-json <json>
                         As for a checkup run, so a rule given there is recorded

Url (ng-checkup url <address>):
                         Which framework a public web app runs, from what a
                         browser downloads: AngularJS and Angular with their
                         versions, zone.js, React, Vue, Next.js, Nuxt. Reads
                         the page and up to 12 scripts of the same site
      --json             Print the result as JSON

History (ng-checkup history [path]):
                         How the score and the measures moved over the last
                         months: checks out one commit per month into a
                         temporary folder (the working tree is never touched),
                         runs the checkup offline on each, and ends with now.
                         Needs the full git history, not a shallow clone
      --points <n>       Months back (default 12)
  -r, --report <file>    Write it as .html (with charts), .md or .json
      --json             Print it as JSON

Fleet (ng-checkup fleet <list>):
                         One page across many repositories, worst first: the
                         list file names one local path (relative to it) or
                         github:owner/repo per line, # for comments
  -r, --report <file>    Write it as .html, .md or .json
      --online           Ask the npm registry and osv.dev for each (slower)
      --json             Print it as JSON

Diff (ng-checkup diff <before.json> <after.json>):
                         What changed between two reports saved with
                         --report x.json: score, grades, measures, new and
                         resolved findings. Runs nothing, reads only the files
  -r, --report <file>    Write it as .html, .md or .json
      --json             Print it as JSON

MCP server (ng-checkup mcp):
                         Serves the checkup to an editor agent over the Model
                         Context Protocol (stdio): tools checkup, findings
                         and upgrade_plan. Register it as the command
                         npx -y ng-checkup-cli mcp

Examples:
  npx ng-checkup-cli
  npx ng-checkup-cli ../my-app --report checkup.html
  npx ng-checkup-cli --plan --report plan.md
  npx ng-checkup-cli --watch
  npx ng-checkup-cli --project admin --report admin.html
  npx ng-checkup-cli github:angular/angular-cli --report checkup.html
  npx ng-checkup-cli --client "Acme GmbH" --notes acme.md --report acme.html
  npx ng-checkup-cli --fail-on poor --report checkup.md
  npx ng-checkup-cli init
  npx ng-checkup-cli baseline && npx ng-checkup-cli --fail-on regression
  npx ng-checkup-cli url https://app.example.com
  npx ng-checkup-cli history --report history.html
  npx ng-checkup-cli --since origin/main --report checkup.comment.md
  npx ng-checkup-cli fleet repos.txt --report fleet.html
  npx ng-checkup-cli diff before.json after.json --report diff.html`;

/** Grades in order of how bad they are, for `--fail-on`. */
const SEVERITY_ORDER: Grade[] = ['good', 'fair', 'poor'];

/** Parsed and validated arguments of a checkup run, before the config file is applied. */
export interface CliArguments {
  /** The local root; for a remote run, the repository argument until `main` has cloned it. */
  root: string;
  /** Set when the argument names a remote repository instead of a local path. */
  remote?: RemoteRepository;
  /** Reports named on the command line, resolved against the working directory. Empty when none. */
  reports: string[];
  json: boolean;
  verbose: boolean;
  failOn?: FailOn;
  /** Undefined when the flag was not given, so the config file can supply it. */
  maxExamples?: number;
  offline: boolean;
  plan: boolean;
  /** `--attribute-selectors`; false when not given, so the config can turn it on. */
  attributeSelectors: boolean;
  /** `--project`: one project of the workspace, by name. */
  project?: string;
  /** `--since <ref>`: narrow the findings to the files changed since the merge base with `ref`. */
  since?: string;
  /** `--staged`: narrow the findings to the files staged for commit. */
  staged?: boolean;
  /** `--only` and `--skip`, comma-separated check ids; undefined when not given, so the config can supply them. */
  only?: string[];
  skip?: string[];
  /** `--client`, `--prepared-by`, `--notes`: the client report. */
  client?: { name: string; preparedBy?: string; notes?: string };
  /** `--history`: add the last twelve months from git to the client report. */
  history?: boolean;
  /** `--trend <file>` and `--trend-record`: compare with a trend file, and add this run to it. */
  trend?: { path: string; record: boolean };
  /** `--editor`, or what `detectEditor` found: where the HTML report's file links open. */
  editor: Editor;
  /** `--overview`: the layout of the HTML overview. */
  overview: OverviewVariant;
  /** `--template` and `--report-css` (absolute); undefined when not given, so the config can supply them. */
  template?: ReportTemplate;
  reportCss?: string;
  watch: boolean;
  color: boolean;
  config?: string;
  /** `--config-json`: settings for this run, laid over the config file. */
  inlineConfig?: CheckupConfig;
  /** `--interactive`: ask for the settings before the run. */
  interactive?: boolean;
  /** The wizard's answers, which replace the config file for this run (see `runWizard`). */
  configOverride?: CheckupConfig;
}

/** Parsed arguments of `ng-checkup init`. */
export interface InitArguments {
  root: string;
  ci: CiChoice;
  dryRun: boolean;
  force: boolean;
}

/** What `--fail-on` accepts: a grade threshold, or `regression` against the baseline. */
export type FailOn = 'fair' | 'poor' | 'regression';

/** Parsed arguments of `ng-checkup baseline`. */
export interface BaselineArguments {
  root: string;
  force: boolean;
  config?: string;
  /** `--config-json`, as for a checkup run. */
  inlineConfig?: CheckupConfig;
}

/** What a run actually uses: the command line laid over the config file. */
export interface RunSettings {
  reports: string[];
  failOn?: FailOn;
  /** Absolute path of the baseline file, whether or not it exists. */
  baselinePath: string;
  maxExamples: number;
  offline: boolean;
  plan: boolean;
  attributeSelectors: boolean;
  ignore?: string[];
  ignoreDependencies?: string[];
  only?: string[];
  skip?: string[];
  rules?: CheckupConfig['rules'];
  /** Editor links, overview layout and template of the HTML report. */
  html: HtmlOptions;
  /** Absolute path of the report stylesheet, read by `withReportCss`. */
  reportCss?: string;
}

/**
 * Parses `argv` (without the node and script entries) of a checkup run.
 * Throws an `Error` whose message is meant for the user on anything invalid,
 * which `main` prints with the hint to `--help`. Returns `'help'` or
 * `'version'` for those two flags so `main` can print and exit before doing
 * any work.
 */
export function parseCliArguments(argv: string[], environment: NodeJS.ProcessEnv = process.env, isTty = Boolean(process.stdout.isTTY)): CliArguments | 'help' | 'version' {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      report: { type: 'string', short: 'r', multiple: true },
      json: { type: 'boolean' },
      verbose: { type: 'boolean', short: 'v' },
      'fail-on': { type: 'string' },
      'max-examples': { type: 'string' },
      offline: { type: 'boolean' },
      plan: { type: 'boolean' },
      'attribute-selectors': { type: 'boolean' },
      watch: { type: 'boolean', short: 'w' },
      project: { type: 'string', short: 'p' },
      since: { type: 'string' },
      staged: { type: 'boolean' },
      only: { type: 'string' },
      skip: { type: 'string' },
      client: { type: 'string' },
      'prepared-by': { type: 'string' },
      notes: { type: 'string' },
      history: { type: 'boolean' },
      trend: { type: 'string' },
      'trend-record': { type: 'boolean' },
      editor: { type: 'string' },
      overview: { type: 'string' },
      template: { type: 'string' },
      'report-css': { type: 'string' },
      config: { type: 'string' },
      'config-json': { type: 'string' },
      interactive: { type: 'boolean', short: 'i' },
      'no-color': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean' },
    },
  });
  if (values.help) return 'help';
  if (values.version) return 'version';
  const remote = positionals.length === 1 ? parseRemote(positionals[0]!) : undefined;
  const root = remote ? positionals[0]! : parseRoot(positionals);
  if (remote && values.watch) throw new Error('--watch needs a local checkout; clone the repository and run it there');
  if (values.interactive && values['config-json'] !== undefined) throw new Error('--interactive asks for the settings that --config-json gives; use one of them');
  if (values.interactive && remote) throw new Error('--interactive saves its answers into the project, which a temporary clone of a remote repository is not; run it in a local checkout');
  if (remote && values.offline) throw new Error('a remote repository has to be cloned, which needs the network, so it cannot be combined with --offline');

  const reports = (values.report ?? []).map((report) => resolve(report));
  for (const report of reports) assertReportFormat(report);

  const failOn = values['fail-on'];
  if (failOn !== undefined && failOn !== 'fair' && failOn !== 'poor' && failOn !== 'regression') throw new Error(`--fail-on takes poor, fair or regression, got ${failOn}`);

  if (values.watch && values.json) throw new Error('--watch prints a live summary, so it cannot be combined with --json');
  if (values.watch && failOn !== undefined) throw new Error('--watch never exits on its own, so --fail-on has nothing to fail; use it in a normal run');

  if ((values.notes !== undefined || values['prepared-by'] !== undefined) && values.client === undefined) throw new Error('--notes and --prepared-by belong to a client report; add --client "<name>"');
  if (values.client !== undefined && values.client.trim() === '') throw new Error('--client needs the client name');
  if (values.history && values.client === undefined) throw new Error('--history adds the history to a client report; add --client "<name>", or run ng-checkup history for the history alone');
  if (values['trend-record'] && values.trend === undefined) throw new Error('--trend-record adds this run to a trend file; name it with --trend <file.json>');
  if (values.history && remote) throw new Error('--history reads the git history, which the shallow clone of a remote repository does not have; clone it in full and run it there');
  const preparedBy = values['prepared-by'] ?? environment['NG_CHECKUP_PREPARED_BY'];

  const editor = values.editor?.trim().toLowerCase();
  if (editor !== undefined && !isEditor(editor)) throw new Error(`--editor takes ${EDITORS.join(', ')}, got ${values.editor}`);
  const overview = values.overview?.trim().toLowerCase();
  if (overview !== undefined && !isOverviewVariant(overview)) throw new Error(`--overview takes ${OVERVIEW_VARIANTS.join(', ')}, got ${values.overview}`);

  const template = values.template?.trim().toLowerCase();
  if (template !== undefined && !isReportTemplate(template)) throw new Error(`--template takes ${REPORT_TEMPLATES.join(', ')}, got ${values.template}`);
  if (template !== undefined && template !== 'print' && values.client !== undefined) throw new Error('a client report is the print template with a cover, so --client cannot be combined with another --template');

  let maxExamples: number | undefined;
  if (values['max-examples'] !== undefined) {
    maxExamples = Number(values['max-examples']);
    if (!Number.isInteger(maxExamples) || maxExamples < 0) throw new Error(`--max-examples takes a whole number, got ${values['max-examples']}`);
  }

  return {
    root,
    ...(remote ? { remote } : {}),
    reports,
    json: values.json ?? false,
    verbose: values.verbose ?? false,
    failOn,
    maxExamples,
    offline: values.offline ?? false,
    // The roadmap is the core of a client report.
    plan: (values.plan ?? false) || values.client !== undefined,
    attributeSelectors: values['attribute-selectors'] ?? false,
    project: values.project,
    ...(values.since !== undefined ? { since: values.since } : {}),
    ...(values.staged ? { staged: true } : {}),
    ...(values.only !== undefined ? { only: idList(values.only) } : {}),
    ...(values.skip !== undefined ? { skip: idList(values.skip) } : {}),
    ...(values.client !== undefined ? { client: { name: values.client.trim(), ...(preparedBy ? { preparedBy } : {}), ...(values.notes !== undefined ? { notes: resolve(values.notes) } : {}) } } : {}),
    ...(values.history ? { history: true } : {}),
    ...(values.trend !== undefined ? { trend: { path: resolve(values.trend), record: values['trend-record'] ?? false } } : {}),
    editor: (editor as Editor | undefined) ?? detectEditor(environment),
    overview: (overview as OverviewVariant | undefined) ?? 'radial',
    ...(template !== undefined ? { template } : {}),
    ...(values['report-css'] !== undefined ? { reportCss: resolve(values['report-css']) } : {}),
    watch: values.watch ?? false,
    color: !values['no-color'] && environment['NO_COLOR'] === undefined && isTty,
    config: values.config,
    ...(values['config-json'] !== undefined ? { inlineConfig: readInlineConfig(values['config-json']) } : {}),
    ...(values.interactive ? { interactive: true } : {}),
  };
}

/** Parses the arguments after `init`. Same error contract as `parseCliArguments`. */
export function parseInitArguments(argv: string[]): InitArguments | 'help' {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      ci: { type: 'string' },
      'dry-run': { type: 'boolean' },
      force: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) return 'help';
  const ci = values.ci ?? 'auto';
  if (!['auto', 'github', 'gitlab', 'azure', 'bitbucket', 'none'].includes(ci)) throw new Error(`--ci takes auto, github, gitlab, azure, bitbucket or none, got ${ci}`);
  return { root: parseRoot(positionals), ci: ci as CiChoice, dryRun: values['dry-run'] ?? false, force: values.force ?? false };
}

/**
 * Lays the command line over the config file: every flag that was given
 * wins, the config fills the rest, and the built-in defaults come last.
 * Config reports resolve against the config file's directory, command-line
 * ones were already resolved against the working directory, which is what a
 * user typing a path expects.
 */
export function resolveSettings(args: CliArguments, config: CheckupConfig, configDirectory: string): RunSettings {
  const reportCss = args.reportCss ?? (config.reportCss ? resolve(configDirectory, config.reportCss) : undefined);
  return {
    reports: args.reports.length > 0 ? args.reports : (config.reports ?? []).map((report) => resolve(configDirectory, report)),
    failOn: args.failOn ?? config.failOn,
    maxExamples: args.maxExamples ?? config.maxExamples ?? 5,
    offline: args.offline || (config.offline ?? false),
    plan: args.plan || (config.plan ?? false),
    attributeSelectors: args.attributeSelectors || (config.attributeSelectors ?? false),
    ignore: config.ignore,
    ...(config.ignoreDependencies ? { ignoreDependencies: config.ignoreDependencies } : {}),
    only: args.only ?? config.only,
    skip: args.skip ?? config.skip,
    ...(config.rules ? { rules: config.rules } : {}),
    baselinePath: config.baseline ? resolve(configDirectory, config.baseline) : join(args.root, BASELINE_FILE),
    html: { editor: args.editor, overview: args.overview, examples: args.maxExamples ?? config.maxExamples ?? 5, template: args.template ?? config.template ?? 'default' },
    ...(reportCss ? { reportCss } : {}),
  };
}

/** The settings with the report stylesheet read into them, so a missing or impossible one stops the run before the analysis. */
function withReportCss(settings: RunSettings): RunSettings {
  return settings.reportCss ? { ...settings, html: { ...settings.html, css: loadReportCss(settings.reportCss) } } : settings;
}

/** Parses the arguments after `baseline`. */
export function parseBaselineArguments(argv: string[]): BaselineArguments | 'help' {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { force: { type: 'boolean' }, config: { type: 'string' }, 'config-json': { type: 'string' }, help: { type: 'boolean', short: 'h' } },
  });
  if (values.help) return 'help';
  return { root: parseRoot(positionals), force: values.force ?? false, config: values.config, ...(values['config-json'] !== undefined ? { inlineConfig: readInlineConfig(values['config-json']) } : {}) };
}

/**
 * `--config-json`: the JSON itself, or `-` for standard input. Paths in it
 * (`reports`, `baseline`) resolve against the working directory, as the
 * paths typed on the command line do; the file's resolve against the file.
 */
function readInlineConfig(value: string): CheckupConfig {
  let text = value;
  if (value === '-') {
    if (process.stdin.isTTY) process.stderr.write('Paste the settings as JSON, then press Ctrl+D:\n');
    text = readFileSync(0, 'utf8');
  }
  const config = parseInlineConfig(text);
  return {
    ...config,
    ...(config.reports ? { reports: config.reports.map((report) => resolve(report)) } : {}),
    ...(config.baseline ? { baseline: resolve(config.baseline) } : {}),
    ...(config.reportCss ? { reportCss: resolve(config.reportCss) } : {}),
  };
}

/** The config file with `--config-json` laid over it, or the wizard's answers in its place. */
function loadRunConfig(root: string, path: string | undefined, inline: CheckupConfig | undefined, override?: CheckupConfig): { config: CheckupConfig; directory: string } {
  if (override) return { config: override, directory: path ? resolve(path, '..') : root };
  const { config, directory } = loadConfig(root, path);
  return { config: mergeConfig(config, inline), directory };
}

/** A path as a person reads it: relative to the working directory when it is below it, absolute otherwise. */
function displayPath(path: string): string {
  const shown = relative(process.cwd(), path);
  return shown && !shown.startsWith('..') && !isAbsolute(shown) ? shown : path;
}

/**
 * `--interactive`: the wizard on the terminal, its questions on stderr so
 * `--json` keeps stdout to itself. On "save" it writes the config file,
 * keeping a `$schema` the file had.
 *
 * @returns The answers, which replace the config file for this run.
 */
async function interactiveConfig(parsed: CliArguments): Promise<CheckupConfig> {
  if (!process.stdin.isTTY) throw new Error('--interactive asks questions, which needs a terminal; in a script, give the settings with --config-json');
  const path = parsed.config ? resolve(parsed.config) : join(parsed.root, CONFIG_FILE);
  const { config } = loadConfig(parsed.root, parsed.config);
  const prompt = createInterface({ input: process.stdin, output: process.stderr });
  let result;
  try {
    result = await runWizard(config, CHECK_IDS, (question) => prompt.question(question), (line) => process.stderr.write(`${line}\n`), displayPath(path));
  } finally {
    prompt.close();
  }
  if (result.save) {
    const schema = existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>)['$schema'] : undefined;
    writeFileSync(path, `${JSON.stringify({ ...(schema !== undefined ? { $schema: schema } : {}), ...toJson(result.config) }, null, 2)}\n`);
    process.stderr.write(`Saved to ${path}.\n\n`);
  } else {
    process.stderr.write('Not saved: these settings apply to this run only.\n\n');
  }
  return result.config;
}

/** `security, testing` → `['security', 'testing']`: comma-separated ids, spaces and empty entries dropped. */
function idList(value: string): string[] {
  return value.split(',').map((id) => id.trim()).filter(Boolean);
}

/** The single optional path argument, checked to be a directory. */
function parseRoot(positionals: string[]): string {
  if (positionals.length > 1) throw new Error(`Expected one path, got ${positionals.length}: ${positionals.join(' ')}`);
  const root = resolve(positionals[0] ?? '.');
  if (!existsSync(root) || !statSync(root).isDirectory()) throw new Error(`Not a directory: ${root}`);
  return root;
}

/** Rejects a report path whose extension names no format. */
function assertReportFormat(path: string): void {
  if (!isReportPath(path)) throw new Error(`Unknown report format for ${path}: use .html, .md, .json, .sarif, .svg or .issues.csv`);
}

/** Renders a report in the format its file extension names. */
export function renderForFile(report: Report, path: string, html: HtmlOptions = {}): string {
  const extension = extname(path).toLowerCase();
  if (path.toLowerCase().endsWith('.issues.csv')) return renderIssuesCsv(report);
  if (path.toLowerCase().endsWith('.issues.md')) return renderIssuesMarkdown(report);
  if (path.toLowerCase().endsWith('.comment.md')) return renderComment(report);
  if (path.toLowerCase().endsWith('.codequality.json')) return renderCodeQuality(report);
  if (extension === '.svg') return renderBadgeSvg(report);
  if (/(^|[\\/.])badge\.json$/i.test(path)) return renderBadgeJson(report);
  if (extension === '.json') return `${JSON.stringify(report, null, 2)}\n`;
  if (extension === '.md') return renderMarkdown(report);
  if (extension === '.sarif') return renderSarif(report);
  return renderHtml(report, html);
}

/**
 * True when some area is graded `failOn` or worse, or, for `regression`,
 * when the report's baseline comparison holds a regression. `info` never
 * fails a run: it means the area could not be measured, not that it is bad.
 */
export function shouldFail(report: Report, failOn: FailOn | undefined): boolean {
  if (!failOn) return false;
  if (failOn === 'regression') return (report.baseline?.regressions.length ?? 0) > 0;
  const threshold = SEVERITY_ORDER.indexOf(failOn);
  return report.checks.some((check) => check.grade !== 'info' && SEVERITY_ORDER.indexOf(check.grade) >= threshold);
}

/**
 * Runs `ng-checkup init`: plans against the real file system, then writes
 * the changes unless `dryRun`. Returns the plan so the caller can print it.
 */
export async function runInit(args: InitArguments): Promise<InitPlan> {
  // The first baseline is today's code, measured offline: no measure depends
  // on the registry. Skipped when one exists, which the planner keeps anyway.
  const baselinePath = join(args.root, BASELINE_FILE);
  const baseline = existsSync(baselinePath) ? undefined : serializeBaseline(createBaseline(await runCheckup(args.root, { offline: true })));
  const plan = planInit(
    {
      read: (path) => {
        const absolute = join(args.root, path);
        return existsSync(absolute) && statSync(absolute).isFile() ? readFileSync(absolute, 'utf8') : undefined;
      },
      exists: (path) => existsSync(join(args.root, path)),
    },
    { ci: args.ci, force: args.force, version: TOOL.version, baseline },
  );
  if (!args.dryRun) {
    for (const change of plan.changes) {
      const target = join(args.root, change.path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, change.content);
    }
  }
  return plan;
}

/** The text `ng-checkup init` prints: what changed, what was left alone, what to run next. */
export function describeInitPlan(plan: InitPlan, dryRun: boolean): string {
  const lines: string[] = [];
  if (plan.changes.length === 0) {
    lines.push('Nothing to set up: ng-checkup is already configured here.');
  } else {
    lines.push(dryRun ? 'ng-checkup init would make these changes (dry run, nothing written):' : 'ng-checkup is set up:');
    for (const change of plan.changes) lines.push(`  ${change.action === 'create' ? 'create' : 'update'}  ${change.path.padEnd(36)} ${change.summary}`);
  }
  for (const note of plan.notes) lines.push('', note);
  if (!dryRun) {
    lines.push('', 'Next:');
    plan.nextSteps.forEach((step, index) => lines.push(`  ${index + 1}. ${step}`));
  }
  return lines.join('\n');
}

/** Entry point. Exit codes: 0 done, 1 `--fail-on` tripped, 2 usage or runtime error. */
async function main(argv: string[]): Promise<number> {
  if (argv[0] === 'init') return mainInit(argv.slice(1));
  if (argv[0] === 'baseline') return mainBaseline(argv.slice(1));
  if (argv[0] === 'url') return mainUrl(argv.slice(1));
  if (argv[0] === 'history') return mainHistory(argv.slice(1));
  if (argv[0] === 'fleet') return mainFleet(argv.slice(1));
  if (argv[0] === 'diff') return mainDiff(argv.slice(1));
  if (argv[0] === 'mcp') {
    // A Model Context Protocol server on stdin/stdout until the client closes it (see `serveMcp`).
    await serveMcp(process.stdin, process.stdout);
    return 0;
  }

  let parsed: ReturnType<typeof parseCliArguments>;
  try {
    parsed = parseCliArguments(argv);
    if (parsed === 'help' || parsed === 'version') {
      process.stdout.write(`${parsed === 'help' ? HELP : TOOL.version}\n`);
      return 0;
    }
  } catch (error) {
    return usageError(error);
  }
  if (parsed.interactive) {
    try {
      parsed.configOverride = await interactiveConfig(parsed);
    } catch (error) {
      return usageError(error);
    }
  }
  if (!parsed.remote) return mainCheckup(parsed);

  let clone: ReturnType<typeof cloneRemote>;
  try {
    process.stderr.write(`Cloning ${parsed.remote.label}${parsed.remote.ref ? ` at ${parsed.remote.ref}` : ''} (shallow)...\n`);
    clone = cloneRemote(parsed.remote);
  } catch (error) {
    return usageError(error);
  }
  try {
    return await mainCheckup({ ...parsed, root: clone.directory }, `${parsed.remote.label} @ ${clone.commit.slice(0, 7)}`);
  } finally {
    clone.remove();
  }
}

/**
 * The baseline a run compares with, or undefined when there is nothing to
 * compare: no file, or a `--project` run of a project the file has no entry
 * for. Comparing such a run with the workspace's numbers would show every
 * other project's code as an improvement, so it is not compared at all.
 */
function applicableBaseline(baseline: Baseline | undefined, project: string | undefined): Baseline | undefined {
  return baseline && baselineMeasures(baseline, project) ? baseline : undefined;
}

/** Why `--fail-on regression` has nothing to compare with, and the command that fixes it. */
function missingBaselineMessage(path: string, project: string | undefined): string {
  if (project !== undefined && existsSync(path)) {
    return `--fail-on regression --project ${project} needs that project's numbers in the baseline, and ${path} has none for it (written before ng-checkup 1.5.0, or before the project existed). Record them with: ng-checkup baseline`;
  }
  return `--fail-on regression needs a baseline, and there is none at ${path}. Create it with: ng-checkup baseline`;
}

/**
 * One checkup run on a local root. `rootLabel` replaces the absolute root in
 * the report for a remote run, whose temporary folder means nothing to a
 * reader and is gone by the time they read it.
 */
async function mainCheckup(parsed: CliArguments, rootLabel?: string): Promise<number> {
  let settings: RunSettings;
  let baseline: ReturnType<typeof readBaseline>;
  try {
    const { config, directory } = loadRunConfig(parsed.root, parsed.config, parsed.inlineConfig, parsed.configOverride);
    // A remote repository's own config may name report files; they would be
    // written into the temporary clone and deleted with it. A stylesheet it
    // names is someone else's and embeds files by path, so it stays out too.
    settings = withReportCss(resolveSettings(parsed, rootLabel ? { ...config, reports: undefined, reportCss: undefined } : config, directory));
    baseline = applicableBaseline(readBaseline(settings.baselinePath), parsed.project);
    if (settings.failOn === 'regression' && !baseline) throw new Error(missingBaselineMessage(settings.baselinePath, parsed.project));
  } catch (error) {
    return usageError(error);
  }

  if (parsed.watch) return mainWatch(parsed, settings);

  let report: Report;
  let full: Report;
  try {
    full = await runCheckup(parsed.root, { offline: settings.offline, maxExamples: examplesToCollect(settings), ignore: analysisIgnores(parsed.root, settings), plan: settings.plan, attributeSelectors: settings.attributeSelectors, project: parsed.project, only: settings.only, skip: settings.skip, since: parsed.since, ...(parsed.staged ? { staged: true } : {}), ...(settings.rules ? { rules: settings.rules } : {}), ...(settings.ignoreDependencies ? { ignoreDependencies: settings.ignoreDependencies } : {}) });
  } catch (error) {
    if (error instanceof ProjectNotFoundError || error instanceof UnknownCheckError || error instanceof SinceError || error instanceof RuleTimeoutError) return usageError(error);
    throw error;
  }
  report = capExamples(full, settings.maxExamples);
  if (baseline) report.baseline = compareWithBaseline(report, baseline, settings.baselinePath, parsed.project);
  if (rootLabel) report.root = rootLabel;
  // A client report goes to someone else: no absolute path of this machine in it.
  else if (parsed.client) report.root = describeCheckout(parsed.root);
  let notesMessage: string | undefined;
  if (parsed.client) {
    const { notes: notesPath, ...client } = parsed.client;
    let notes: string | undefined;
    if (notesPath && existsSync(notesPath)) {
      notes = readFileSync(notesPath, 'utf8');
    } else if (notesPath) {
      mkdirSync(dirname(notesPath), { recursive: true });
      writeFileSync(notesPath, notesTemplate({ ...report, client }));
      notesMessage = `Notes template written to ${notesPath}: add your summary, estimates and price, then run the same command again.`;
    }
    report.client = { ...client, ...(notes !== undefined ? { notes } : {}) };
    if (!settings.reports.some((target) => /\.html?$/i.test(target))) notesMessage = [notesMessage, 'The client report is an HTML page: add --report <file>.html to write it.'].filter(Boolean).join('\n');
  }
  if (parsed.history) {
    // History is a section of the report, not its reason: a repository without usable git history still gets the rest.
    try {
      const progress = Boolean(process.stderr.isTTY);
      report.history = await collectHistory(parsed.root, {
        points: 12,
        ignore: analysisIgnores(parsed.root, settings),
        only: settings.only,
        skip: settings.skip,
        ...(settings.ignoreDependencies ? { ignoreDependencies: settings.ignoreDependencies } : {}),
        onProgress: (done, total, label) => {
          if (progress) process.stderr.write(`\r\u001b[2KHistory ${done + 1}/${total}: ${label}`);
        },
      });
      if (progress) process.stderr.write('\r\u001b[2K');
    } catch (error) {
      if (!(error instanceof HistoryUnavailableError)) throw error;
      notesMessage = [notesMessage, `No history in the report: ${error.message}.`].filter(Boolean).join('\n');
    }
  }
  if (parsed.trend) {
    const points = readTrend(parsed.trend.path);
    const point = trendPoint(report, commitOf(parsed.root));
    const labels = Object.fromEntries([...measuresOf(report)].map(([key, measure]) => [key, measure.label]));
    const summary = summarizeTrend(points, point, labels);
    if (summary) report.trend = summary;
    if (parsed.trend.record) recordTrend(parsed.trend.path, points, point);
  }
  writeReports(report, settings.reports, full, settings.html);

  if (parsed.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write(`${renderTerminal(report, { color: parsed.color, verbose: parsed.verbose })}\n`);
    for (const target of settings.reports) process.stdout.write(`Report written to ${target}\n`);
    if (notesMessage) process.stdout.write(`${notesMessage}\n`);
  }
  return shouldFail(report, settings.failOn) ? 1 : 0;
}

/**
 * The config's `ignore` patterns plus every report file inside the
 * repository. Without the second part an HTML report written to the root is
 * read back on the next run as an Angular template, and its own text (which
 * quotes `$any()` and the like) shows up as findings.
 */
export function analysisIgnores(root: string, settings: Pick<RunSettings, 'ignore' | 'reports'>): string[] | undefined {
  const reports = settings.reports.map((report) => relative(root, report).split('\\').join('/')).filter((path) => path !== '' && !path.startsWith('..') && !isAbsolute(path));
  const patterns = [...(settings.ignore ?? []), ...reports];
  return patterns.length > 0 ? patterns : undefined;
}

/** How many example files a run collects: all of them when a backlog export needs them, and `capExamples` cuts them again for every other report. */
function examplesToCollect(settings: Pick<RunSettings, 'maxExamples' | 'reports'>): number {
  // The HTML report keeps every file too, folded behind "and N more" past the examples.
  return settings.reports.some((report) => isIssuesReport(report) || /\.html?$/i.test(report)) ? UNCAPPED_EXAMPLES : settings.maxExamples;
}

/** Writes `report` to every target, in the format its extension names; a backlog export gets `full`, which has every file. */
function writeReports(report: Report, targets: string[], full: Report, html: HtmlOptions): void {
  for (const target of targets) {
    mkdirSync(dirname(target), { recursive: true });
    // The HTML report takes the capped report's extras (baseline, client, trend) with every file of `full`.
    const source = isIssuesReport(target) ? full : /\.html?$/i.test(target) ? { ...report, checks: full.checks } : report;
    writeFileSync(target, renderForFile(source, target, html));
  }
}

/**
 * `ng-checkup --watch`: re-runs on every relevant change until Ctrl+C.
 *
 * Every run re-reads the config and the baseline, so `ng-checkup baseline`
 * in another terminal shows up at the next save. Parsing, the deprecation
 * index and the registry lookups are cached between runs (`AnalysisCache`),
 * so a save re-parses only the changed files and never hits the network
 * again unless `package.json` or a lockfile changed. The screen is cleared
 * only on a terminal; piped output gets one report after another. The report
 * files of the first run's settings are ignored by the watcher, otherwise
 * writing them would trigger the next run.
 */
async function mainWatch(parsed: CliArguments, initial: RunSettings): Promise<number> {
  const cache = createAnalysisCache();
  const clear = process.stdout.isTTY ? '\u001b[2J\u001b[3J\u001b[H' : '';
  let first: Report | undefined;
  const stop = watchCheckup({
    root: parsed.root,
    ignorePaths: initial.reports,
    run: async () => {
      const { config, directory } = loadRunConfig(parsed.root, parsed.config, parsed.inlineConfig, parsed.configOverride);
      const settings = withReportCss(resolveSettings(parsed, config, directory));
      const full = await runCheckup(parsed.root, { offline: settings.offline, maxExamples: examplesToCollect(settings), ignore: analysisIgnores(parsed.root, settings), plan: settings.plan, attributeSelectors: settings.attributeSelectors, project: parsed.project, only: settings.only, skip: settings.skip, since: parsed.since, ...(parsed.staged ? { staged: true } : {}), cache, ...(settings.rules ? { rules: settings.rules } : {}), ...(settings.ignoreDependencies ? { ignoreDependencies: settings.ignoreDependencies } : {}) });
      const report = capExamples(full, settings.maxExamples);
      const baseline = applicableBaseline(readBaseline(settings.baselinePath), parsed.project);
      if (baseline) report.baseline = compareWithBaseline(report, baseline, settings.baselinePath, parsed.project);
      writeReports(report, settings.reports, full, settings.html);
      first ??= report;
      const time = new Date().toLocaleTimeString();
      process.stdout.write(
        `${clear}${renderTerminal(report, { color: parsed.color, verbose: parsed.verbose })}\n\n${describeProgress(first, report, parsed.color)}\nWatching ${parsed.root} for changes, last run ${time}. Ctrl+C to stop.\n`,
      );
    },
    onError: (error) => process.stderr.write(`ng-checkup: ${error instanceof Error ? error.message : String(error)}\nStill watching.\n`),
  });
  await new Promise<void>((done) => process.once('SIGINT', () => done()));
  await stop();
  return 0;
}

/** `ng-checkup init`. */
async function mainInit(argv: string[]): Promise<number> {
  try {
    const parsed = parseInitArguments(argv);
    if (parsed === 'help') {
      process.stdout.write(`${HELP}\n`);
      return 0;
    }
    const plan = await runInit(parsed);
    process.stdout.write(`${describeInitPlan(plan, parsed.dryRun)}\n`);
    return 0;
  } catch (error) {
    return usageError(error);
  }
}

/**
 * `ng-checkup baseline`: records the current measures. Updating may only
 * lower numbers; a measure that went up is refused unless `--force`, so a
 * regression cannot be waved through by re-running the command.
 */
async function mainBaseline(argv: string[]): Promise<number> {
  try {
    const parsed = parseBaselineArguments(argv);
    if (parsed === 'help') {
      process.stdout.write(`${HELP}\n`);
      return 0;
    }
    const written = await writeBaseline(parsed);
    process.stdout.write(`${written}\n`);
    return 0;
  } catch (error) {
    return usageError(error);
  }
}

/**
 * Runs the analysis and writes the baseline. Returns the message to print.
 * Offline on purpose: no measure depends on the latest Angular version.
 *
 * @throws When a measure went up and `force` is not set, listing each one.
 */
export async function writeBaseline(args: BaselineArguments): Promise<string> {
  const { config, directory } = loadRunConfig(args.root, args.config, args.inlineConfig);
  const path = config.baseline ? resolve(directory, config.baseline) : join(args.root, BASELINE_FILE);
  const previous = readBaseline(path);
  const report = await runCheckup(args.root, { offline: true, ignore: config.ignore, only: config.only, skip: config.skip, attributeSelectors: config.attributeSelectors ?? false, ...(config.rules ? { rules: config.rules } : {}), ...(config.ignoreDependencies ? { ignoreDependencies: config.ignoreDependencies } : {}) });
  const next = createBaseline(report);
  const increases = baselineIncreases(previous, next);
  if (increases.length > 0 && !args.force) {
    throw new Error(`these measures went up since the last baseline, which only ever goes down:\n${increases.map((entry) => `  ${entry.key}: ${entry.before} -> ${entry.after}`).join('\n')}\nFix them, or accept the new numbers with: ng-checkup baseline --force`);
  }
  writeFileSync(path, serializeBaseline(next));
  const projectCount = Object.keys(next.projects ?? {}).length;
  const lines = [`Baseline ${previous ? 'updated' : 'written'}: ${path} (${Object.keys(next.measures).length} measures${projectCount > 0 ? `, ${projectCount} projects` : ''})`];
  for (const entry of baselineDecreases(previous, next)) lines.push(`  lowered ${entry.key}: ${entry.before} -> ${entry.after}`);
  if (increases.length > 0) for (const entry of increases) lines.push(`  raised (--force) ${entry.key}: ${entry.before} -> ${entry.after}`);
  if (!previous) lines.push('Commit it, then run ng-checkup --fail-on regression in CI: it fails only when a number gets worse.');
  return lines.join('\n');
}

/** Parsed arguments of `ng-checkup url`. */
export interface UrlArguments {
  address: string;
  json: boolean;
  offline: boolean;
  color: boolean;
}

/** Parses the arguments after `url`: one address, `--json`, `--offline`, `--no-color`. */
export function parseUrlArguments(argv: string[], environment: NodeJS.ProcessEnv = process.env, isTty = Boolean(process.stdout.isTTY)): UrlArguments | 'help' {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { json: { type: 'boolean' }, offline: { type: 'boolean' }, 'no-color': { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
  });
  if (values.help) return 'help';
  if (positionals.length !== 1) throw new Error(`ng-checkup url takes one address, got ${positionals.length}`);
  return { address: positionals[0]!, json: values.json ?? false, offline: values.offline ?? false, color: !values['no-color'] && environment['NO_COLOR'] === undefined && isTty };
}

/**
 * `ng-checkup url <address>`: probes the site (see `probeSite`) and prints
 * what runs there. Exit code 2 when the page cannot be loaded; a site with
 * no recognisable framework is a result, not an error.
 */
async function mainUrl(argv: string[]): Promise<number> {
  let parsed: UrlArguments | 'help';
  try {
    parsed = parseUrlArguments(argv);
  } catch (error) {
    return usageError(error);
  }
  if (parsed === 'help') {
    process.stdout.write(`${HELP}\n`);
    return 0;
  }
  try {
    const latestAngular: SiteReport['latestAngular'] = parsed.offline ? { major: BUNDLED_LATEST_ANGULAR_MAJOR, source: 'bundled' } : await fetchLatestAngularMajor();
    const probe = await probeSite(parsed.address);
    const report: SiteReport = { tool: TOOL, generatedAt: new Date().toISOString(), probe, latestAngular, findings: assessSite(probe, latestAngular.major) };
    process.stdout.write(parsed.json ? `${JSON.stringify(report, null, 2)}\n` : `${renderSiteTerminal(report, { color: parsed.color })}\n`);
    return 0;
  } catch (error) {
    return usageError(error);
  }
}

/** Parsed arguments of `ng-checkup history`. */
export interface HistoryArguments {
  root: string;
  /** Months back; one point per month, plus the working tree. */
  points: number;
  /** Resolved against the working directory; .html, .md or .json. Empty when none. */
  reports: string[];
  json: boolean;
  color: boolean;
  config?: string;
}

/** Parses the arguments after `history`. Throws a user-facing `Error` on anything invalid. */
export function parseHistoryArguments(argv: string[], environment: NodeJS.ProcessEnv = process.env, isTty = Boolean(process.stdout.isTTY)): HistoryArguments | 'help' {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      points: { type: 'string' },
      report: { type: 'string', short: 'r', multiple: true },
      json: { type: 'boolean' },
      config: { type: 'string' },
      'no-color': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) return 'help';
  const points = values.points === undefined ? 12 : Number(values.points);
  // More than five years of monthly checkouts is a long wait for a chart nobody reads that far back.
  if (!Number.isInteger(points) || points < 1 || points > 60) throw new Error(`--points takes a whole number from 1 to 60, got ${values.points}`);
  const reports = (values.report ?? []).map((path) => resolve(path));
  for (const path of reports) if (!['.html', '.md', '.json'].includes(extname(path).toLowerCase())) throw new Error(`Unknown history format for ${path}: use .html, .md or .json`);
  return { root: parseRoot(positionals), points, reports, json: values.json ?? false, color: !values['no-color'] && environment['NO_COLOR'] === undefined && isTty, config: values.config };
}

/** Renders a history in the format its file extension names. */
export function renderHistoryForFile(report: HistoryReport, path: string): string {
  const extension = extname(path).toLowerCase();
  if (extension === '.json') return `${JSON.stringify(report, null, 2)}\n`;
  if (extension === '.md') return renderHistoryMarkdown(report);
  return renderHistoryHtml(report);
}

/**
 * `ng-checkup history [path]`: collects the history (see `collectHistory`)
 * with a progress line on stderr, prints it and writes the reports. The
 * config file's `ignore`, `only` and `skip` apply, so the score is the one a
 * normal run shows. Exit code 2 outside git or in a shallow clone.
 */
async function mainHistory(argv: string[]): Promise<number> {
  let parsed: HistoryArguments | 'help';
  try {
    parsed = parseHistoryArguments(argv);
  } catch (error) {
    return usageError(error);
  }
  if (parsed === 'help') {
    process.stdout.write(`${HELP}\n`);
    return 0;
  }
  try {
    const { config } = loadConfig(parsed.root, parsed.config);
    const progress = Boolean(process.stderr.isTTY);
    const report = await collectHistory(parsed.root, {
      points: parsed.points,
      // A history.html written into the repository would otherwise be read back as a template on the next run.
      ignore: analysisIgnores(parsed.root, { ignore: config.ignore, reports: parsed.reports }),
      only: config.only,
      skip: config.skip,
      ...(config.rules ? { rules: config.rules } : {}),
      ...(config.ignoreDependencies ? { ignoreDependencies: config.ignoreDependencies } : {}),
      onProgress: (done, total, label) => {
        if (progress) process.stderr.write(`\r\u001b[2KChecking ${done + 1}/${total}: ${label}`);
      },
    });
    if (progress) process.stderr.write('\r\u001b[2K');
    process.stdout.write(parsed.json ? `${JSON.stringify(report, null, 2)}\n` : `${renderHistoryTerminal(report, { color: parsed.color })}\n`);
    for (const target of parsed.reports) {
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, renderHistoryForFile(report, target));
    }
    return 0;
  } catch (error) {
    return usageError(error);
  }
}

/**
 * `ng-checkup fleet <list>`: checks every repository the list names and
 * prints the ranking; `--report` writes it as a page (see `runFleet`).
 * Progress goes to stderr, so `--json` on stdout stays parseable.
 */
async function mainFleet(argv: string[]): Promise<number> {
  let values: { report?: string[]; online?: boolean; json?: boolean; 'no-color'?: boolean; help?: boolean };
  let positionals: string[];
  try {
    ({ values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { report: { type: 'string', short: 'r', multiple: true }, online: { type: 'boolean' }, json: { type: 'boolean' }, 'no-color': { type: 'boolean' }, help: { type: 'boolean', short: 'h' } } }));
    if (values.help) {
      process.stdout.write(`${HELP}\n`);
      return 0;
    }
    if (positionals.length !== 1) throw new Error('fleet takes one list file: one local path or github:owner/repo per line');
    for (const path of values.report ?? []) if (!['.html', '.md', '.json'].includes(extname(path).toLowerCase())) throw new Error(`Unknown fleet format for ${path}: use .html, .md or .json`);
  } catch (error) {
    return usageError(error);
  }
  try {
    const entries = readFleetList(positionals[0]!);
    const progress = Boolean(process.stderr.isTTY);
    const report = await runFleet(entries, {
      online: values.online ?? false,
      onProgress: (done, total, entry) => {
        if (progress) process.stderr.write(`\r\u001b[2KChecking ${done + 1}/${total}: ${entry}`);
      },
    });
    if (progress) process.stderr.write('\r\u001b[2K');
    const color = !values['no-color'] && process.env['NO_COLOR'] === undefined && Boolean(process.stdout.isTTY);
    process.stdout.write(values.json ? `${JSON.stringify(report, null, 2)}\n` : `${renderFleetTerminal(report, { color })}\n`);
    for (const target of (values.report ?? []).map((path) => resolve(path))) {
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, renderFleetForFile(report, target));
    }
    return report.rows.some((row) => !row.error) ? 0 : 2;
  } catch (error) {
    return usageError(error);
  }
}

/**
 * `ng-checkup diff <before.json> <after.json>`: what changed between two saved
 * reports (see `diffReports`). Always exits 0 on a comparison, worse or not:
 * `--fail-on regression` is what gates a build.
 */
function mainDiff(argv: string[]): number {
  try {
    const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { report: { type: 'string', short: 'r', multiple: true }, json: { type: 'boolean' }, 'no-color': { type: 'boolean' }, help: { type: 'boolean', short: 'h' } } });
    if (values.help) {
      process.stdout.write(`${HELP}\n`);
      return 0;
    }
    if (positionals.length !== 2) throw new Error('diff takes two reports saved with --report x.json: the one before and the one after');
    for (const path of values.report ?? []) if (!['.html', '.md', '.json'].includes(extname(path).toLowerCase())) throw new Error(`Unknown diff format for ${path}: use .html, .md or .json`);
    const report = diffReports(readSavedReport(positionals[0]!), readSavedReport(positionals[1]!));
    const color = !values['no-color'] && process.env['NO_COLOR'] === undefined && Boolean(process.stdout.isTTY);
    process.stdout.write(values.json ? `${JSON.stringify(report, null, 2)}\n` : `${renderDiffTerminal(report, { color })}\n`);
    for (const target of (values.report ?? []).map((path) => resolve(path))) {
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, renderDiffForFile(report, target));
    }
    return 0;
  } catch (error) {
    return usageError(error);
  }
}

/**
 * The commit a trend point belongs to: what CI says it is building (GitHub
 * Actions, GitLab CI), else what git says HEAD is. Undefined outside git,
 * in which case reruns of the same code add points instead of replacing one.
 */
function commitOf(root: string): string | undefined {
  const fromCi = process.env['GITHUB_SHA'] ?? process.env['CI_COMMIT_SHA'];
  if (fromCi) return fromCi;
  try {
    return execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || undefined;
  } catch {
    return undefined;
  }
}

/** Prints a user-facing error with the hint to `--help` and returns exit code 2. */
function usageError(error: unknown): number {
  process.stderr.write(`ng-checkup: ${error instanceof Error ? error.message : String(error)}\nRun ng-checkup --help for usage.\n`);
  return 2;
}

/**
 * True when this file is the process entry point. Compared through
 * `realpath` because npm starts the CLI through a symlink in `.bin`, so
 * `argv[1]` names the link while `import.meta.url` names the target. A test
 * importing the parsing helpers is not the entry point and runs nothing.
 */
function isEntryPoint(): boolean {
  try {
    return process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      process.stderr.write(`ng-checkup failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
      process.exitCode = 2;
    },
  );
}
