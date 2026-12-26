import { describe, expect, it } from 'vitest';
import { hashPassword, secretsMatch, verifyPassword } from './password';

describe('password hash', () => {
  it('verifies only the password it was made from, with a fresh salt', async () => {
    const [stored, again] = await Promise.all([
      hashPassword('correct horse'),
      hashPassword('correct horse'),
    ]);
    expect(stored).not.toBe(again);
    expect(stored).not.toContain('correct');
    await expect(verifyPassword('correct horse', stored)).resolves.toBe(true);
    await expect(verifyPassword('correct hors', stored)).resolves.toBe(false);
  });

  it('uses the cost in the stored value', async () => {
    const stored = await hashPassword('correct horse');
    await expect(
      verifyPassword('correct horse', stored.replace('$8$3$', '$8$1$')),
    ).resolves.toBe(false);
  });

  it('throws on anything malformed instead of matching', async () => {
    const stored = await hashPassword('correct horse');
    const [, , , , salt, key] = stored.split('$');
    for (const damaged of [
      '',
      'garbage',
      stored.slice(0, -1),
      `scrypt$32768$8$3$${salt}$`,
      `scrypt$32768$8$3$$${key}`,
      `scrypt$99999999$8$3$${salt}$${key}`,
      `scrypt$67108864$8$3$${salt}$${key}`,
    ]) {
      await expect(verifyPassword('', damaged)).rejects.toThrow();
    }
  });
});

it('compares secrets of any length', () => {
  expect(secretsMatch('abc', 'abc')).toBe(true);
  expect(secretsMatch('abc', 'abcd')).toBe(false);
  expect(secretsMatch('', 'abc')).toBe(false);
});
