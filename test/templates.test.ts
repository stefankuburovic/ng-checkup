import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseCliArguments, resolveSettings } from '../src/cli.js';
import { parseConfig } from '../src/config.js';
import { runCheckup } from '../src/index.js';
import { renderHtml } from '../src/report/html.js';
import { loadReportCss } from '../src/report/report-css.js';
import { REPORT_TEMPLATES } from '../src/report/template.js';
import { TOOLS_SCRIPT } from '../src/report/tools.js';
import type { Report } from '../src/types.js';
import { fixture, nxWorkspace, removeTemp, writeTemp } from './helpers.js';

/** The words of a page, without its styles and script. */
const wordsOf = (html: string): string[] => html.replace(/<(style|script)>[\s\S]*?<\/\1>/g, ' ').replace(/<[^>]+>/g, ' ').split(/\s+/).filter(Boolean).sort();
const anchors = (html: string, ...ids: string[]): number[] => ids.map((id) => html.indexOf(`id="${id}"`));

describe('report templates', () => {
  let report: Report;
  beforeAll(async () => {
    report = await runCheckup(fixture('legacy-app'), { offline: true, plan: true });
  });

  it('hold the same content: a template only adds its own headings', () => {
    const base = wordsOf(renderHtml(report));
    const added = 'Details for the team Every area with its measures and findings. An area opens to its findings.'.split(' ');
    expect(wordsOf(renderHtml(report, { template: 'executive' }))).toEqual([...base, ...added].sort());
    expect(wordsOf(renderHtml(report, { template: 'print' }))).toEqual(base);
  });

  it('give every id once, and every link in the page a target', () => {
    for (const template of REPORT_TEMPLATES) {
      const html = renderHtml(report, { template });
      const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]!);
      expect(new Set(ids).size, template).toBe(ids.length);
      for (const [, target] of html.matchAll(/<a [^>]*href="#([^"]+)"/g)) expect(ids, `${template} #${target}`).toContain(target);
    }
  });

  it('executive puts the priorities before the areas of the overview and folds each area', () => {
    const html = renderHtml(report, { template: 'executive' });
    const [priorities, areas] = anchors(html, 'priorities', 'ov-areas-h');
    expect(priorities).toBeLessThan(areas!);
    expect(html).toContain('<details class="check-body"><summary><div class="check-head">');
    const standard = renderHtml(report);
    expect(standard).not.toContain('<details class="check-body">');
    expect(anchors(standard, 'priorities')[0]).toBeGreaterThan(anchors(standard, 'ov-areas-h')[0]!);
  });

  it('executive puts the plan before the projects of a workspace, default after them', async () => {
    const root = nxWorkspace();
    try {
      const workspace = await runCheckup(root, { offline: true, plan: true });
      const order = (template: 'default' | 'executive') => anchors(renderHtml(workspace, { template }), 'projects', 'plan-title');
      expect(order('default')[0]).toBeLessThan(order('default')[1]!);
      expect(order('executive')[0]).toBeGreaterThan(order('executive')[1]!);
    } finally {
      removeTemp(root);
    }
  });

  it('print has its contents on the page, and a client report is print with a cover and no filter bar', () => {
    const html = renderHtml(report, { template: 'print' });
    expect(html).toContain('<body data-template="print">');
    expect(html).toContain('class="toc toc-inline"');
    const client = renderHtml({ ...report, client: { name: 'Acme' } }, { template: 'executive' });
    expect(client).toContain('<body data-template="print">');
    expect(client).toContain('class="cover"');
    expect(client).not.toContain('<script');
    expect(client).not.toContain('id="report-tools"');
  });

  it('come from the flag, then the config, then the default', () => {
    const settings = (argv: string[], config: object) => {
      const parsed = parseCliArguments(argv, {}, false);
      if (typeof parsed === 'string') throw new Error('expected arguments');
      return resolveSettings(parsed, parseConfig(config as Record<string, unknown>, 'config'), '/repo');
    };
    expect(settings([], {}).html.template).toBe('default');
    expect(settings([], { template: 'executive', reportCss: 'brand.css' })).toMatchObject({ html: { template: 'executive' }, reportCss: '/repo/brand.css' });
    expect(settings(['--template', 'Print', '--report-css', 'x.css'], { template: 'executive', reportCss: 'brand.css' })).toMatchObject({ html: { template: 'print' }, reportCss: resolve('x.css') });
    expect(() => parseConfig({ template: 'fancy' }, 'config')).toThrow('template must be one of default, executive, print');
    expect(() => parseConfig({ reportCss: '' }, 'config')).toThrow('reportCss must be a file path');
    expect(() => parseCliArguments(['--template', 'fancy'], {}, false)).toThrow('--template takes default, executive, print');
    expect(() => parseCliArguments(['--template', 'executive', '--client', 'Acme'], {}, false)).toThrow('cannot be combined');
    expect(parseCliArguments(['--template', 'print', '--client', 'Acme'], {}, false)).toMatchObject({ template: 'print' });
  });
});

describe('the filter bar', () => {
  it('is hidden until its script runs, lists what there is, and is allowed by hash alone', async () => {
    const html = renderHtml(await runCheckup(fixture('legacy-app'), { offline: true }));
    expect(html).toMatch(/<div class="rt" id="report-tools"[^>]* hidden>/);
    expect(html).toContain('<option value="testing">');
    const script = /<script>([\s\S]*?)<\/script>/.exec(html)![1]!;
    expect(script).toBe(TOOLS_SCRIPT);
    expect(html).toContain(`script-src 'sha256-${createHash('sha256').update(script).digest('base64')}'`);
    expect(() => new Function(script)).not.toThrow();
    // Text of the analysed repository must never be parsed as markup.
    expect(script).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|fetch\(|eval\(/);
  });

  it('is left out, script included, when nothing was found', async () => {
    const report = await runCheckup(fixture('legacy-app'), { offline: true });
    const html = renderHtml({ ...report, checks: report.checks.map((check) => ({ ...check, findings: [] })) });
    expect(html).not.toContain('<script');
    expect(html).toContain("script-src 'none'");
  });
});

describe('--report-css', () => {
  let root: string;
  afterEach(() => removeTemp(root));

  it('embeds the logo and refuses whatever would be loaded from outside', () => {
    root = writeTemp({
      'brand.css': ':root { --accent: #0a7; --report-logo: url(img/logo.svg); }',
      'img/logo.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
      'remote.css': 'a { background: url("https://example.com/x.png") }',
      'relative.css': 'a { background: url(//example.com/x.png) }',
      'import.css': '@import "other.css";',
      'secret.css': 'a { background: url(../.env) }',
      'missing.css': 'a { background: url(gone.png) }',
      'comment.css': '/* url(https://example.com/x.png) */ a { color: red }',
    });
    expect(loadReportCss(join(root, 'brand.css'))).toContain(`--report-logo: url("data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64')}")`);
    expect(loadReportCss(join(root, 'comment.css'))).toContain('color: red');
    expect(() => loadReportCss(join(root, 'remote.css'))).toThrow('loads nothing');
    expect(() => loadReportCss(join(root, 'relative.css'))).toThrow('loads nothing');
    expect(() => loadReportCss(join(root, 'import.css'))).toThrow('@import');
    expect(() => loadReportCss(join(root, 'secret.css'))).toThrow('not an image or a font');
    expect(() => loadReportCss(join(root, 'missing.css'))).toThrow('not found');
    expect(() => loadReportCss(join(root, 'none.css'))).toThrow('Report stylesheet not found');
  });

  it('comes last, cannot close its element, and adds a logo only when it sets one', async () => {
    root = writeTemp({});
    const report = await runCheckup(fixture('legacy-app'), { offline: true });
    const plain = renderHtml(report, { css: 'a::after { content: "</style><script>x()</script>" }' });
    expect(plain).not.toContain('</style><script>x()');
    expect(plain).not.toContain('class="report-logo"');
    const branded = renderHtml(report, { css: ':root { --accent: #0a7; --report-logo: url("data:image/svg+xml;base64,AA==") }' });
    expect(branded).toContain('<div class="report-logo"></div>');
    expect(branded.indexOf('--accent: #0a7')).toBeGreaterThan(branded.lastIndexOf('.toc a[href='));
    expect(renderHtml({ ...report, client: { name: 'Acme' } }, { css: ':root { --report-logo: none }' })).toContain('<div class="report-logo"></div>');
  });

  it('is read from the config beside it, and a missing one stops the run', () => {
    root = writeTemp({
      'package.json': JSON.stringify({ dependencies: { '@angular/core': '~20.0.0' } }),
      'src/a.ts': 'export const a: any = 1;',
      'ng-checkup.config.json': JSON.stringify({ template: 'executive', reportCss: 'brand.css', reports: ['r.html'] }),
      'brand.css': ':root { --accent: #00aa77 }',
    });
    const run = (...argv: string[]) => spawnSync(process.execPath, [resolve('dist/cli.js'), root, '--offline', '--no-color', ...argv], { encoding: 'utf8' });
    expect(run().status).toBe(0);
    const html = readFileSync(join(root, 'r.html'), 'utf8');
    expect(html).toContain('data-template="executive"');
    expect(html).toContain('--accent: #00aa77');
    const missing = run('--report-css', join(root, 'gone.css'));
    expect(missing.status).toBe(2);
    expect(missing.stderr).toContain('Report stylesheet not found');
  }, 30_000);
});

describe('on paper', () => {
  let root: string;
  afterEach(() => removeTemp(root));

  it('breaks a project folder after a slash and keeps a table row on one page, in every template', async () => {
    root = nxWorkspace();
    const report = await runCheckup(root, { offline: true });
    const folder = report.projects!.find((project) => project.root.includes('/'))!.root;
    for (const template of REPORT_TEMPLATES) {
      const html = renderHtml(report, { template });
      expect(html).toContain(`<code class="project-root">${folder.replaceAll('/', '/<wbr>')}</code>`);
      expect(html).toMatch(/@media print \{[^@]*\btr \{ break-inside: avoid; \}/);
    }
  });
});
