/**
 * The shapes every check produces and every report renderer consumes.
 *
 * Kept in one dependency-free file so the renderers never import a check and a
 * check never imports a renderer: a check only describes what it found, and the
 * terminal, Markdown, HTML and JSON outputs decide independently how to show it.
 */

/**
 * How a check judges the area it looked at.
 *
 * `info` means the check had nothing to grade, either because the codebase has
 * none of what it measures (no components, no tests) or because a required
 * input was missing (no `node_modules`). It never counts against the codebase.
 */
export type Grade = 'good' | 'fair' | 'poor' | 'info';

/**
 * How urgent a single finding is. `high` findings are lifted into the
 * "top priorities" list at the head of every report.
 */
export type Severity = 'high' | 'medium' | 'low' | 'info';

/** A source location, relative to the analysed root and always with `/` separators. */
export interface FileRef {
  path: string;
  /** 1-based; absent when the finding concerns the file as a whole. */
  line?: number;
}

/** One headline number shown in a check's metric grid. */
export interface Metric {
  label: string;
  value: string | number;
  /** A short qualifier rendered under the value, such as "of 214 components". */
  hint?: string;
}

/**
 * A count where lower is better, under a stable id: what a baseline records
 * and later compares. Only things the code controls are measures, which is
 * why the number of majors behind is not one: it grows when Angular ships,
 * not when the code gets worse, and a baseline on it would fail CI twice a
 * year for nothing.
 */
export interface Measure {
  /** Unique within its check; the baseline key is `checkId.measureId`. */
  id: string;
  label: string;
  value: number;
}

/** One thing a check wants a reader to act on, or at least to know. */
export interface Finding {
  /**
   * Stable id of this kind of finding within its check, kebab-case
   * (`track-by-index`); `checkId.rule` is the full id that suppression
   * comments, SARIF and docs/checks.md use. It names the kind, never one
   * occurrence: the same rule on every repository and every run, whatever
   * the message's numbers. When the finding counts a measure, it is that
   * measure's id. Each check module lists its rules in an exported `RULES`.
   */
  rule: string;
  severity: Severity;
  /** One line, readable without the detail. Backticks mark code, as in Markdown; nothing else is markup. */
  message: string;
  /** Why it matters and what fixing it involves. Same markup rule as `message`. */
  detail?: string;
  /**
   * Example locations, already capped at `maxExamples`. `count` holds the real
   * total, so a renderer can say "and 40 more".
   */
  files?: FileRef[];
  count?: number;
}

/** What one check returns. */
export interface CheckResult {
  /** Stable machine id, used by `--fail-on` and in the JSON output. */
  id: string;
  title: string;
  grade: Grade;
  /** One sentence shown next to the grade in every format. */
  summary: string;
  metrics: Metric[];
  findings: Finding[];
  /** Absent when the check had nothing to measure (graded `info` for lack of input). */
  measures?: Measure[];
}

/** The `ng-checkup` result as a whole, which is also the JSON output schema. */
export interface Report {
  tool: { name: string; version: string };
  /** ISO 8601. */
  generatedAt: string;
  root: string;
  project: {
    name: string;
    kind: WorkspaceKind;
    angularVersion?: string;
    sourceFiles: number;
    templateFiles: number;
    linesOfCode: number;
    /** Files written by a code generator, left out of every count of application code. Absent when there are none. */
    generatedFiles?: number;
    /**
     * JavaScript files with AngularJS code (Primo VE packages included), tests
     * left out; their lines are part of `linesOfCode`. Absent when there are none.
     */
    javascriptFiles?: number;
    /** The subfolder the Angular workspace was read from, when it is not the root (see `resolveWorkspace`). */
    workspaceFolder?: string;
  };
  checks: CheckResult[];
  /** Set by a `--since` run: what the findings were narrowed to. */
  since?: import('./since.js').SinceInfo;
  /**
   * Finding locations taken out by `ng-checkup-ignore` comments, with their
   * reasons. Absent when none were. Grades, score and measures still count
   * them, so the baseline sees them as before.
   */
  suppressed?: import('./suppress.js').SuppressedFinding[];
  durationMs: number;
  /**
   * The comparison with the committed baseline, when the run had one. Set by
   * the CLI (or by the caller, through `compareWithBaseline`), never by
   * `runCheckup`, which reads nothing it was not given.
   */
  baseline?: import('./baseline.js').BaselineComparison;
  /** The upgrade plan to the latest Angular, when asked for (`--plan`) and there is a gap. */
  plan?: import('./plan.js').UpgradePlan;
  /**
   * The migration plan from AngularJS, when asked for (`--plan`) and the
   * repository has AngularJS code or packages. In a hybrid app on an old
   * Angular it comes with `plan` as well: the migration names the Angular
   * upgrade as one of its steps.
   */
  migration?: import('./migration.js').MigrationPlan;
  /**
   * Set for a client report (`--client`): who it is for, who prepared it, and
   * the consultant's notes in Markdown. The HTML report then opens with a
   * cover, a management summary and the roadmap, and moves the area-by-area
   * detail to an appendix.
   */
  client?: { name: string; preparedBy?: string; notes?: string };
  /**
   * The score and measures month by month from git (`--client … --history`),
   * shown in the client report as "How the code got here". Attached by the
   * CLI after the run, since collecting it runs the checkup once per month.
   */
  history?: import('./history.js').HistoryReport;
  /**
   * The largest application's initial bundle from the build's stats file,
   * in bytes. Undefined without a stats file. Kept raw for the trend, which
   * follows bundle size from run to run.
   */
  bundle?: { initialBytes: number; project?: string };
  /** How the score, the bundle and the measures moved over the last 30 days (`--trend`). Attached by the CLI. */
  trend?: import('./trend.js').TrendSummary;
  /**
   * One row per project that owns source files, worst score first. Present
   * only for a whole-workspace run of a workspace with two or more projects.
   */
  projects?: ProjectSummary[];
}

/**
 * How the repository is organised. It decides where project configuration is
 * read from: `angular.json` for the Angular CLI, the `project.json` files for
 * Nx. A repository with neither is still analysed, its builders are just unknown.
 */
export type WorkspaceKind = 'angular-cli' | 'nx' | 'unknown';

/** Options shared by the CLI and the programmatic API. */
export interface CheckupOptions {
  /**
   * Skip the npm registry lookup of the latest Angular version. The version
   * check then compares against the newest major this release of the tool
   * knows about and says so.
   */
  offline?: boolean;
  /** How many example locations a finding lists. Defaults to 5. */
  maxExamples?: number;
  /** Paths to leave out, as in the config file's `ignore` (see `ignoreMatcher`). */
  ignore?: string[];
  /** Package names the unused-dependencies finding leaves out, as in the config file's `ignoreDependencies`; `@scope/*` names a scope. */
  ignoreDependencies?: string[];
  /** Add an upgrade plan from the installed Angular to the latest major. */
  plan?: boolean;
  /**
   * Also look for directives, and components with an attribute selector
   * (`[appTooltip]`, `button[mat-button]`), that no template matches, and
   * inputs and outputs no template binds (`--attribute-selectors`). Off by default: matching attributes is looser
   * than matching tags, so it reports under a measure of its own and a
   * baseline taken without it is not disturbed.
   */
  attributeSelectors?: boolean;
  /**
   * Check ids to keep (`--only security,testing`); all others are left out of
   * the report and the score. Validated against `CHECK_IDS`.
   */
  only?: string[];
  /** Check ids to leave out of the report and the score (`--skip bundle`). */
  skip?: string[];
  /**
   * The team's own rules, as `rules` in the config file (validate raw input
   * with `parseRules`). They become the custom-rules area, never graded, one
   * baseline measure per rule.
   */
  rules?: import('./rules.js').CustomRule[];
  /**
   * Compare the imports with the next Angular major's typings (default true).
   * The corpus turns it off: which release of the next major is "the latest"
   * moves with every patch Angular publishes, and a snapshot must not.
   */
  compareNextMajor?: boolean;
  /** Reuse results between runs (`--watch`); see `createAnalysisCache`. */
  cache?: import('./cache.js').AnalysisCache;
  /**
   * Analyse one project of the workspace, by its name in `angular.json` or
   * `project.json`: only the files it owns, with its own tsconfig and targets.
   * Throws, listing the names, when there is no such project.
   */
  project?: string;
  /**
   * `--since <ref>`: keep only the findings that name a file changed since
   * the merge base of `ref` and `HEAD` (see `narrowToChanged`). Grades,
   * score and measures stay the whole repository's.
   */
  since?: string;
  /**
   * `--staged`: keep only the findings that name a file staged for commit,
   * for a pre-commit hook. Like `since`, grades, score and measures stay the
   * whole repository's. Not together with `since`.
   */
  staged?: boolean;
}

/**
 * One project's row in the per-project breakdown of a multi-project
 * workspace. Graded on the code checks only: the Angular version and the
 * third-party packages are shared by every project of the workspace, so they
 * would give every row the same mark and hide the differences the table is for.
 */
export interface ProjectSummary {
  name: string;
  /** Relative to the analysed root, `/`-separated. */
  root: string;
  type: 'application' | 'library' | 'unknown';
  sourceFiles: number;
  linesOfCode: number;
  /** As `overallScore`, over this project's code checks. Undefined when none was graded. */
  score?: number;
  /** Grade per check id. */
  grades: Record<string, Grade>;
  /** Number of `high` findings across its checks. */
  highFindings: number;
  /**
   * Its code checks' measures under their baseline key (`checkId.measureId`),
   * the same numbers a `--project` run of it reports. `ng-checkup baseline`
   * records them per project.
   */
  measures: Record<string, number>;
}
