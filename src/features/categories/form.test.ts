import { describe, expect, it } from 'vitest';
import { parseCategoryForm } from './form';

function data(entries: Record<string, string>) {
  const form = new FormData();
  for (const [key, value] of Object.entries(entries)) form.set(key, value);
  const parsed = parseCategoryForm(form);
  if ('error' in parsed) throw new Error(parsed.error);
  return parsed.data;
}

describe('parseCategoryForm', () => {
  it('keeps a category indexable when the checkbox is submitted', () => {
    expect(data({ name: 'Hats', robots_index: '1' }).robots_index).toBe(1);
  });

  it('marks a category noindex when the checkbox is absent', () => {
    expect(data({ name: 'Hats' }).robots_index).toBe(0);
  });
});
