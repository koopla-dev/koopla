// DOM helpers for tests that run in Vitest's jsdom environment: test files
// that use them start with `// @vitest-environment jsdom`. The site doesn't
// depend on @types/jsdom: pnpm hoists it where vitest's optional types find
// it, which puts the DOM lib into every package's tests.

/** The one element a selector finds, of the type asked for. */
export function get<T extends Element>(
  selector: string,
  type: abstract new () => T,
): T {
  const element = document.querySelector(selector);
  if (!(element instanceof type)) {
    throw new Error(`No ${type.name} matches ${selector}`);
  }
  return element;
}

/** A fragment of HTML, as JSDOM.fragment gave it. */
export const fragment = (html: string): DocumentFragment => {
  const template = document.createElement("template");
  template.innerHTML = html;
  return template.content;
};
