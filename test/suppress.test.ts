import { readFileSync } from 'node:fs';
import { runCheckup } from '../src/index.js';
import { CHECK_RULES, isKnownRule } from '../src/checks/rule-ids.js';
import { applySuppressions, ignoreCommentsIn } from '../src/suppress.js';
import type { CheckResult } from '../src/types.js';
import { removeTemp, writeTemp } from './helpers.js';

const component = (name: string, comment = '') =>
  `import { Component } from '@angular/core';\n@Component({ selector: 'app-${name}', template: '' })\nexport class ${name}Component {\n${comment ? `  ${comment}\n` : ''}  ngOnInit() { this.store.list$.subscribe(); }\n}\n`;

describe('ignoreCommentsIn', () => {
  it('reads the scope, the ids and the reason, in code, templates and stylesheets', () => {
    const text = [
      'const a = 1;',
      '// ng-checkup-ignore-next-line components.track-by-index: the list never changes order',
      '<!-- ng-checkup-ignore-next-line accessibility.images-without-alt, accessibility.unnamed-buttons: decorative -->',
      '/* ng-checkup-ignore-file components.hardcoded-colors: the brand palette itself */',
      '// ng-checkup-ignore-next-line security.dynamic-code',
    ].join('\n');
    expect(ignoreCommentsIn(text)).toEqual([
      { line: 2, scope: 'next-line', ids: ['components.track-by-index'], reason: 'the list never changes order' },
      { line: 3, scope: 'next-line', ids: ['accessibility.images-without-alt', 'accessibility.unnamed-buttons'], reason: 'decorative' },
      { line: 4, scope: 'file', ids: ['components.hardcoded-colors'], reason: 'the brand palette itself' },
      { line: 5, scope: 'next-line', ids: ['security.dynamic-code'] },
    ]);
    expect(ignoreCommentsIn('no comments here')).toEqual([]);
  });
});

describe('applySuppressions', () => {
  const checks: CheckResult[] = [
    {
      id: 'components',
      title: 'Components',
      grade: 'fair',
      summary: '',
      metrics: [],
      measures: [{ id: 'track-by-index', label: 'x', value: 3 }],
      findings: [
        { rule: 'track-by-index', severity: 'low', message: 'three loops', files: [{ path: 'a.html', line: 5 }, { path: 'b.html', line: 2 }, { path: 'c.ts' }], count: 3 },
        { rule: 'hardcoded-colors', severity: 'low', message: 'colours', files: [{ path: 'brand.scss', line: 9 }] },
      ],
    },
  ];

  it('takes out the named locations, keeps the rest and leaves measures alone', () => {
    const comments = new Map([
      ['a.html', [{ line: 4, scope: 'next-line' as const, ids: ['components.track-by-index'], reason: 'static list' }]],
      ['b.html', [{ line: 1, scope: 'next-line' as const, ids: ['components.track-by-index'] }]],
      ['brand.scss', [{ line: 1, scope: 'file' as const, ids: ['components.hardcoded-colors'], reason: 'the palette' }]],
    ]);
    const result = applySuppressions(checks, comments, (id) => isKnownRule(id));
    expect(result.checks[0]?.findings).toEqual([{ rule: 'track-by-index', severity: 'low', message: 'three loops', files: [{ path: 'b.html', line: 2 }, { path: 'c.ts' }], count: 2 }]);
    expect(result.checks[0]?.measures).toEqual(checks[0]?.measures);
    expect(result.suppressed).toEqual([
      { id: 'components.track-by-index', message: 'three loops', path: 'a.html', line: 5, reason: 'static list' },
      { id: 'components.hardcoded-colors', message: 'colours', path: 'brand.scss', line: 9, reason: 'the palette' },
    ]);
    // The comment without a reason silences nothing and is a problem.
    expect(result.problems).toEqual([{ path: 'b.html', line: 1, kind: 'no-reason' }]);
  });

  it('calls an id no check has a problem', () => {
    const result = applySuppressions(checks, new Map([['a.html', [{ line: 4, scope: 'next-line' as const, ids: ['components.track-index'], reason: 'typo' }]]]), (id) => isKnownRule(id));
    expect(result.suppressed).toEqual([]);
    expect(result.problems).toEqual([{ path: 'a.html', line: 4, kind: 'unknown-id', id: 'components.track-index' }]);
  });
});

describe('ignore comments in a run', () => {
  it('silences a finding at the next line, lists it with its reason, and keeps grades and measures', async () => {
    const root = writeTemp({
      'package.json': JSON.stringify({ name: 'app', dependencies: { '@angular/core': '^20.0.0' } }),
      'src/a.component.ts': component('A'),
      'src/b.component.ts': component('B', '// ng-checkup-ignore-next-line components.unended-subscriptions: the store completes on logout'),
      'src/c.component.ts': component('C', '// ng-checkup-ignore-next-line components.unended-subscriptions'),
    });
    try {
      const report = await runCheckup(root, { offline: true });
      const unended = report.checks.find((check) => check.id === 'components')?.findings.find((finding) => finding.rule === 'unended-subscriptions');
      expect(unended?.files?.map((file) => file.path)).toEqual(['src/a.component.ts', 'src/c.component.ts']);
      expect(report.suppressed).toEqual([{ id: 'components.unended-subscriptions', message: unended?.message, path: 'src/b.component.ts', line: 5, reason: 'the store completes on logout' }]);
      expect(report.checks.find((check) => check.id === 'components')?.measures?.find((measure) => measure.id === 'unended-subscriptions')?.value).toBe(3);

      const problem = report.checks.find((check) => check.id === 'version')?.findings.find((finding) => finding.rule === 'ignore-comments');
      expect(problem?.files).toEqual([{ path: 'src/c.component.ts', line: 4 }]);
      expect(problem?.message).toBe('1 `ng-checkup-ignore` comment with no reason');
    } finally {
      removeTemp(root);
    }
  });
});

describe('finding ids', () => {
  it('are kebab-case and all listed in docs/checks.md', () => {
    const text = readFileSync(new URL('../docs/checks.md', import.meta.url), 'utf8');
    const docs = text.slice(text.indexOf('## Finding ids'), text.indexOf('## Measures recorded'));
    const missing: string[] = [];
    for (const [check, rules] of Object.entries(CHECK_RULES)) {
      for (const rule of Object.keys(rules)) {
        expect(rule).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
        if (!docs.includes(`<a id="${check}.${rule}"></a>\`${check}.${rule}\``)) missing.push(`${check}.${rule}`);
      }
    }
    expect(missing).toEqual([]);
  });
});
