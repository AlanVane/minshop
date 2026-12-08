/**
 * Helpers for matching a class name against compiled CSS.
 */

/** The compiled form of a class name inside a CSS selector. */
export function cssEscaped(name) {
  return name.replace(/[^a-zA-Z0-9_-]/g, (ch) => `\\${ch}`);
}

/**
 * True when `body` contains a selector for exactly `name`, not merely a longer
 * class that starts with it (`bg-brand` must not match `bg-brand-hover`).
 */
export function hasClassSelector(body, name) {
  const selector = '.' + cssEscaped(name);
  let index = body.indexOf(selector);
  while (index !== -1) {
    const next = body[index + selector.length];
    if (next === undefined || !/[\w\\-]/.test(next)) return true;
    index = body.indexOf(selector, index + selector.length);
  }
  return false;
}
