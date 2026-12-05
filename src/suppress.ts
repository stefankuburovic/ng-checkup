import type { CheckResult, FileRef, Finding } from './types.js';

/**
 * One `ng-checkup-ignore` comment, as written in a TypeScript file, a
 * template or a stylesheet:
 *
 *     // ng-checkup-ignore-next-line components.track-by-index: the list never changes order
 *     <!-- ng-checkup-ignore-next-line accessibility.missing-alt: decorative, aria-hidden on the parent -->
 *     /* ng-checkup-ignore-file components.hardcoded-colors: the brand palette itself *\/
 *
 * `next-line` silences the named findings at the line below the comment,
 * `file` silences them anywhere in the file, which is the only way for a
 * finding about a file as a whole (no line). The reason after the colon is
 * required: a comment without one silences nothing and is itself listed.
 */
export interface IgnoreComment {
  /** 1-based line of the comment itself. */
  line: number;
  scope: 'next-line' | 'file';
  /** Full ids, `checkId.rule`, as written. */
  ids: string[];
  /** Absent when the comment gives none. */
  reason?: string;
}

/** `{ ignores }` when the text has ignore comments, else nothing, so the facts of almost every file stay as they were. */
export function withIgnores(text: string): { ignores?: IgnoreComment[] } {
  const ignores = ignoreCommentsIn(text);
  return ignores.length > 0 ? { ignores } : {};
}

/** A finding location that an ignore comment took out of the report. */
export interface SuppressedFinding {
  /** Full id, `checkId.rule`. */
  id: string;
  /** The message of the finding it was taken from, as the report would have shown it. */
  message: string;
  path: string;
  line?: number;
  reason: string;
}

/** An ignore comment that silences nothing: no reason, or an id no check has. */
export interface IgnoreProblem {
  path: string;
  line: number;
  kind: 'no-reason' | 'unknown-id';
  /** The unknown id, for `unknown-id`. */
  id?: string;
}

const COMMENT = /ng-checkup-ignore-(next-line|file)\b(.*)$/;

/**
 * Every ignore comment in `text`, read line by line with a regular
 * expression, the way `lintExemptLines` reads eslint directives: they sit in
 * code, in inline templates and in stylesheets alike. The comment's own
 * closing `-->` or `*\/` is not part of the reason.
 */
export function ignoreCommentsIn(text: string): IgnoreComment[] {
  if (!text.includes('ng-checkup-ignore-')) return [];
  const comments: IgnoreComment[] = [];
  text.split('\n').forEach((content, index) => {
    const match = COMMENT.exec(content);
    if (!match) return;
    const rest = (match[2] ?? '').replace(/\s*(?:-->|\*\/).*$/, '');
    const colon = rest.indexOf(':');
    const idPart = colon === -1 ? rest : rest.slice(0, colon);
    const reason = colon === -1 ? '' : rest.slice(colon + 1).trim();
    const ids = idPart.split(/[\s,]+/).filter((id) => id.length > 0);
    comments.push({ line: index + 1, scope: match[1] === 'file' ? 'file' : 'next-line', ids, ...(reason.length > 0 ? { reason } : {}) });
  });
  return comments;
}

/**
 * Takes the locations that ignore comments name out of `checks`, uncapped,
 * and says what was taken and which comments silenced nothing. A finding
 * whose every location is silenced goes; one with locations left keeps them,
 * and its count drops by the ones taken. Grades and measures are left as they
 * are, so a silenced finding still counts in the baseline: a comment hides a
 * finding a team has judged, it does not make CI pass.
 *
 * `known` says whether a full id exists; an unknown one (a typo, a renamed
 * custom rule) is a problem rather than a silent no-op.
 */
export function applySuppressions(
  checks: CheckResult[],
  comments: Map<string, IgnoreComment[]>,
  known: (id: string) => boolean,
): { checks: CheckResult[]; suppressed: SuppressedFinding[]; problems: IgnoreProblem[] } {
  const problems: IgnoreProblem[] = [];
  for (const [path, list] of comments) {
    for (const comment of list) {
      if (comment.reason === undefined) problems.push({ path, line: comment.line, kind: 'no-reason' });
      for (const id of comment.ids) if (!known(id)) problems.push({ path, line: comment.line, kind: 'unknown-id', id });
    }
  }
  const suppressed: SuppressedFinding[] = [];
  const silencing = (id: string, file: FileRef): IgnoreComment | undefined =>
    comments.get(file.path)?.find((comment) => comment.reason !== undefined && comment.ids.includes(id) && (comment.scope === 'file' || (file.line !== undefined && comment.line + 1 === file.line)));
  const result = checks.map((check) => ({
    ...check,
    findings: check.findings.flatMap((finding): Finding[] => {
      if (!finding.files || finding.files.length === 0) return [finding];
      const id = `${check.id}.${finding.rule}`;
      const kept: FileRef[] = [];
      for (const file of finding.files) {
        const comment = silencing(id, file);
        if (comment?.reason === undefined) kept.push(file);
        else suppressed.push({ id, message: finding.message, path: file.path, ...(file.line !== undefined ? { line: file.line } : {}), reason: comment.reason });
      }
      if (kept.length === finding.files.length) return [finding];
      if (kept.length === 0) return [];
      const removed = finding.files.length - kept.length;
      return [{ ...finding, files: kept, count: Math.max(kept.length, (finding.count ?? finding.files.length) - removed) }];
    }),
  }));
  return { checks: result, suppressed, problems };
}

/** Caps every finding's examples at `maxExamples` again, after a run that collected them uncapped. */
export function capExamples(checks: CheckResult[], maxExamples: number): CheckResult[] {
  return checks.map((check) => ({
    ...check,
    findings: check.findings.map((finding) => (finding.files && finding.files.length > maxExamples ? { ...finding, files: finding.files.slice(0, maxExamples), count: Math.max(finding.count ?? 0, finding.files.length) } : finding)),
  }));
}

/** The finding that lists ignore comments which silence nothing, or undefined when every comment is sound. */
export function ignoreProblemFinding(problems: IgnoreProblem[], maxExamples: number): Finding | undefined {
  if (problems.length === 0) return undefined;
  const files = [...new Map(problems.map((problem) => [`${problem.path}:${problem.line}`, { path: problem.path, line: problem.line }])).values()];
  const noReason = problems.some((problem) => problem.kind === 'no-reason');
  const unknown = [...new Set(problems.flatMap((problem) => (problem.id ? [problem.id] : [])))];
  const what = [noReason ? 'no reason' : undefined, unknown.length > 0 ? `an unknown id (${unknown.slice(0, 3).map((id) => `\`${id}\``).join(', ')}${unknown.length > 3 ? ', ...' : ''})` : undefined].filter(Boolean).join(' or ');
  return {
    rule: 'ignore-comments',
    severity: 'low',
    message: `${files.length === 1 ? '1 `ng-checkup-ignore` comment' : `${files.length} \`ng-checkup-ignore\` comments`} with ${what}`,
    detail: 'An ignore comment names the full id of a finding and says why after a colon, for example `// ng-checkup-ignore-next-line components.track-by-index: the list never changes order`, or `<!-- ... -->` in a template. Without a reason it silences nothing, so a finding is never hidden without a word on why. The ids are listed in docs/checks.md.',
    files: files.slice(0, maxExamples),
    count: files.length,
  };
}
