/** Test support: the one element a selector finds, of the type asked for. */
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
