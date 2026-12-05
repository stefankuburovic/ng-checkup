import type { CheckResult, FileRef, Finding, Grade } from '../types.js';
import { reportPath, type ConfigLocation } from '../workspace.js';
import { applicationFiles, formatCount, plural, type AnalysisContext } from './context.js';

/** Stable ids of this check's findings (`<checkId>.<rule>`), for suppression comments, SARIF and docs/checks.md. Never rename one: a rename breaks every comment that names it. */
export const RULES = {
  'strict-null-checks-off': '`strictNullChecks` is off',
  'strict-templates-off': '`strictTemplates` is off',
  'no-implicit-any-off': '`noImplicitAny` is off',
  'explicit-any': 'Explicit `any` in application code',
  'suppressed-any': 'Explicit `any` kept on purpose under an eslint-disable',
  'non-null-assertions': 'Non-null assertions (`x!`)',
  'ts-suppressions': '`@ts-ignore` and `@ts-expect-error` comments',
  'template-any-casts': '`$any()` casts in templates',
  'untyped-form-files': 'Files importing `UntypedForm*` classes',
} as const satisfies Record<string, string>;

/**
 * Explicit `any` per 1 000 lines of application code above which the count is
 * a `medium` finding rather than a `low` one. Two per thousand lines is roughly
 * one per large component: past that, `any` is a habit rather than an exception.
 */
const ANY_DENSITY_THRESHOLD = 2;

/**
 * How much of the code the compiler actually checks: the strictness flags of
 * the application tsconfig, and the escape hatches the code uses to get
 * around them.
 *
 * `strictNullChecks` and `strictTemplates` carry the grade. They are the two
 * flags whose absence lets the most common runtime errors through (an
 * `undefined` dereference, a mistyped template binding), and both are the
 * ones large codebases most often have switched off because turning them on
 * is a campaign rather than an edit.
 */
export function typeSafetyCheck(context: AnalysisContext): CheckResult {
  const options = context.appCompilerOptions;
  const angular = context.angularCompilerOptions;
  const hasConfig = context.workspace.appTsconfig !== undefined;

  // What an absent flag means changed: `strict` is on by default from
  // TypeScript 6, and `strictTemplates` from Angular 22 (17 to 21 default to
  // false). A brand-new Angular 22 project sets neither and is fully strict,
  // so reading only what the tsconfig says would grade it poor.
  const typescriptMajor = context.workspace.typescriptMajor;
  const angularMajor = context.workspace.angular.major;
  const strictByDefault = typescriptMajor !== undefined && typescriptMajor >= 6;
  const strictTemplatesByDefault = angularMajor !== undefined && angularMajor >= 22;
  const strictNullChecks = options.strictNullChecks ?? options.strict ?? strictByDefault;
  const noImplicitAny = options.noImplicitAny ?? options.strict ?? strictByDefault;
  const explicitStrictTemplates = angular['strictTemplates'];
  const strictTemplates = typeof explicitStrictTemplates === 'boolean' ? explicitStrictTemplates : strictTemplatesByDefault;
  /** "default in TypeScript 6" when the value was not written down, so the reader knows where it came from. */
  const source = (written: boolean, origin: string): string | undefined => (written ? undefined : `default in ${origin}`);
  const strictWritten = options.strict !== undefined;

  const application = applicationFiles(context);
  const linesOfCode = application.reduce((sum, file) => sum + file.linesOfCode, 0);
  const anyCount = application.reduce((sum, file) => sum + file.anyLines.length, 0);
  const anyDensity = linesOfCode === 0 ? 0 : (anyCount / linesOfCode) * 1000;
  // `any` a lint directive exempts: what the team decided to keep, reported apart so the count above matches its own `no-explicit-any`.
  const exemptFiles = application.filter((file) => file.suppressedAnyLines.length > 0).sort((left, right) => right.suppressedAnyLines.length - left.suppressedAnyLines.length);
  const exemptAny = exemptFiles.reduce((sum, file) => sum + file.suppressedAnyLines.length, 0);
  const nonNull = application.reduce((sum, file) => sum + file.nonNullLines.length, 0);
  const suppressions = context.sources.reduce((sum, file) => sum + file.typeSuppressions, 0);
  const templateAnyCasts = context.templates.reduce((sum, template) => sum + template.stats.anyCasts, 0);
  const untypedForms = application.filter((file) =>
    file.imports.some((fact) => fact.specifier === '@angular/forms' && fact.bindings.some((binding) => binding.imported.startsWith('Untyped'))),
  );

  /**
   * The tsconfig line that decides a flag, as the finding's location, so the
   * editor extension and SARIF annotations land on it rather than on
   * `package.json`. Empty when the flag is decided outside the analysed root.
   */
  const at = (location: ConfigLocation | undefined): { files?: FileRef[] } => {
    const path = location && reportPath(context.workspace, location.file);
    return path ? { files: [{ path, ...(location.line !== undefined ? { line: location.line } : {}) }] } : {};
  };
  const flags = context.workspace.strictFlags;

  const findings: Finding[] = [];
  if (hasConfig && !strictNullChecks) {
    findings.push({
      rule: 'strict-null-checks-off' satisfies keyof typeof RULES,
      severity: 'high',
      message: '`strictNullChecks` is off',
      ...at(flags?.strictNullChecks),
      detail:
        'Every value that may be `null` or `undefined` is typed as if it never is, so the most common runtime error in an Angular app is invisible to the compiler. In a large codebase switching it on is staged: a separate tsconfig that checks one folder at a time, with a count that may only go down.',
    });
  }
  if (hasConfig && !strictTemplates) {
    findings.push({
      rule: 'strict-templates-off' satisfies keyof typeof RULES,
      severity: 'high',
      message: '`strictTemplates` is off',
      ...at(flags?.strictTemplates),
      detail: 'Template bindings are only loosely type-checked: a wrong input type, a misspelled output payload or a possibly-undefined value passed to a component compiles and fails at runtime. Turning it on typically surfaces a batch of real bugs alongside the type noise.',
    });
  }
  if (hasConfig && !noImplicitAny) {
    findings.push({
      rule: 'no-implicit-any-off' satisfies keyof typeof RULES,
      severity: 'medium',
      message: '`noImplicitAny` is off',
      detail: 'An unannotated parameter silently becomes `any`, and no lint rule that counts the word `any` can see it.',
      ...at(flags?.noImplicitAny),
    });
  }
  if (anyCount > 0) {
    const examples = application.filter((file) => file.anyLines.length > 0).sort((left, right) => right.anyLines.length - left.anyLines.length);
    findings.push({
      rule: 'explicit-any' satisfies keyof typeof RULES,
      severity: anyDensity > ANY_DENSITY_THRESHOLD ? 'medium' : 'low',
      message: `${formatCount(anyCount)} explicit \`any\` in application code (${anyDensity.toFixed(1)} per 1 000 lines)`,
      detail: 'Files with the most are listed first. Each `any` switches type checking off for everything that flows through it.',
      files: examples.slice(0, context.maxExamples).map((file) => ({ path: file.path, line: file.anyLines[0] })),
      count: examples.length,
    });
  }
  if (exemptAny > 0) {
    findings.push({
      rule: 'suppressed-any' satisfies keyof typeof RULES,
      severity: 'info',
      message: `${formatCount(exemptAny)} more \`any\` on lines with an eslint-disable for \`no-explicit-any\``,
      detail: `Left out of the count${anyCount > 0 ? ' above' : ''}, the way \`no-explicit-any\` leaves them out, so the two numbers agree: these are the ones the code says are on purpose (a disable comment on the line, the line before, or a disable/enable block around it). They still switch type checking off where they stand, so each disable is worth a reason after \`--\`.`,
      files: exemptFiles.slice(0, context.maxExamples).map((file) => ({ path: file.path, line: file.suppressedAnyLines[0] })),
      count: exemptFiles.length,
    });
  }
  if (nonNull > 0) {
    findings.push({ rule: 'non-null-assertions' satisfies keyof typeof RULES, severity: 'low', message: `${plural(nonNull, 'non-null assertion')} (\`x!\`) in application code`, detail: 'Each tells the compiler a value cannot be `null` without proving it; under `strictNullChecks` they are where the remaining null errors hide.' });
  }
  if (suppressions > 0) {
    findings.push({ rule: 'ts-suppressions' satisfies keyof typeof RULES, severity: 'low', message: `${plural(suppressions, '`@ts-ignore` / `@ts-expect-error` comment')}`, detail: 'Each switches off checking for the next line, including errors nobody has seen yet.' });
  }
  if (templateAnyCasts > 0) {
    findings.push({ rule: 'template-any-casts' satisfies keyof typeof RULES, severity: 'low', message: `${plural(templateAnyCasts, '`$any()` cast')} in templates`, detail: 'The template equivalent of `as any`; usually a sign the component exposes a type the template cannot narrow.' });
  }
  if (untypedForms.length > 0) {
    findings.push({
      rule: 'untyped-form-files' satisfies keyof typeof RULES,
      severity: 'low',
      message: `${plural(untypedForms.length, 'file')} ${untypedForms.length === 1 ? 'imports' : 'import'} \`UntypedForm*\` classes`,
      detail: 'Typed reactive forms exist since Angular 14. The `Untyped*` aliases were the escape hatch `ng update` inserted so the upgrade would compile; each is a form whose values are still `any`.',
      files: untypedForms.slice(0, context.maxExamples).map((file) => ({ path: file.path })),
      count: untypedForms.length,
    });
  }

  const grade: Grade = !hasConfig
    ? 'info'
    : !strictNullChecks && !strictTemplates
      ? 'poor'
      : !strictNullChecks || !strictTemplates || !noImplicitAny || anyDensity > ANY_DENSITY_THRESHOLD
        ? 'fair'
        : 'good';

  const on = (flag: boolean): string => (flag ? 'on' : 'off');
  return {
    id: 'type-safety',
    title: 'Type safety',
    grade,
    summary: hasConfig
      ? `strictNullChecks ${on(strictNullChecks)}, strictTemplates ${on(strictTemplates)}, ${formatCount(anyCount)} explicit any.`
      : 'No application tsconfig found.',
    metrics: [
      { label: 'strictNullChecks', value: on(strictNullChecks), hint: source(options.strictNullChecks !== undefined || strictWritten, `TypeScript ${typescriptMajor ?? '?'}`) },
      { label: 'strictTemplates', value: on(strictTemplates), hint: source(typeof explicitStrictTemplates === 'boolean', `Angular ${angularMajor ?? '?'}`) },
      { label: 'noImplicitAny', value: on(noImplicitAny), hint: source(options.noImplicitAny !== undefined || strictWritten, `TypeScript ${typescriptMajor ?? '?'}`) },
      { label: 'Explicit any', value: formatCount(anyCount), hint: `${anyDensity.toFixed(1)} per 1 000 lines${exemptAny > 0 ? `; ${formatCount(exemptAny)} more under eslint-disable` : ''}` },
      { label: 'Non-null assertions', value: formatCount(nonNull) },
    ],
    findings,
    measures: [
      ...(hasConfig ? [{ id: 'strict-flags-off', label: 'strictNullChecks / strictTemplates / noImplicitAny off', value: [strictNullChecks, strictTemplates, noImplicitAny].filter((flag) => !flag).length }] : []),
      { id: 'explicit-any', label: 'Explicit any in application code', value: anyCount },
      { id: 'non-null-assertions', label: 'Non-null assertions (x!)', value: nonNull },
      { id: 'ts-suppressions', label: '@ts-ignore / @ts-expect-error comments', value: suppressions },
      { id: 'template-any-casts', label: '$any() casts in templates', value: templateAnyCasts },
      { id: 'untyped-form-files', label: 'Files importing UntypedForm*', value: untypedForms.length },
    ],
  };
}
