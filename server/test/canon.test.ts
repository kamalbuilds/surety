import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ageMonths } from '../src/brief.ts';
import { hashOf, canonical } from '../src/canon.ts';

test('canonical json is order independent', () => {
  assert.equal(canonical({ b: 1, a: [2, { d: 1, c: 2 }] }), '{"a":[2,{"c":2,"d":1}],"b":1}');
  assert.equal(hashOf({ a: 1, b: 2 }), hashOf({ b: 2, a: 1 }));
});

test('ageMonths from credential stamp', () => {
  assert.equal(ageMonths('202508', new Date('2026-12-09T00:00:00Z')), 16);
  assert.equal(ageMonths(null, new Date()), null);
});

