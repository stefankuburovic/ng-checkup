import type { CheckResult, Finding, Grade } from '../types.js';
import { applicationFiles, formatCount, percent, plural, type AnalysisContext } from './context.js';
import { COMPLEXITY_THRESHOLD } from '../code-shape.js';

/** Stable ids of this check's findings (`<checkId>.<rule>`), for suppression comments, SARIF and docs/checks.md. Never rename one: a rename breaks every comment that names it. */
export const RULES = {
  'eager-routes': 'Routes that load eagerly instead of through `loadComponent` or `loadChildren`',
  'large-files': 'Files over 500 lines',
  'complex-functions': 'Functions with a high cognitive complexity',
  'hotspots': 'Large files that change often',
  'unused-files': 'Files nothing imports',
  'unused-declarables': 'Components and pipes no template uses',
  'unused-attribute-selectors': 'Directives and attribute-selector components no template matches',
  'unused-bindings': 'Inputs and outputs no template binds',
  'class-guards': 'Class-based guards and interceptors',
  'constructor-injection': 'Classes that inject through the constructor instead of `inject()`',
} as const satisfies Record<string, string>;

/** Lines of code from which a file is listed as large. */
const LARGE_FILE = 500;
/** Lines of code from which a file counts against the grade. */
const VERY_LARGE_FILE = 1000;
/**
 * A hotspot is at least this large… The thresholds keep the list to files
 * that matter on a large app (on a 1 600-file app, 200 lines and 5 commits
 * named 147 files, which is a list nobody acts on).
 */
const HOTSPOT_LINES = 300;
/** …and was changed in at least this many commits of the last year. */
const HOTSPOT_COMMITS = 10;

/** "2 components, 1 directive and 3 pipes" from the parts that are there. */
function listOf(parts: Array<string | undefined>): string {
  const present = parts.filter((part): part is string => part !== undefined);
  return present.length > 1 ? `${present.slice(0, -1).join(', ')} and ${present[present.length - 1]}` : (present[0] ?? '');
}

/**
 * How the code is put together: lazy loading, oversized files, dead code
 * (files nothing imports, components and pipes no template uses, and with
 * `--attribute-selectors` directives no template matches and inputs and
 * outputs no template binds), and the
 * dependency-injection and guard style.
 *
 * Graded only on what makes an app slower to load or harder to change:
 * routes that load everything up front, and files past a thousand lines,
 * where every change touches code nobody fully reads any more. Constructor
 * injection and class-based guards are reported but never grade, because
 * they are a matter of style that works fine; `inject()` and functional
 * guards are the current default and what the Angular migrations produce,
 * which is all the findings say. Dead code does not grade either:
 * dead code costs reading time, not load time, and the count is a measure so
 * a baseline can hold it from growing.
 *
 * Routes are recognised syntactically (object literals with `path` and
 * `component` or `loadComponent`/`loadChildren`), so routes built by a
 * helper function are not seen. A `component:` route inside a lazily loaded
 * module is lazy, and is counted so: only files statically reachable from
 * `main.ts` hold eager routes (`AnalysisContext.eagerFiles`).
 */
export function architectureCheck(context: AnalysisContext): CheckResult {
  const files = applicationFiles(context);
  // A `component:` route counts as eager only in a file loaded at startup: in
  // a module that is itself behind `loadChildren`, it loads with that module.
  const loadedAtStartup = (path: string): boolean => context.eagerFiles === undefined || context.eagerFiles.has(path);
  const eager = files.filter((file) => loadedAtStartup(file.path)).flatMap((file) => file.routes.eager.map((line) => ({ path: file.path, line })));
  const lazy = files.flatMap((file) => [...file.routes.lazy, ...(loadedAtStartup(file.path) ? [] : file.routes.eager)].map((line) => ({ path: file.path, line })));
  const routes = eager.length + lazy.length;
  const large = files.filter((file) => file.linesOfCode >= LARGE_FILE).sort((left, right) => right.linesOfCode - left.linesOfCode);
  const veryLarge = large.filter((file) => file.linesOfCode >= VERY_LARGE_FILE);
  const constructorInjections = files.flatMap((file) => file.constructorInjections.map((entry) => ({ ...entry, path: file.path })));
  const classGuards = files.flatMap((file) => file.classGuards.map((entry) => ({ ...entry, path: file.path })));
  const injectCalls = files.reduce((sum, file) => sum + (file.calls.get('@angular/core#inject')?.length ?? 0), 0);
  const max = context.maxExamples;

  const findings: Finding[] = [];
  if (eager.length > 0 && eager.length >= lazy.length && routes >= 5) {
    findings.push({
      rule: 'eager-routes' satisfies keyof typeof RULES,
      severity: lazy.length === 0 ? 'high' : 'medium',
      message: lazy.length === 0 ? `All ${plural(routes, 'route')} load eagerly` : `${plural(eager.length, 'route')} of ${formatCount(routes)} load eagerly`,
      detail: 'A route with `component:` puts its whole screen in the initial bundle, downloaded before the first page shows. `loadComponent: () => import(...)` (or `loadChildren` for a group) loads it when the user navigates there; the route config is the only change.',
      files: eager.slice(0, max),
      count: eager.length,
    });
  }
  if (large.length > 0) {
    findings.push({
      rule: 'large-files' satisfies keyof typeof RULES,
      severity: veryLarge.length > 0 ? 'medium' : 'low',
      message: `${plural(large.length, 'file')} over ${formatCount(LARGE_FILE)} lines${veryLarge.length > 0 ? `, ${formatCount(veryLarge.length)} over ${formatCount(VERY_LARGE_FILE)}` : ''}`,
      detail: `The largest: ${large
        .slice(0, 3)
        .map((file) => `${file.path.split('/').pop()} (${formatCount(file.linesOfCode)})`)
        .join(', ')}. Files this size usually hold several responsibilities; they are where changes collide and where a refactor pays back first.`,
      files: large.slice(0, max).map((file) => ({ path: file.path })),
      count: large.length,
    });
  }
  // Hotspots: large files that also change often, ranked by size times commits.
  const churn = typeof context.churn === 'object' ? context.churn : undefined;
  const hotspots = churn
    ? files
        .map((file) => ({ file, commits: churn.files.get(file.path) ?? 0 }))
        .filter(({ file, commits }) => file.linesOfCode >= HOTSPOT_LINES && commits >= HOTSPOT_COMMITS)
        .sort((left, right) => right.file.linesOfCode * right.commits - left.file.linesOfCode * left.commits)
    : [];
  // Cognitive complexity: functions harder to read than eslint-plugin-sonarjs allows by default. Outside the grade.
  const complex = files.flatMap((file) => (file.complexFunctions ?? []).map((entry) => ({ path: file.path, ...entry }))).sort((left, right) => right.complexity - left.complexity || left.path.localeCompare(right.path));
  if (complex.length > 0) {
    findings.push({
      rule: 'complex-functions' satisfies keyof typeof RULES,
      severity: 'low',
      message: `${plural(complex.length, 'function')} with a cognitive complexity above ${COMPLEXITY_THRESHOLD}`,
      detail: `Most complex: ${complex
        .slice(0, 5)
        .map((entry) => `\`${entry.name}\` ${entry.complexity}`)
        .join(', ')}. Cognitive complexity counts what makes code hard to follow: each branch and loop, more for each level of nesting, and each run of \`&&\`. It is computed as eslint-plugin-sonarjs computes it, with its default limit of ${COMPLEXITY_THRESHOLD}, so the two agree; the plugin shows the same in the editor. Early returns, extracted functions and lookup tables in place of \`if\` chains bring it down. A function that is complex and in a hotspot is the first to split.`,
      files: complex.slice(0, max).map((entry) => ({ path: entry.path, line: entry.line })),
      count: complex.length,
    });
  }
  if (hotspots.length > 0) {
    findings.push({
      rule: 'hotspots' satisfies keyof typeof RULES,
      severity: hotspots.some(({ file }) => file.linesOfCode >= LARGE_FILE) ? 'medium' : 'low',
      message: `Hotspots: ${hotspots.length > 5 ? 'the ' : ''}large files changed most often${hotspots.length > 5 ? ` (top 5 of ${formatCount(hotspots.length)})` : ''}`,
      detail: `${hotspots
        .slice(0, 5)
        .map(({ file, commits }) => `${file.path.split('/').pop()} (${formatCount(file.linesOfCode)} lines, ${plural(commits, 'commit')}${file.maxComplexity ? `, most complex function ${file.maxComplexity}` : ''})`)
        .join(', ')}, over the last year of history. A file that is both large and edited all the time costs its size on every change; these are where splitting or a refactor pays back first, more than the largest file nobody touches.`,
      files: hotspots.slice(0, max).map(({ file }) => ({ path: file.path })),
      count: hotspots.length,
    });
  }
  const unimported = context.unimportedFiles;
  if (unimported && unimported.length > 0) {
    findings.push({
      rule: 'unused-files' satisfies keyof typeof RULES,
      severity: 'low',
      message: `${plural(unimported.length, 'file')} nothing imports`,
      detail:
        'No other file imports these, eagerly, lazily or from a spec, and no build target or tsconfig names them, so the build never includes them and deleting them changes nothing at runtime. Deleting one can leave the files only it imported unused in turn; the next run lists those. A file loaded in a way the analysis cannot see (a path built at runtime, a script run by hand) appears here too: leave it out with `ignore` in `ng-checkup.config.json`.',
      files: unimported.slice(0, max).map((path) => ({ path })),
      count: unimported.length,
    });
  }
  const declarables = context.unusedDeclarables;
  const byTag = declarables?.filter((entry) => !entry.attributeSelector) ?? [];
  const byAttribute = declarables?.filter((entry) => entry.attributeSelector) ?? [];
  const unusedComponents = byTag.filter((entry) => entry.kind === 'component');
  const unusedPipes = byTag.filter((entry) => entry.kind === 'pipe');
  if (byTag.length > 0) {
    findings.push({
      rule: 'unused-declarables' satisfies keyof typeof RULES,
      severity: 'low',
      message: `${listOf([unusedComponents.length > 0 ? plural(unusedComponents.length, 'component') : undefined, unusedPipes.length > 0 ? plural(unusedPipes.length, 'pipe') : undefined])} no template uses`,
      detail:
        'No template has the component\'s tag or calls the pipe by name, and no file names the class (a route, a dialog, `inject()`, `providers`). Being declared in an NgModule or listed in a standalone `imports` array keeps nothing alive. Delete the class and its declaration; the files it alone imported then show up as files nothing imports. Directives and attribute selectors are left to `--attribute-selectors`; selectors with a class or `:not()`, default exports and library projects are not checked.',
      files: byTag.slice(0, max).map((entry) => ({ path: entry.path, line: entry.line })),
      count: byTag.length,
    });
  }
  if (byAttribute.length > 0) {
    const directives = byAttribute.filter((entry) => entry.kind === 'directive').length;
    const components = byAttribute.length - directives;
    findings.push({
      rule: 'unused-attribute-selectors' satisfies keyof typeof RULES,
      severity: 'low',
      message: `${listOf([directives > 0 ? plural(directives, 'directive') : undefined, components > 0 ? plural(components, 'attribute-selector component') : undefined])} no template matches`,
      detail:
        'No template has the attributes their selector asks for (`[appTooltip]` is matched by `appTooltip`, a binding, `*appTooltip` or an output), and no file names the class (`hostDirectives`, a query, `inject()`). The tag and the attribute are not checked to sit on the same element, so a selector can only be called used wrongly, never unused; still, check a hit before deleting it.',
      files: byAttribute.slice(0, max).map((entry) => ({ path: entry.path, line: entry.line })),
      count: byAttribute.length,
    });
  }
  const bindings = context.unusedBindings;
  const unusedInputs = bindings?.filter((entry) => entry.kind === 'input') ?? [];
  const unusedOutputs = bindings?.filter((entry) => entry.kind === 'output') ?? [];
  if (bindings && bindings.length > 0) {
    findings.push({
      rule: 'unused-bindings' satisfies keyof typeof RULES,
      severity: 'low',
      message: `${listOf([unusedInputs.length > 0 ? plural(unusedInputs.length, 'input') : undefined, unusedOutputs.length > 0 ? plural(unusedOutputs.length, 'output') : undefined])} no template binds`,
      detail: `${bindings
        .slice(0, 3)
        .map((entry) => `\`${entry.owner}.${entry.name}\``)
        .join(', ')}${bindings.length > 3 ? ', …' : ''}. No template binds these by name, as an attribute, a property, a two-way or an event binding, and no code sets them with \`setInput\` or \`inputBinding\`. Names are compared across the whole repository, so an input called \`value\` counts as bound as soon as any template binds a \`value\`: the list can miss unused ones, but what it lists is unbound. Component inputs are not checked when the router binds inputs from the URL (\`withComponentInputBinding\`).`,
      files: bindings.slice(0, max).map((entry) => ({ path: entry.path, line: entry.line })),
      count: bindings.length,
    });
  }
  if (classGuards.length > 0) {
    findings.push({
      rule: 'class-guards' satisfies keyof typeof RULES,
      severity: 'low',
      message: `${plural(classGuards.length, 'class-based guard or interceptor', 'class-based guards and interceptors')}`,
      detail: `${[...new Set(classGuards.map((entry) => entry.kind))].join(', ')}. Functional guards (\`CanActivateFn\`, \`ResolveFn\`) and interceptors (\`HttpInterceptorFn\` with \`withInterceptors\`) are the current style: a function with \`inject()\` inside, no class, no provider. Class interceptors also need \`withInterceptorsFromDi()\` to keep working with \`provideHttpClient\`.`,
      files: classGuards.slice(0, max).map((entry) => ({ path: entry.path, line: entry.line })),
      count: classGuards.length,
    });
  }
  if (constructorInjections.length > 0) {
    findings.push({
      rule: 'constructor-injection' satisfies keyof typeof RULES,
      severity: 'low',
      message: `${plural(constructorInjections.length, 'class injects', 'classes inject')} through the constructor`,
      detail: `\`inject()\` is the current default (${plural(injectCalls, 'call')} already in the code). It works in field initialisers and functions, and it is what signal-based code expects. \`ng generate @angular/core:inject\` migrates constructors automatically.`,
      files: constructorInjections.slice(0, max).map((entry) => ({ path: entry.path, line: entry.line })),
      count: constructorInjections.length,
    });
  }

  const lazyShare = percent(lazy.length, routes);
  const grade: Grade =
    files.length === 0
      ? 'info'
      : // File size alone never makes the area poor: an app with every route lazy and no constructor injection was graded
        // poor for three long files, which read as the architecture being broken when it is a refactoring list.
        lazy.length === 0 && eager.length >= 10
        ? 'poor'
        : (routes >= 5 && eager.length > lazy.length) || veryLarge.length > 0
          ? 'fair'
          : 'good';
  return {
    id: 'architecture',
    title: 'Architecture',
    grade,
    summary:
      files.length === 0
        ? 'No application code to check.'
        : `${routes === 0 ? 'No routes found' : `${lazyShare}% of ${plural(routes, 'route')} lazy`}, ${plural(large.length, 'file')} over ${formatCount(LARGE_FILE)} lines, ${plural(constructorInjections.length, 'class', 'classes')} with constructor injection.`,
    metrics: [
      { label: 'Lazy routes', value: `${lazyShare}%`, hint: `${formatCount(lazy.length)} of ${formatCount(routes)}` },
      { label: 'Large files', value: formatCount(large.length), hint: `over ${formatCount(LARGE_FILE)} lines` },
      { label: 'Constructor injection', value: formatCount(constructorInjections.length), hint: `classes; ${formatCount(injectCalls)} inject() calls` },
      { label: 'Class guards', value: formatCount(classGuards.length), hint: 'and interceptors' },
      ...(unimported ? [{ label: 'Unused files', value: formatCount(unimported.length), hint: declarables ? `and ${plural(declarables.length, 'unused component or pipe', 'unused components and pipes')}` : 'nothing imports them' }] : []),
      churn
        ? { label: 'Hotspots', value: formatCount(hotspots.length), hint: `from ${plural(churn.commits, 'commit')} in the last year` }
        : { label: 'Hotspots', value: '-', hint: context.churn === 'shallow clone' ? 'shallow clone: no history (fetch-depth: 0)' : `${context.churn}` },
    ],
    findings,
    measures: [
      { id: 'eager-routes', label: 'Eagerly loaded routes', value: eager.length },
      { id: 'very-large-files', label: `Files over ${VERY_LARGE_FILE} lines`, value: veryLarge.length },
      { id: 'constructor-injection', label: 'Classes with constructor injection', value: constructorInjections.length },
      { id: 'class-guards', label: 'Class-based guards and interceptors', value: classGuards.length },
      { id: 'complex-functions', label: `Functions with a cognitive complexity above ${COMPLEXITY_THRESHOLD}`, value: complex.length },
      ...(unimported ? [{ id: 'unused-files', label: 'Files nothing imports', value: unimported.length }] : []),
      ...(declarables ? [{ id: 'unused-components', label: 'Components no template uses', value: unusedComponents.length }, { id: 'unused-pipes', label: 'Pipes no template uses', value: unusedPipes.length }] : []),
      // Only with --attribute-selectors, so a baseline taken without it never sees the measure appear or vanish.
      ...(declarables && context.attributeSelectors ? [{ id: 'unused-attribute-selectors', label: 'Directives and attribute selectors no template matches', value: byAttribute.length }] : []),
      ...(bindings ? [{ id: 'unused-inputs', label: 'Inputs no template binds', value: unusedInputs.length }, { id: 'unused-outputs', label: 'Outputs no template binds', value: unusedOutputs.length }] : []),
    ],
  };
}
