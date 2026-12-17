import { describe, expect, it } from 'vitest';
import { changeIdOf } from './id.js';

describe('changeIdOf', () => {
  it.each([
    ['egor/dev-1-foo', 'dev-1-foo'],
    ['dev-1-foo', 'dev-1-foo'],
    ['dev_2_bar', 'dev-2-bar'],
    ['alice/abc_123_add_storage', 'abc-123-add-storage'],
    ['egor/7', '7'],
    [`egor/${'a'.repeat(255)}`, 'a'.repeat(255)],
  ])('maps branch %s to %s', (branch, id) => {
    expect(changeIdOf(branch)).toBe(id);
  });

  it.each([
    'egor/DEV-3-Baz',
    'egor/dev--1',
    'egor/dev__1',
    'egor/-dev-1',
    'egor/dev-1-',
    'egor/dev_',
    'egor/dev.1',
    'egor/dév-1',
    'egor/',
    '',
    'a/b/c',
    `egor/${'a'.repeat(256)}`,
    'egor/archive',
    'archive',
  ])('looks up no id for branch %j', (branch) => {
    expect(changeIdOf(branch)).toBeNull();
  });

  it('looks up no id without a branch', () => {
    expect(changeIdOf(null)).toBeNull();
  });
});
