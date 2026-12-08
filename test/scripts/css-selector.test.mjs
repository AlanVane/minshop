import { describe, expect, it } from 'vitest';
import { hasClassSelector } from '../../scripts/css-selector.mjs';

describe('hasClassSelector', () => {
  it('matches the exact class, not a longer class with the same prefix', () => {
    expect(hasClassSelector('.bg-brand{color:red}', 'bg-brand')).toBe(true);
    expect(hasClassSelector('.bg-brand-hover{color:red}', 'bg-brand')).toBe(false);
    expect(hasClassSelector('.text-xs{font-size:1rem}', 'text-x')).toBe(false);
  });

  it('matches a class in a selector list, not a substring of another class', () => {
    expect(hasClassSelector('.foo .bar{baz:qux}', 'bar')).toBe(true);
    expect(hasClassSelector('.foobar{baz:qux}', 'foo')).toBe(false);
  });

  it('handles escaped characters and underscores as part of the class', () => {
    expect(hasClassSelector('.foo\\:bar{baz:qux}', 'foo:bar')).toBe(true);
    expect(hasClassSelector('.foo_bar{baz:qux}', 'foo_bar')).toBe(true);
    expect(hasClassSelector('.foo_bar{baz:qux}', 'foo')).toBe(false);
  });
});
