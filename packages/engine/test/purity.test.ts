import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ENGINE_VERSION } from '../src';

const srcDir = fileURLToPath(new URL('../src', import.meta.url));
const files = readdirSync(srcDir).filter((f) => f.endsWith('.ts'));

describe('engine purity', () => {
  it('exports a semantic ENGINE_VERSION', () => {
    expect(ENGINE_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it.each(files)('%s uses no float math or I/O', (file) => {
    const code = readFileSync(join(srcDir, file), 'utf8');
    expect(code).not.toMatch(/\bparseFloat\s*\(/);
    expect(code).not.toMatch(/\bparseInt\s*\(/);
    expect(code).not.toMatch(/\bNumber\s*\(/);
    expect(code).not.toMatch(/\bMath\./);
    expect(code).not.toMatch(/\.toNumber\s*\(/);
    expect(code).not.toMatch(/from ['"](node:)?(fs|http|https|net|child_process)['"]/);
    expect(code).not.toMatch(/\bfetch\s*\(/);
  });
});
