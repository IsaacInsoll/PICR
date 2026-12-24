import { expect, test } from 'vitest';
import { pickRange } from './pickRange';

const visible = ['a', 'b', 'c', 'd'];

test('covers both ends in either direction, in display order', () => {
  expect(pickRange(visible, 'b', 'd')).toEqual(['b', 'c', 'd']);
  expect(pickRange(visible, 'd', 'b')).toEqual(['b', 'c', 'd']);
});

test('falls back to the clicked file without a visible last pick', () => {
  expect(pickRange(visible, undefined, 'c')).toEqual(['c']);
  expect(pickRange(visible, 'filtered-out', 'c')).toEqual(['c']);
});
