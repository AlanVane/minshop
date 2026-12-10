import { describe, expect, it } from 'vitest';
import { csvField } from './csv';

describe('csvField', () => {
  it('leaves ordinary values unchanged', () => {
    expect(csvField(null)).toBe('');
    expect(csvField('plain')).toBe('plain');
    expect(csvField(42)).toBe('42');
  });

  it('quotes commas, quotes, and newlines', () => {
    expect(csvField('a,b')).toBe('"a,b"');
    expect(csvField('a"b')).toBe('"a""b"');
    expect(csvField('a\nb')).toBe('"a\nb"');
  });

  it.each(['=1+1', '+SUM(A1)', '-2+3', '@cmd', '\t=1'])(
    'neutralises a formula-leading value: %j',
    (value) => {
      expect(csvField(value)).toBe(`'${value}`);
    },
  );

  it('neutralises CR and still quotes it', () => {
    expect(csvField('\r=1')).toBe(`"'\r=1"`);
  });

  it('quotes a neutralised value that also contains a comma', () => {
    expect(csvField("='a,b'")).toBe("\"'='a,b'\"");
  });
});
