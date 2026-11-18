// Applies the user's custom CSS for Tot's interface. Adapted from T3 Code's apps/web/src/themeCss.ts
// (MIT, see backend/LICENSE).
//
// Custom CSS comes from an agent, so it must not fetch: a url() on an attribute selector can send
// what is on screen to another host. The browser parses the text first, so the checks see
// normalized values and CSS escapes in a function name cannot dodge them.
import { themeCssValueFetches } from "../../../src/shared/theme-css.ts";

let themeSheet: CSSStyleSheet | null = null;
let appliedCss = "";
let savedCss = "";
let previewCss: string | null = null;

type RuleParent = Pick<CSSStyleSheet, "cssRules" | "deleteRule">;

// @keyframes also has both members, but its deleteRule takes a keyframe selector.
const isRuleParent = (rule: CSSRule): rule is CSSRule & RuleParent =>
  "cssRules" in rule && "deleteRule" in rule && !(rule instanceof CSSKeyframesRule);

function stripDeclarations(rule: CSSRule): boolean {
  if (!("style" in rule) || !(rule.style instanceof CSSStyleDeclaration)) return false;
  for (let item = rule.style.length - 1; item >= 0; item--) {
    const property = rule.style.item(item);
    if (themeCssValueFetches(rule.style.getPropertyValue(property)))
      rule.style.removeProperty(property);
  }
  return true;
}

/** Keeps only rule shapes it can check, so a new at-rule that fetches is dropped by default. */
function stripFetches(parent: RuleParent): void {
  for (let index = parent.cssRules.length - 1; index >= 0; index--) {
    const rule = parent.cssRules[index];
    if (!rule) continue;
    const hasStyle = stripDeclarations(rule);
    if (rule instanceof CSSKeyframesRule) {
      for (const frame of rule.cssRules) stripDeclarations(frame);
    } else if (isRuleParent(rule)) {
      stripFetches(rule);
    } else if (typeof CSSPropertyRule !== "undefined" && rule instanceof CSSPropertyRule) {
      // A registered property's initial value is used wherever var() reads it.
      if (themeCssValueFetches(rule.initialValue ?? "")) parent.deleteRule(index);
    } else if (
      !hasStyle &&
      !(typeof CSSLayerStatementRule !== "undefined" && rule instanceof CSSLayerStatementRule) &&
      // Names a namespace without loading it. CSSOM refuses to delete one while style rules remain.
      !(typeof CSSNamespaceRule !== "undefined" && rule instanceof CSSNamespaceRule)
    ) {
      parent.deleteRule(index);
    }
  }
}

export function usingDefaultStyle(): boolean {
  return (
    typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("defaultStyle") === "1"
  );
}

function renderThemeCss(): void {
  if (typeof document === "undefined" || typeof CSSStyleSheet === "undefined") return;
  const next = usingDefaultStyle() ? "" : (previewCss ?? savedCss);
  if (next === appliedCss) return;
  // Check the sheet before it enters the document. Keep the last usable sheet on failure.
  const sheet = next ? new CSSStyleSheet() : null;
  if (sheet) {
    sheet.replaceSync(next);
    stripFetches(sheet);
  }
  const others = document.adoptedStyleSheets.filter((existing) => existing !== themeSheet);
  document.adoptedStyleSheets = sheet ? [...others, sheet] : others;
  themeSheet = sheet;
  appliedCss = next;
}

export function applyThemeCss(css: string | undefined): void {
  savedCss = css ?? "";
  renderThemeCss();
}

/** Only the editing window previews a draft. Closing it restores the latest host value. */
export function previewThemeCss(css: string | null): void {
  previewCss = css;
  renderThemeCss();
}
