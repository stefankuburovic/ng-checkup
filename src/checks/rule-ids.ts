import { RULES as accessibility } from './accessibility.js';
import { RULES as angularjs } from './angularjs.js';
import { RULES as architecture } from './architecture.js';
import { RULES as bundle } from './bundle.js';
import { RULES as changeDetection } from './change-detection.js';
import { RULES as circularDeps } from './circular-deps.js';
import { RULES as components } from './components.js';
import { RULES as dependencies } from './dependencies.js';
import { RULES as deprecatedApis } from './deprecated-apis.js';
import { RULES as primo } from './primo.js';
import { RULES as security } from './security.js';
import { RULES as ssr } from './ssr.js';
import { RULES as state } from './state.js';
import { RULES as testing } from './testing.js';
import { RULES as translations } from './translations.js';
import { RULES as typeSafety } from './type-safety.js';
import { RULES as version } from './version.js';

/**
 * Every built-in finding id, by check id then rule, with its one-line
 * description: what an ignore comment may name, what docs/checks.md lists
 * (a test keeps the two in step), and where SARIF and the HTML report link
 * to. Custom rules are not here; their ids are the config's (`rules.<id>`).
 */
export const CHECK_RULES: Record<string, Readonly<Record<string, string>>> = {
  'primo-nde': primo,
  angularjs,
  version: { ...version, 'ignore-comments': '`ng-checkup-ignore` comments without a reason or with an unknown id' },
  'deprecated-apis': deprecatedApis,
  dependencies,
  'change-detection': changeDetection,
  components,
  state,
  architecture,
  testing,
  'type-safety': typeSafety,
  security,
  translations,
  accessibility,
  ssr,
  'circular-deps': circularDeps,
  bundle,
};

/** True for a full id (`checkId.rule`) a built-in check reports, or `rules.<id>` of a rule in `customRuleIds`. */
export function isKnownRule(id: string, customRuleIds: readonly string[] = []): boolean {
  const dot = id.indexOf('.');
  if (dot === -1) return false;
  const check = id.slice(0, dot);
  const rule = id.slice(dot + 1);
  if (check === 'rules') return customRuleIds.includes(rule);
  return Object.hasOwn(CHECK_RULES[check] ?? {}, rule);
}
