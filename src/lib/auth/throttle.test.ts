import { expect, it } from 'vitest';
import { Throttle } from './throttle';

const start = 1_000_000_000_000;

const exhausted = () => {
  const throttle = new Throttle();
  for (let i = 0; i < 5; i++) expect(throttle.reserve(start)).toBe(0);
  return throttle;
};

it('allows five attempts, then one every 30 seconds', () => {
  const throttle = exhausted();
  expect(throttle.reserve(start)).toBe(30);
  expect(throttle.reserve(start + 29_500)).toBe(1);
  expect(throttle.reserve(start + 30_000)).toBe(0);
  expect(throttle.reserve(start + 30_001)).toBe(30);
});

it('starts over after a success', () => {
  const throttle = exhausted();
  throttle.reset();
  for (let i = 0; i < 5; i++) expect(throttle.reserve(start)).toBe(0);
  expect(throttle.reserve(start)).toBe(30);
});

it('reports a lockout once, until a success or 15 quiet minutes', () => {
  const throttle = exhausted();
  expect(throttle.isNewLockout()).toBe(true);
  throttle.reserve(start + 30_000);
  expect(throttle.isNewLockout()).toBe(false);
  throttle.reserve(start + 30_000 + 15 * 60_000);
  expect(throttle.isNewLockout()).toBe(true);
  throttle.reset();
  expect(throttle.isNewLockout()).toBe(true);
});

it('starts over after 15 quiet minutes, not before', () => {
  const quiet = 15 * 60_000;
  const early = exhausted();
  expect(early.reserve(start + quiet - 1)).toBe(0);
  expect(early.reserve(start + quiet)).toBe(30);

  const late = exhausted();
  for (let i = 0; i < 5; i++) expect(late.reserve(start + quiet)).toBe(0);
  expect(late.reserve(start + quiet)).toBe(30);
});
