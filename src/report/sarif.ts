import type { CheckResult, Finding, Report, Severity } from '../types.js';
import { CHECKS_DOCS as DOCS, remainingCount } from './summary.js';

/** SARIF `level` per severity. `info` findings are hints about the run itself and are left out. */
const LEVELS: Record<Exclude<Severity, 'info'>, 'error' | 'warning' | 'note'> = { high: 'error', medium: 'warning', low: 'note' };

/**
 * The report as SARIF 2.1.0, the format GitHub code scanning (and Azure
 * DevOps, SonarQube, VS Code's SARIF viewer) reads. Uploaded with
 * `github/codeql-action/upload-sarif`, findings appear as annotations on the
 * lines of a pull request and in the repository's Security tab.
 *
 * One rule per check, not per finding. Before 2.6 findings had no stable id,
 * and a rule id is part of what GitHub matches an alert by: moving to one rule
 * per finding id would close every alert once and open it again, dismissals
 * lost. The finding id (`components.track-by-index`) goes into each result's
 * `properties.findingId` and its message instead, with how to silence it.
 *
 * One result per example location, because a viewer shows one annotation per
 * result. Only the examples are in the report (`--max-examples`, default 5),
 * so CI that wants every location raises it. A finding about the project as a
 * whole (an outdated Angular, a package that blocks the upgrade) has no file;
 * it is attached to `package.json`, since GitHub rejects a result without a
 * location. Paths stay relative to the analysed root, which is the repository
 * root in the usual setup; run from there for the annotations to land.
 */
export function renderSarif(report: Report): string {
  const checks = report.checks.filter((check) => check.findings.some(isReported));
  const sarif = {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [
      {
        tool: {
          driver: {
            name: report.tool.name,
            version: report.tool.version,
            semanticVersion: report.tool.version,
            informationUri: 'https://github.com/stefankuburovic/ng-checkup',
            rules: checks.map(rule),
          },
        },
        invocations: [{ executionSuccessful: true, endTimeUtc: report.generatedAt }],
        results: checks.flatMap((check) => check.findings.filter(isReported).flatMap((finding) => results(check, finding))),
      },
    ],
  };
  return `${JSON.stringify(sarif, null, 2)}\n`;
}

/** True for the findings that become SARIF results. */
function isReported(finding: Finding): finding is Finding & { severity: Exclude<Severity, 'info'> } {
  return finding.severity !== 'info';
}

/** The rule describing one check. */
function rule(check: CheckResult): Record<string, unknown> {
  return {
    id: check.id,
    name: check.title.replace(/[^A-Za-z0-9]+(.)?/g, (_, next: string | undefined) => (next ? next.toUpperCase() : '')),
    shortDescription: { text: check.title },
    fullDescription: { text: check.summary },
    helpUri: `${DOCS}#${check.id}`,
    properties: { tags: ['angular', 'maintainability'] },
  };
}

/** The SARIF results of one finding: one per example file, or one on `package.json`. */
function results(check: CheckResult, finding: Finding & { severity: Exclude<Severity, 'info'> }): Array<Record<string, unknown>> {
  const files = finding.files && finding.files.length > 0 ? finding.files : [{ path: 'package.json' }];
  const more = remainingCount(finding);
  const id = `${check.id}.${finding.rule}`;
  const text = [finding.message, finding.detail, more > 0 ? `${more} more location${more === 1 ? '' : 's'} not listed; raise --max-examples to report them all.` : undefined, `Finding id ${id} (${DOCS}#${id}). To silence one location, put \`ng-checkup-ignore-next-line ${id}: <reason>\` in a comment on the line above.`]
    .filter(Boolean)
    .join('\n\n');
  return files.map((file) => ({
    ruleId: check.id,
    level: LEVELS[finding.severity],
    message: { text },
    properties: { findingId: id },
    locations: [
      {
        physicalLocation: {
          artifactLocation: { uri: file.path, uriBaseId: '%SRCROOT%' },
          ...(file.line !== undefined ? { region: { startLine: file.line } } : {}),
        },
      },
    ],
  }));
}
