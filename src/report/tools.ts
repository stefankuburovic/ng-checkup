import { createHash } from 'node:crypto';
import { formatCount, plural } from '../checks/context.js';
import type { Report, Severity } from '../types.js';
import { escape } from './escape.js';
import { severityLabel } from './summary.js';

const SEVERITIES: readonly Severity[] = ['high', 'medium', 'low', 'info'];

/**
 * The bar above the areas: search, severity, area, and the view by file.
 *
 * It is written `hidden` and only the script shows it, so where scripts do
 * not run (a webview, a mail preview) the report is the plain page, complete
 * and without controls that do nothing.
 */
export function reportTools(report: Report): string {
  const findings = report.checks.flatMap((check) => check.findings);
  if (findings.length === 0) return '';
  const present = SEVERITIES.filter((severity) => findings.some((finding) => finding.severity === severity));
  const areas = report.checks.filter((check) => check.findings.length > 0);
  return `<div class="rt" id="report-tools" role="search" aria-label="Findings" hidden>
    <div class="rt-row">
      <input class="rt-search" id="rt-search" type="search" placeholder="Search findings, files and ids" aria-label="Search findings, files and ids" autocomplete="off" spellcheck="false">
      <select class="rt-area" id="rt-area" aria-label="Area"><option value="">All areas</option>${areas.map((check) => `<option value="${escape(check.id)}">${escape(check.title)} (${formatCount(check.findings.length)})</option>`).join('')}</select>
      <div class="rt-view" role="radiogroup" aria-label="Group findings by"><label><input type="radio" name="rt-view" value="area" checked><span>By area</span></label><label><input type="radio" name="rt-view" value="file"><span>By file</span></label></div>
    </div>
    <div class="rt-row">
      <div class="rt-sevs" role="group" aria-label="Severity">${present.map((severity) => `<label><input type="checkbox" name="rt-sev" value="${severity}"><span>${severityLabel(severity)}</span></label>`).join('')}</div>
      <p class="rt-status" id="rt-status" role="status">${plural(findings.length, 'finding')}</p>
      <button class="rt-clear" id="rt-clear" type="button" hidden>Clear</button>
    </div>
  </div>
  <div class="rt-files" id="report-files" hidden></div>`;
}

export const TOOLS_STYLES = `
[hidden] { display: none !important; }
.rt { position: sticky; top: 0; z-index: 2; display: grid; gap: 8px; margin: 40px 0 0; padding: 12px 0; background: var(--bg); border-bottom: 1px solid var(--border); font-size: 14px; }
.rt-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 10px; }
.rt :is(input[type="search"], select, button) { height: 34px; padding: 0 10px; border: 1px solid var(--border); border-radius: 6px; background: var(--surface); color: var(--text); font: inherit; }
.rt-search { flex: 1 1 240px; min-width: 0; }
.rt-area { max-width: 100%; }
.rt :is(input[type="search"], select, button):focus-visible, .rt label:has(:focus-visible) { outline: 2px solid var(--accent); outline-offset: 1px; }
.rt-sevs, .rt-view { display: flex; gap: 6px; }
.rt label { display: inline-flex; cursor: pointer; border-radius: 6px; }
.rt label input { position: absolute; width: 1px; height: 1px; opacity: 0; pointer-events: none; }
.rt label span { padding: 4px 11px; border: 1px solid var(--border); border-radius: 6px; background: var(--surface); color: var(--muted); }
.rt label:hover span { color: var(--text); }
.rt label input:checked + span { background: var(--text); border-color: var(--text); color: var(--surface); }
.rt-status { margin: 0 0 0 auto; color: var(--muted); font-variant-numeric: tabular-nums; }
.rt-clear { cursor: pointer; }
.rt-on :target { scroll-margin-top: 116px; }
.rt-files { margin-top: 20px; }
.rt-file { margin-bottom: 8px; background: var(--surface); border: 1px solid var(--border); border-radius: 10px; }
.rt-file > summary { display: flex; align-items: baseline; gap: 10px; padding: 11px 16px; cursor: pointer; }
.rt-file > summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; border-radius: 10px; }
.rt-path { min-width: 0; overflow-wrap: anywhere; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 13px; }
.rt-file-count { margin-left: auto; flex: none; color: var(--muted); font-size: 13px; }
.rt-file ul { margin: 0; padding: 0 16px 6px; list-style: none; }
.rt-file li { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 10px; padding: 9px 0; border-top: 1px solid var(--border); }
.rt-file li > strong { flex: 1 1 60%; min-width: 0; font-weight: 600; font-size: 14px; }
.rt-file li > .rt-where { flex-basis: 100%; color: var(--muted); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12.5px; }
.rt-where > * { margin-right: 10px; }
.rt-where .ov-path-dir { display: none; }
.rt-file li > a { color: var(--muted); font-size: 13px; }
.rt-empty { color: var(--muted); }
@media (max-width: 600px) { .rt { position: static; } .rt-on :target { scroll-margin-top: 20px; } .rt-status { margin-left: 0; } }
@media print {
  /* A filtered report prints filtered, so it says so; an unfiltered one prints without a trace of the bar. */
  .rt { display: none; }
  .rt-filtered .rt { display: block; position: static; border: 0; }
  .rt-filtered .rt :is(.rt-search, .rt-area, .rt-view, .rt-sevs, .rt-clear) { display: none; }
  details.check-body::details-content, details.rt-file::details-content { content-visibility: visible; display: block; height: auto; }
}
`;

/**
 * The report's one script. It reads the findings from the page itself, so
 * there is no second copy of the data, and it only ever moves text through
 * `textContent` and cloned nodes, never markup, since that text comes from the
 * analysed repository. No request, no storage.
 */
export const TOOLS_SCRIPT = String.raw`
(function () {
  'use strict';
  var bar = document.getElementById('report-tools');
  var list = document.getElementById('report-files');
  if (!bar || !list) return;
  var body = document.body;
  var search = document.getElementById('rt-search');
  var area = document.getElementById('rt-area');
  var status = document.getElementById('rt-status');
  var clear = document.getElementById('rt-clear');
  var sevs = Array.from(bar.querySelectorAll('input[name="rt-sev"]'));
  var views = Array.from(bar.querySelectorAll('input[name="rt-view"]'));
  var PAGE = 100;
  var RANK = { high: 0, medium: 1, low: 2, info: 3 };

  var sections = Array.from(document.querySelectorAll('section.check'));
  var items = [];
  sections.forEach(function (section) {
    section.querySelectorAll('.findings > .finding').forEach(function (node) {
      var own = Array.from(node.children).filter(function (child) { return !child.classList.contains('files'); });
      items.push({
        node: node,
        section: section,
        severity: node.dataset.severity,
        text: own.map(function (child) { return child.textContent; }).join(' ').toLowerCase(),
        rows: Array.from(node.querySelectorAll('.files li:not(.more)')).map(function (row) {
          var label = row.textContent;
          return { node: row, path: label.replace(/:\d+$/, ''), text: label.toLowerCase() };
        }),
        narrowed: false
      });
    });
  });
  var opened = [];

  function format(value) { return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ' '); }
  function count(value, word) { return format(value) + ' ' + word + (value === 1 ? '' : 's'); }
  function open(details) { if (!details.open) { details.open = true; opened.push(details); } }
  function make(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  /* Shows only the files that match, and opens the folded batches they are in. */
  function narrow(item, rows) {
    if (rows) {
      var keep = new Set(rows);
      item.rows.forEach(function (row) { row.node.hidden = !keep.has(row); });
      item.node.querySelectorAll('.files li.more').forEach(function (more) {
        var some = more.querySelector('li:not(.more):not([hidden])');
        more.hidden = !some;
        if (some) open(more.querySelector('details'));
      });
      item.narrowed = true;
    } else if (item.narrowed) {
      item.node.querySelectorAll('.files li').forEach(function (row) { row.hidden = false; });
      item.narrowed = false;
    }
  }

  function apply() {
    var terms = search.value.toLowerCase().split(/\s+/).filter(Boolean);
    var wanted = sevs.filter(function (box) { return box.checked; }).map(function (box) { return box.value; });
    var byFile = views.some(function (view) { return view.checked && view.value === 'file'; });
    var narrowing = terms.length > 0 || wanted.length > 0;
    var filtered = narrowing || area.value !== '';
    var has = function (text) { return terms.every(function (term) { return text.indexOf(term) !== -1; }); };
    opened.splice(0).forEach(function (details) { details.open = false; });

    var shown = [];
    items.forEach(function (item) {
      var ok = (area.value === '' || item.section.id === area.value) && (wanted.length === 0 || wanted.indexOf(item.severity) !== -1);
      var rows = item.rows;
      var part = false;
      if (ok && terms.length > 0 && !has(item.text)) {
        rows = item.rows.filter(function (row) { return has(row.text); });
        part = true;
        ok = rows.length > 0;
      }
      item.node.hidden = !ok;
      narrow(item, ok && part ? rows : undefined);
      if (ok) shown.push({ item: item, rows: rows });
    });

    var live = new Set(shown.map(function (entry) { return entry.item.section; }));
    sections.forEach(function (section) {
      section.hidden = byFile || (narrowing ? !live.has(section) : area.value !== '' && section.id !== area.value);
      if (narrowing && !section.hidden) section.querySelectorAll('details.check-body').forEach(open);
      section.querySelectorAll('.metrics').forEach(function (metrics) { metrics.hidden = narrowing; });
    });

    body.classList.toggle('rt-filtered', filtered);
    clear.hidden = !filtered;
    list.hidden = !byFile;
    var files = byFile ? group(shown) : undefined;
    status.textContent = (filtered ? format(shown.length) + ' of ' : '') + count(items.length, 'finding') + (files ? ' in ' + count(files.length, 'file') : '');
    if (files) drawFiles(files, shown); else list.replaceChildren();
    if (!byFile && shown.length === 0) { list.hidden = false; list.replaceChildren(make('p', 'rt-empty', 'No finding matches.')); }
  }

  /* The matching findings turned round: one entry per file, the file with the worst findings first. */
  function group(shown) {
    var files = new Map();
    shown.forEach(function (entry) {
      entry.rows.forEach(function (row) {
        var file = files.get(row.path);
        if (!file) files.set(row.path, file = { path: row.path, findings: new Map(), ranks: [0, 0, 0, 0] });
        var rows = file.findings.get(entry.item);
        if (rows) rows.push(row);
        else { file.findings.set(entry.item, [row]); file.ranks[RANK[entry.item.severity]]++; }
      });
    });
    return Array.from(files.values()).sort(function (left, right) {
      for (var rank = 0; rank < 4; rank++) if (left.ranks[rank] !== right.ranks[rank]) return right.ranks[rank] - left.ranks[rank];
      return left.path < right.path ? -1 : 1;
    });
  }

  function drawFiles(files, shown) {
    list.replaceChildren();
    if (files.length === 0) list.append(make('p', 'rt-empty', 'No matching finding names a file.'));
    more(files, 0);
    var without = shown.filter(function (entry) { return entry.item.rows.length === 0; }).length;
    if (without > 0) list.append(make('p', 'rt-empty', count(without, 'finding') + (without === 1 ? ' is' : ' are') + ' about the project as a whole and ' + (without === 1 ? 'names' : 'name') + ' no file; see By area.'));
  }

  function more(files, from) {
    var batch = document.createDocumentFragment();
    files.slice(from, from + PAGE).forEach(function (file) { batch.append(fileBlock(file, files.length === 1)); });
    var next = from + PAGE;
    if (next < files.length) {
      var button = make('button', 'rt-clear', 'Show more of the ' + count(files.length - next, 'file') + ' left');
      button.type = 'button';
      button.addEventListener('click', function () { var place = button.previousSibling; button.remove(); more(files, next); var first = place && place.nextSibling; if (first) first.querySelector('summary').focus(); });
      batch.append(button);
    }
    var last = list.querySelector('.rt-empty:last-child');
    if (last) last.before(batch); else list.append(batch);
  }

  /* One file; its findings are written the first time it is opened. */
  function fileBlock(file, openNow) {
    var block = make('details', 'rt-file');
    var head = make('summary');
    head.append(make('span', 'rt-path', file.path), make('span', 'rt-file-count', count(file.findings.size, 'finding')));
    block.append(head);
    var written = false;
    function write() {
      if (written) return;
      written = true;
      var rows = make('ul');
      Array.from(file.findings).sort(function (left, right) { return RANK[left[0].severity] - RANK[right[0].severity]; }).forEach(function (pair) {
        var item = pair[0];
        var row = make('li');
        var link = make('a', '', item.section.querySelector('h2').textContent);
        link.href = '#' + item.section.id;
        var where = make('span', 'rt-where');
        pair[1].forEach(function (place) { where.append(place.node.firstElementChild ? place.node.firstElementChild.cloneNode(true) : place.node.textContent, ' '); });
        row.append(item.node.querySelector('.chip').cloneNode(true), item.node.querySelector('strong').cloneNode(true), link, where);
        rows.append(row);
      });
      block.append(rows);
    }
    block.addEventListener('toggle', function () { if (block.open) write(); });
    block.write = write;
    if (openNow) { write(); block.open = true; }
    return block;
  }

  function reset() {
    search.value = '';
    area.value = '';
    sevs.forEach(function (box) { box.checked = false; });
    views.forEach(function (view) { view.checked = view.value === 'area'; });
    apply();
  }

  /* A link to a section works whatever the filter hides, and opens the section where it is folded. */
  function reveal(hash) {
    var id = hash.slice(1);
    try { id = decodeURIComponent(id); } catch (error) { return; }
    var target = id && document.getElementById(id);
    if (!target) return;
    if (target.closest('[hidden]')) reset();
    var fold = target.querySelector(':scope > details.check-body');
    if (fold) fold.open = true;
  }

  var timer;
  search.addEventListener('input', function () { clearTimeout(timer); timer = setTimeout(apply, 120); });
  bar.addEventListener('change', function (event) { if (event.target !== search) apply(); });
  clear.addEventListener('click', function () { var view = views.find(function (option) { return option.checked; }); reset(); view.checked = true; apply(); search.focus(); });
  document.addEventListener('click', function (event) {
    var link = event.target instanceof Element && event.target.closest('a[href^="#"]');
    if (link) reveal(link.getAttribute('href'));
  });
  window.addEventListener('hashchange', function () { reveal(location.hash); });
  window.addEventListener('beforeprint', function () { list.querySelectorAll('.rt-file').forEach(function (block) { block.write(); }); });

  bar.hidden = false;
  body.classList.add('rt-on');
  /* A reload may bring back what was typed. */
  apply();
  if (location.hash) reveal(location.hash);
})();
`;

/**
 * The page's content security policy: inline styles, data URIs, the script
 * above by its hash, and nothing else. "Loads nothing from the network" is
 * then something the browser enforces, whatever a project puts into its
 * findings or its own stylesheet.
 */
export function contentSecurityPolicy(script: string | undefined): string {
  const source = script === undefined ? "'none'" : `'sha256-${createHash('sha256').update(script).digest('base64')}'`;
  return `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'; script-src ${source}; base-uri 'none'; form-action 'none'">`;
}
