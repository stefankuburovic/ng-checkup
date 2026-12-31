import { readFileSync } from 'node:fs';
import { ANGULAR_VERSIONS } from './angular-versions.js';
import { dirname, join, resolve } from 'node:path';
import { assembleAngularJs, scanAngularJsFile } from './angularjs.js';
import { readBundleStats } from './bundle.js';
import { angularJsCheck, hasAngularJs, summarizeAngularJs } from './checks/angularjs.js';
import { primoNdeCheck, summarizePrimo } from './checks/primo.js';
import { bundleCheck } from './checks/bundle.js';
import { architectureCheck } from './checks/architecture.js';
import { changeDetectionCheck } from './checks/change-detection.js';
import { circularDepsCheck } from './checks/circular-deps.js';
import { componentsCheck } from './checks/components.js';
import type { AnalysisContext, Check } from './checks/context.js';
import { deprecatedApisCheck } from './checks/deprecated-apis.js';
import { dependenciesCheck } from './checks/dependencies.js';
import { readCompatibility } from './compatibility.js';
import { securityCheck } from './checks/security.js';
import { stateCheck } from './checks/state.js';
import { testingCheck } from './checks/testing.js';
import { translationsCheck } from './checks/translations.js';
import { accessibilityCheck } from './checks/accessibility.js';
import { ssrCheck } from './checks/ssr.js';
import { customRulesCheck } from './checks/rules.js';
import { importViolations, patternViolations } from './rules.js';
import { readDuplicatePackages } from './lockfile.js';
import { readLintFacts } from './lint.js';
import { readUnusedDependencies } from './unused-deps.js';
import { typeSafetyCheck } from './checks/type-safety.js';
import { versionCheck } from './checks/version.js';
import { cachedFacts, dependencyStamp } from './cache.js';
import { readChurn } from './churn.js';
import { lookUpVulnerabilities } from './vulnerabilities.js';
import { loadDeprecationIndex } from './typings.js';
import { nextMajorChanges } from './next-major.js';
import { ignoreMatcher } from './config.js';
import { collectFiles, isTestCode, toReportPath } from './files.js';
import { buildImportGraph, filesImportedBySpecs, findTanglesIn, readCompilerOptions, staticallyReachable } from './graph.js';
import { buildMigrationPlan, buildPrimoPlan } from './migration.js';
import { unimportedFiles, unusedBindings, unusedDeclarables } from './unused.js';
import { buildPlan } from './plan.js';
import { scanSourceFile, scanTemplateFile, type SourceFileFacts, type TemplateFact } from './scan.js';
import { readI18n } from './i18n.js';
import { judgeTranslations, type TranslationFacts, type TranslationLibrary } from './translations.js';
import { changedFilesSince, changedFilesStaged, narrowToChanged, SinceError } from './since.js';
import { applySuppressions, capExamples, ignoreProblemFinding, type IgnoreComment } from './suppress.js';
import { isKnownRule } from './checks/rule-ids.js';
import { scanStylesheetFile } from './stylesheets.js';

/** The example cap of a `--since` run before narrowing: high enough that no finding in a real repository is cut. */
export const UNCAPPED_EXAMPLES = 1_000_000;
import { overallScore } from './report/summary.js';
import type { CheckResult, CheckupOptions, ProjectSummary, Report } from './types.js';
import { applicationEntries, asRecord, majorOf, owningProject, readJson, resolveWorkspace, restrictToProject, type ProjectInfo, type WorkspaceInfo } from './workspace.js';

export type * from './types.js';
// The renderers and the score are public so a script can turn a report from
// `runCheckup` into the same HTML or Markdown the CLI writes, e.g. to post it
// as a pull-request comment.
export { renderHtml, type HtmlOptions } from './report/html.js';
export { REPORT_TEMPLATES, type ReportTemplate } from './report/template.js';
export { loadReportCss } from './report/report-css.js';
export { renderMarkdown } from './report/markdown.js';
export { renderSarif } from './report/sarif.js';
export { COMMENT_MARKER, renderComment } from './report/comment.js';
export { renderCodeQuality } from './report/codequality.js';
export { renderBadgeJson, renderBadgeSvg } from './report/badge.js';
export { renderIssuesCsv, renderIssuesMarkdown } from './report/issues.js';
export { createAnalysisCache, type AnalysisCache } from './cache.js';
export { SinceError, type SinceInfo } from './since.js';
export { overallScore, topPriorities } from './report/summary.js';
export { CONFIG_FILE, loadConfig, mergeConfig, parseInlineConfig, type CheckupConfig } from './config.js';
export { parseRules, RuleTimeoutError, type CustomRule, type RuleViolation } from './rules.js';
export { buildPlan, type PlanItem, type PlanRequirement, type UpgradePlan, type UpgradeStep } from './plan.js';
export { buildMigrationPlan, buildPrimoPlan, type MigrationPhase, type MigrationPlan } from './migration.js';
export { ANGULAR_VERSIONS, type AngularVersionInfo } from './angular-versions.js';
export {
  BASELINE_FILE,
  baselineDecreases,
  baselineIncreases,
  baselineMeasures,
  compareWithBaseline,
  createBaseline,
  readBaseline,
  serializeBaseline,
  type Baseline,
  type BaselineChange,
  type BaselineComparison,
  type MeasureDelta,
} from './baseline.js';
export { planInit, type InitChange, type InitOptions, type InitPlan } from './init.js';
// history.ts imports runCheckup from here; the cycle is safe because both sides only use each other inside functions.
export { collectHistory, HistoryUnavailableError, movedMeasures, type HistoryPoint, type HistoryReport } from './history.js';
export { renderHistoryHtml, renderHistoryMarkdown } from './report/history.js';

/**
 * The newest Angular major this release of the tool knows about. Used only
 * when the registry cannot be reached or `--offline` is set, and the report
 * says so next to the number, because it goes stale with every Angular release.
 *
 * Read from the registry snapshot rather than written down, so that
 * `node scripts/update-angular-versions.mjs` is the whole of supporting a new
 * major's numbers: a separate constant was one more place to forget on the
 * day a major ships.
 */
export const BUNDLED_LATEST_ANGULAR_MAJOR = Math.max(...ANGULAR_VERSIONS.map((entry) => entry.major));

/**
 * The checks in report order: the upgrade blockers first (version,
 * deprecations), then the modernisation areas, then the structural ones.
 */
export const CHECKS: Check[] = [
  versionCheck,
  deprecatedApisCheck,
  dependenciesCheck,
  changeDetectionCheck,
  componentsCheck,
  stateCheck,
  architectureCheck,
  testingCheck,
  typeSafetyCheck,
  securityCheck,
  translationsCheck,
  accessibilityCheck,
  ssrCheck,
  circularDepsCheck,
  bundleCheck,
];

/**
 * Every check id a report can hold, for `--only` and `--skip`: the fifteen
 * that always run, the two legacy areas that replace each other when there
 * is legacy code, and `rules`, present when the config has rules.
 */
export const CHECK_IDS = ['angularjs', 'primo-nde', 'version', 'deprecated-apis', 'dependencies', 'change-detection', 'components', 'state', 'architecture', 'testing', 'type-safety', 'security', 'translations', 'accessibility', 'ssr', 'circular-deps', 'bundle', 'rules'] as const;

/**
 * A predicate over check ids from `only` and `skip`. Every check still runs
 * (they take milliseconds, and the plans read their measures); the ones it
 * rejects are left out of the report and so out of the score and the baseline.
 *
 * @throws On an id that names no check, with the list of valid ones: a typo
 *   in CI must not quietly turn a gate off.
 */
export function checkFilter(options: Pick<CheckupOptions, 'only' | 'skip'>): (id: string) => boolean {
  for (const id of [...(options.only ?? []), ...(options.skip ?? [])]) {
    if (!(CHECK_IDS as readonly string[]).includes(id)) throw new UnknownCheckError(`No check named ${id}. Checks: ${CHECK_IDS.join(', ')}`);
  }
  const only = options.only && options.only.length > 0 ? new Set(options.only) : undefined;
  const skip = new Set(options.skip ?? []);
  return (id) => (only ? only.has(id) : true) && !skip.has(id);
}

/** Thrown for an `only` or `skip` id that names no check. */
export class UnknownCheckError extends Error {
  override name = 'UnknownCheckError';
}

/**
 * The checks that grade a project's own code, for the per-project breakdown.
 * `version` and `dependencies` read the root `package.json`, which all
 * projects of a workspace share.
 */
const PROJECT_CHECKS: Check[] = CHECKS.filter((check) => check !== versionCheck && check !== dependenciesCheck);

/** Thrown by `runCheckup` for a `project` option that names no project; the message lists the names. */
export class ProjectNotFoundError extends Error {
  override name = 'ProjectNotFoundError';
}

/** This package's own name and version, read from its package.json at runtime so the two never drift. */
export const TOOL = readToolInfo();

/**
 * Analyses the Angular codebase at `root` and returns the full report.
 *
 * Reads the disk and, unless `offline` is set, asks the npm registry for the
 * latest `@angular/core` version (three-second timeout, falling back to
 * `BUNDLED_LATEST_ANGULAR_MAJOR`) and for the metadata of each installed
 * package that depends on Angular (see `readCompatibility`). Only package
 * names leave the machine: no source, no file names, no telemetry. Never
 * writes anything. With `options.cache`, a repeated run re-parses only the
 * files that changed and repeats no registry request (see `AnalysisCache`).
 */
export async function runCheckup(root: string, options: CheckupOptions = {}): Promise<Report> {
  const started = Date.now();
  const keep = checkFilter(options);
  const absoluteRoot = resolve(root);
  // Read the changed files first, so a bad ref fails before a minute of analysis. Examples are uncapped for the run and capped again after narrowing, or a changed file past the fifth example would be lost.
  if (options.since && options.staged) throw new SinceError('--since and --staged both narrow the findings; use one of them.');
  const changed = options.staged ? changedFilesStaged(absoluteRoot) : options.since ? changedFilesSince(absoluteRoot, options.since) : undefined;
  const built = await buildContext(absoluteRoot, changed ? { ...options, maxExamples: UNCAPPED_EXAMPLES } : options);
  // Ignore comments take single locations out of a finding, so with any in the code the examples are collected uncapped too and capped once the silenced ones are gone.
  const ignores = ignoreCommentsOf(built);
  const maxExamples = options.maxExamples ?? 5;
  const context = ignores.size > 0 ? { ...built, maxExamples: UNCAPPED_EXAMPLES } : built;
  // AngularJS comes first when there is any: it blocks everything else. A Primo VE customization
  // package is AngularJS too, but it does not move to Angular through ngUpgrade; it is rebuilt in
  // the NDE custom module, so it gets its own area and plan instead of the general AngularJS ones.
  const primo = summarizePrimo(context);
  const legacy = primo.present ? [primoNdeCheck(context)] : hasAngularJs(context) ? [angularJsCheck(context)] : [];
  const custom = customRulesCheck(context);
  const allChecks = [...legacy, ...CHECKS.map((check) => check(context)), ...(custom ? [custom] : [])];
  const application = context.sources.filter((file) => !file.isSpec && !file.isGenerated);
  const generatedFiles = context.sources.filter((file) => file.isGenerated).length;
  // AngularJS code is mostly JavaScript; without it an AngularJS app or a Primo package reported 0 lines.
  const javascript = context.angularJs.files.filter((file) => file.language === 'js' && !file.isSpec);
  const plan = options.plan ? buildPlan(context.workspace, allChecks, context.latestAngular.major, undefined, context.compatibility, context.nextMajor) : undefined;
  const kept = allChecks.filter((check) => keep(check.id));
  const silenced = ignores.size > 0 ? suppress(kept, ignores, context.customRules?.rules.map((rule) => rule.id) ?? [], maxExamples) : undefined;
  const afterIgnores = silenced?.checks ?? kept;
  const checks = changed ? narrowToChanged(afterIgnores, changed.files, maxExamples) : silenced ? capExamples(afterIgnores, maxExamples) : afterIgnores;
  const migration = !options.plan
    ? undefined
    : primo.present
      ? buildPrimoPlan(primo)
      : buildMigrationPlan(summarizeAngularJs(context), context.latestAngular.major, plan?.steps.length ?? 0, context.workspace.dependencies);
  const projects = options.project ? [] : projectBreakdown(context, keep);

  // The largest application's initial bundle, raw, for the trend; the bundle check reports the same build formatted.
  const largestBundle = [...context.bundles].sort((left, right) => right.initialBytes - left.initialBytes)[0];
  return {
    tool: TOOL,
    generatedAt: new Date().toISOString(),
    root: absoluteRoot,
    project: {
      name: context.workspace.name,
      kind: context.workspace.kind,
      angularVersion: context.workspace.angular.installed ?? context.workspace.angular.declared,
      sourceFiles: context.sources.length,
      templateFiles: context.templates.filter((template) => !template.inline).length,
      linesOfCode: application.reduce((sum, file) => sum + file.linesOfCode, 0) + javascript.reduce((sum, file) => sum + file.linesOfCode, 0),
      ...(generatedFiles > 0 ? { generatedFiles } : {}),
      ...(javascript.length > 0 ? { javascriptFiles: javascript.length } : {}),
      ...(context.workspace.subfolder ? { workspaceFolder: context.workspace.subfolder } : {}),
    },
    checks,
    ...(changed && options.staged ? { since: { ref: 'the index', base: changed.base, changedFiles: changed.files.size, staged: true as const } } : changed && options.since ? { since: { ref: options.since, base: changed.base, changedFiles: changed.files.size } } : {}),
    ...(silenced && silenced.suppressed.length > 0 ? { suppressed: silenced.suppressed } : {}),
    durationMs: Date.now() - started,
    ...(plan ? { plan } : {}),
    ...(migration ? { migration } : {}),
    ...(projects.length >= 2 ? { projects } : {}),
    ...(largestBundle ? { bundle: { initialBytes: largestBundle.initialBytes, project: largestBundle.project } } : {}),
  };
}

/** Every `ng-checkup-ignore` comment by report path: TypeScript files (inline templates included), external templates, stylesheets. */
function ignoreCommentsOf(context: AnalysisContext): Map<string, IgnoreComment[]> {
  const found = new Map<string, IgnoreComment[]>();
  for (const file of [...context.sources, ...context.templates.filter((template) => !template.inline), ...context.stylesheets]) {
    if (file.ignores) found.set(file.path, [...(found.get(file.path) ?? []), ...file.ignores]);
  }
  return found;
}

/** Applies the ignore comments, and lists the ones that silence nothing as a finding of the tooling area. */
function suppress(checks: CheckResult[], ignores: Map<string, IgnoreComment[]>, customRuleIds: string[], maxExamples: number): ReturnType<typeof applySuppressions> {
  const result = applySuppressions(checks, ignores, (id) => isKnownRule(id, customRuleIds));
  const problem = ignoreProblemFinding(result.problems, maxExamples);
  if (!problem) return result;
  return { ...result, checks: result.checks.map((check) => (check.id === 'version' ? { ...check, findings: [...check.findings, problem] } : check)) };
}

/**
 * Runs the code checks once per project on the files it owns (see
 * `owningProject`), worst score first. Parsing is shared with the
 * whole-workspace run, so this costs only the checks, not a second scan.
 *
 * Import cycles are taken from the workspace graph and kept only when every
 * file of the cycle belongs to the project; a cycle across two projects is in
 * the whole-workspace report and in neither row, since neither project can
 * cut it alone. A project with no file importing `@angular/*` gets no row:
 * Nx workspaces routinely hold React apps, Node services and Cypress or
 * Playwright e2e projects, and grading those on OnPush and strictTemplates
 * would fill the table with noise.
 */
function projectBreakdown(context: AnalysisContext, keep: (id: string) => boolean): ProjectSummary[] {
  const { projects } = context.workspace;
  if (projects.length < 2) return [];
  const ownerOf = (path: string): ProjectInfo | undefined => owningProject(path, projects);
  const rows: ProjectSummary[] = [];
  for (const project of projects) {
    const sources = context.sources.filter((file) => ownerOf(file.path) === project);
    if (!sources.some((file) => file.imports.some((fact) => fact.specifier.startsWith('@angular/')))) continue;
    const projectContext = narrowContext(context, project, ownerOf);
    const custom = customRulesCheck(projectContext);
    const checks = [...PROJECT_CHECKS.map((check) => check(projectContext)), ...(custom ? [custom] : [])].filter((check) => keep(check.id));
    rows.push({
      name: project.name,
      root: project.root,
      type: project.type,
      sourceFiles: sources.length,
      linesOfCode: sources.filter((file) => !file.isSpec && !file.isGenerated).reduce((sum, file) => sum + file.linesOfCode, 0),
      score: overallScore({ checks }),
      grades: Object.fromEntries(checks.map((check) => [check.id, check.grade])),
      highFindings: checks.reduce((sum, check) => sum + check.findings.filter((finding) => finding.severity === 'high').length, 0),
      measures: Object.fromEntries(checks.flatMap((check) => (check.measures ?? []).map((measure) => [`${check.id}.${measure.id}`, measure.value]))),
    });
  }
  return rows.sort((left, right) => (left.score ?? 101) - (right.score ?? 101) || left.name.localeCompare(right.name));
}

/** The context of one project: its files, its cycles, its tsconfig. Everything read from the registry or `node_modules` is shared. */
function narrowContext(context: AnalysisContext, project: ProjectInfo, ownerOf: (path: string) => ProjectInfo | undefined): AnalysisContext {
  const workspace = restrictToProject(context.workspace, project);
  return {
    ...context,
    workspace,
    sources: context.sources.filter((file) => ownerOf(file.path) === project),
    templates: context.templates.filter((template) => ownerOf(template.path) === project),
    stylesheets: context.stylesheets.filter((sheet) => ownerOf(sheet.path) === project),
    angularJs: {
      ...context.angularJs,
      files: context.angularJs.files.filter((file) => ownerOf(file.path) === project),
      templates: context.angularJs.templates.filter((template) => ownerOf(template.path) === project),
    },
    tangles: context.tangles.filter((tangle) => tangle.files.every((path) => ownerOf(path) === project)),
    ...(context.unimportedFiles ? { unimportedFiles: context.unimportedFiles.filter((path) => ownerOf(path) === project) } : {}),
    ...(context.unusedDeclarables ? { unusedDeclarables: context.unusedDeclarables.filter((entry) => ownerOf(entry.path) === project) } : {}),
    ...(context.unusedBindings ? { unusedBindings: context.unusedBindings.filter((entry) => ownerOf(entry.path) === project) } : {}),
    // Bundles are shared, so only the keys this project looks up are its own; `keys` stays the workspace's count.
    ...(context.translations
      ? { translations: { ...context.translations, missing: context.translations.missing.filter((entry) => ownerOf(entry.file.path) === project), unknownNamespace: context.translations.unknownNamespace.filter((entry) => ownerOf(entry.file.path) === project) } }
      : {}),
    ...(context.i18n
      ? {
          i18n: {
            ...context.i18n,
            sourceFiles: context.i18n.sourceFiles.filter((path) => ownerOf(path) === project),
            missing: context.i18n.missing.filter((entry) => ownerOf(entry.file.path) === project),
            needsTranslation: context.i18n.needsTranslation.filter((entry) => ownerOf(entry.file.path) === project),
            obsolete: context.i18n.obsolete.filter((entry) => ownerOf(entry.file.path) === project),
            unreadable: context.i18n.unreadable.filter((path) => ownerOf(path) === project),
          },
        }
      : {}),
    bundles: context.bundles.filter((bundle) => bundle.project === project.name),
    ...(context.customRules ? { customRules: { ...context.customRules, violations: context.customRules.violations.filter((violation) => ownerOf(violation.path) === project) } } : {}),
    appCompilerOptions: readCompilerOptions(workspace.appTsconfig),
    angularCompilerOptions: workspace.appTsconfig ? readAngularCompilerOptions(workspace.appTsconfig) : {},
  };
}

/** Gathers everything the checks read. Exported for tests that want to inspect the facts. */
export async function buildContext(root: string, options: CheckupOptions): Promise<AnalysisContext> {
  const files = collectFiles(root, ignoreMatcher(options.ignore));
  const workspace = resolveWorkspace(root, files.projectJsons, files.nestedAngularJsons);
  const { cache } = options;
  const sources = files.typescript.map((path) => cachedFacts(cache, path, () => scanSourceFile(root, path)));
  const templates = [...files.html.map((path) => cachedFacts(cache, path, () => scanTemplateFile(root, path))), ...sources.flatMap((file) => file.inlineTemplates)];
  const stylesheets = files.stylesheets.map((path) => cachedFacts(cache, path, () => scanStylesheetFile(root, path)));
  const angularJsScans = [...files.javascript, ...files.typescript].map((path) => cachedFacts(cache, path, () => ({ angularJs: scanAngularJsFile(root, path) }), `angularjs:${path}`).angularJs);
  // Drop entries for files that no longer exist, so a deleted file stops counting.
  if (cache) {
    const present = new Set([...files.typescript, ...files.html, ...files.javascript, ...files.stylesheets]);
    for (const key of cache.files.keys()) if (!present.has(key.replace(/^angularjs:/, ''))) cache.files.delete(key);
  }
  const appCompilerOptions = readCompilerOptions(workspace.appTsconfig);
  const angularJs = assembleAngularJs(root, angularJsScans, templates, { exact: workspace.versions['angular'], declared: workspace.dependencies['angular'] });

  const stamp = dependencyStamp(workspace.root);
  let dependencies = cache?.dependencies?.stamp === stamp ? cache.dependencies : undefined;
  if (!dependencies) {
    const latestAngular: AnalysisContext['latestAngular'] = options.offline ? { major: BUNDLED_LATEST_ANGULAR_MAJOR, source: 'bundled' } : await fetchLatestAngularMajor();
    const offline = options.offline ?? false;
    const [{ index, typings }, compatibility, vulnerabilities] = await Promise.all([
      loadDeprecationIndex(workspace.root, workspace, sources, offline),
      readCompatibility(workspace, latestAngular.major, offline),
      lookUpVulnerabilities(workspace, { offline, ...(angularJs.version ? { angularJsVersion: angularJs.version.version } : {}) }),
    ]);
    dependencies = { stamp, latestAngular, deprecations: index, typings, compatibility, ...(vulnerabilities ? { vulnerabilities } : {}) };
    if (cache) cache.dependencies = dependencies;
  }
  const { latestAngular } = dependencies;
  // Not part of the dependency cache: it depends on what the code imports, which changes between watch runs. The typings it reads are cached on disk.
  const nextMajor = options.compareNextMajor === false ? undefined : await nextMajorChanges(workspace, sources, latestAngular.major, options.offline ?? false);
  const graph = buildImportGraph(sources, readCompilerOptions(workspace.rootTsconfig));
  const eagerFiles = staticallyReachable(graph, applicationEntries(workspace));
  const unimported = unimportedFiles(sources, readCompilerOptions(workspace.rootTsconfig), workspace);
  const declarables = unusedDeclarables(sources, templates, workspace, unimported, options.attributeSelectors ?? false);
  const bindings = options.attributeSelectors ? unusedBindings(sources, templates, workspace, declarables, unimported) : undefined;
  const translations = readTranslations(root, workspace, files.translationBundles, sources, templates);
  const i18n = readI18n(root, workspace);
  const lockedDuplicates = readDuplicatePackages(workspace.root, productionDependencies(workspace.root));
  const duplicatePackages = lockedDuplicates && workspace.subfolder ? { ...lockedDuplicates, file: `${workspace.subfolder}/${lockedDuplicates.file}` } : lockedDuplicates;
  // Not cached between watch runs: the rules come from the config, which every run re-reads.
  const rules = options.rules ?? [];
  const generated = new Set(sources.filter((file) => file.isGenerated).map((file) => file.path));
  const customRules =
    rules.length === 0
      ? undefined
      : {
          rules,
          violations: [
            ...importViolations(rules, sources),
            ...(await patternViolations(
              rules,
              [...files.typescript, ...files.html, ...files.stylesheets].map((absolute) => ({ path: toReportPath(root, absolute), absolute })),
              (path) => generated.has(path),
            )),
          ],
        };

  const context: AnalysisContext = {
    workspace,
    sources,
    templates,
    stylesheets,
    angularJs,
    churn: readChurn(root),
    deprecations: dependencies.deprecations,
    typings: dependencies.typings,
    tangles: findTanglesIn(graph),
    specImports: filesImportedBySpecs(sources, readCompilerOptions(workspace.rootTsconfig)),
    ...(eagerFiles.size > 0 ? { eagerFiles } : {}),
    ...(unimported ? { unimportedFiles: unimported } : {}),
    ...(declarables ? { unusedDeclarables: declarables } : {}),
    ...(options.attributeSelectors ? { attributeSelectors: true } : {}),
    ...(bindings ? { unusedBindings: bindings } : {}),
    ...(translations ? { translations } : {}),
    ...(i18n ? { i18n } : {}),
    ...(customRules ? { customRules } : {}),
    ...(duplicatePackages ? { duplicatePackages } : {}),
    lint: readLintFacts(workspace),
    ...((): { unusedDependencies?: ReturnType<typeof readUnusedDependencies> } => {
      const unusedDependencies = readUnusedDependencies(workspace, sources, [...files.stylesheets, ...files.html, ...files.javascript], options.ignoreDependencies);
      return unusedDependencies ? { unusedDependencies } : {};
    })(),
    latestAngular,
    ...(nextMajor ? { nextMajor } : {}),
    compatibility: dependencies.compatibility,
    ...(dependencies.vulnerabilities ? { vulnerabilities: dependencies.vulnerabilities } : {}),
    bundles: readBundleStats(workspace),
    appCompilerOptions,
    angularCompilerOptions: workspace.appTsconfig ? readAngularCompilerOptions(workspace.appTsconfig) : {},
    maxExamples: options.maxExamples ?? 5,
  };
  if (options.project === undefined) return context;
  const project = workspace.projects.find((entry) => entry.name === options.project);
  if (!project) {
    const names = workspace.projects.map((entry) => entry.name).sort();
    throw new ProjectNotFoundError(`No project named ${options.project}. ${names.length > 0 ? `Projects: ${names.join(', ')}` : 'This workspace declares no projects (no angular.json or project.json).'}`);
  }
  // Narrowed after the whole-workspace graph is built, so an import into
  // another project still resolves and a cycle through it is recognised as
  // crossing projects rather than silently broken.
  return narrowContext(context, project, (path) => owningProject(path, workspace.projects));
}

/**
 * The latest `@angular/core` major from the npm registry, or the bundled
 * fallback when the request fails or takes longer than three seconds. A slow
 * or offline network must never stall a run that is otherwise local.
 */
export async function fetchLatestAngularMajor(): Promise<AnalysisContext['latestAngular']> {
  try {
    const response = await fetch('https://registry.npmjs.org/@angular/core/latest', { signal: AbortSignal.timeout(3000) });
    if (response.ok) {
      const major = majorOf(asRecord(await response.json())['version'] as string | undefined);
      if (major !== undefined) return { major, source: 'registry' };
    }
  } catch {
    // Offline, blocked by a proxy, or timed out: the bundled value is the answer.
  }
  return { major: BUNDLED_LATEST_ANGULAR_MAJOR, source: 'bundled' };
}

/**
 * `angularCompilerOptions` of a tsconfig, merged along its `extends` chain
 * with the child winning. TypeScript's own config parser resolves `extends`
 * for `compilerOptions` only and drops this block, so it is merged by hand.
 * Follows relative `extends` paths (strings or, since TS 5.0, arrays); a
 * package-name `extends` is skipped, since no shared tsconfig package sets
 * Angular's options.
 */
export function readAngularCompilerOptions(tsconfigPath: string, depth = 0): Record<string, unknown> {
  const config = readJson(tsconfigPath);
  if (!config || depth > 10) return {};
  const parents = (Array.isArray(config['extends']) ? config['extends'] : [config['extends']]).filter((entry): entry is string => typeof entry === 'string' && entry.startsWith('.'));
  const inherited = parents.reduce<Record<string, unknown>>((merged, parent) => {
    const path = resolve(dirname(tsconfigPath), parent.endsWith('.json') ? parent : `${parent}.json`);
    return { ...merged, ...readAngularCompilerOptions(path, depth + 1) };
  }, {});
  return { ...inherited, ...asRecord(config['angularCompilerOptions']) };
}

/**
 * Translation keys against the bundles, for the translations check. Test
 * code is left out, its inline test-host templates included: a spec that
 * looks up a made-up key to test the fallback is not a key the user ever
 * sees.
 *
 * @returns Undefined without ngx-translate or Transloco among the
 *   dependencies, or without a bundle file to read.
 */
function readTranslations(root: string, workspace: WorkspaceInfo, bundlePaths: string[], sources: SourceFileFacts[], templates: TemplateFact[]): TranslationFacts | undefined {
  const library: TranslationLibrary | undefined = workspace.dependencies['@ngx-translate/core']
    ? 'ngx-translate'
    : workspace.dependencies['@jsverse/transloco'] || workspace.dependencies['@ngneat/transloco']
      ? 'transloco'
      : undefined;
  if (!library || bundlePaths.length === 0) return undefined;
  const uses = [
    ...sources.filter((file) => !isTestCode(file.path)).map((file) => ({ path: file.path, keys: file.translationKeys })),
    // Inline templates of test hosts declared inside a spec count as test code too.
    ...templates.filter((template) => !isTestCode(template.path)).map((template) => ({ path: template.path, keys: template.translationKeys })),
  ];
  return judgeTranslations(root, library, bundlePaths, uses);
}

/**
 * Reads the version from this package's package.json, one level above both `src/` and `dist/`.
 * The name is the tool's, not the npm package's: since 1.6.1 the package is `ng-checkup-cli`,
 * but baselines, trends and SARIF drivers keep saying `ng-checkup`.
 */
function readToolInfo(): { name: string; version: string } {
  try {
    const packageJson = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version?: string };
    return { name: 'ng-checkup', version: packageJson.version ?? '0.0.0' };
  } catch {
    return { name: 'ng-checkup', version: '0.0.0' };
  }
}

/** The `dependencies` of a `package.json`, without `devDependencies`; empty when there is none to read. */
function productionDependencies(directory: string): Record<string, string> {
  const record = asRecord(readJson(join(directory, 'package.json'))?.['dependencies']);
  return Object.fromEntries(Object.entries(record).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
}
