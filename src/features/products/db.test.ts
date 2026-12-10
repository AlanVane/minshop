import { describe, expect, it } from 'vitest';
import { productUpdateStatement } from './db';

describe('productUpdateStatement', () => {
  it('writes only supplied fields and bumps updated_at', () => {
    const statement = productUpdateStatement(7, { stock: 4, name: 'Mug' });
    expect(statement).not.toBeNull();
    expect(statement!.sql).toContain('name = ?');
    expect(statement!.sql).toContain('stock = ?');
    expect(statement!.sql).toContain("updated_at = strftime");
    expect(statement!.sql).not.toContain('description = ?');
    // Field order follows PRODUCT_UPDATE_FIELDS.
    expect(statement!.params).toEqual(['Mug', 4, 7]);
    expect(statement!.sql.endsWith('WHERE id = ?')).toBe(true);
  });

  it('guards the write on the rendered updated_at', () => {
    const statement = productUpdateStatement(
      7,
      { stock: 4 },
      '2026-12-10 12:00:00.123',
    );
    expect(statement!.sql.endsWith('WHERE id = ? AND updated_at IS ?')).toBe(true);
    expect(statement!.params).toEqual([4, 7, '2026-12-10 12:00:00.123']);
  });

  it('treats an explicit null version as a guard (pre-migration rows)', () => {
    const statement = productUpdateStatement(7, { stock: 4 }, null);
    expect(statement!.sql.endsWith('WHERE id = ? AND updated_at IS ?')).toBe(true);
    expect(statement!.params).toEqual([4, 7, null]);
  });

  it('leaves MCP-style patches unguarded when no version is passed', () => {
    const statement = productUpdateStatement(7, { stock: 4 });
    expect(statement!.sql.endsWith('WHERE id = ?')).toBe(true);
  });

  it('returns null for a patch with no product fields', () => {
    expect(productUpdateStatement(7, {})).toBeNull();
  });
});
