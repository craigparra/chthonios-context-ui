import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isRaw, parse, same, stringify, text } from '../site/js/flow/json.js';

test('a number comes back as it was written', () => {
  for (const source of ['{"n":12345678901234567890,"d":1.10,"e":1E400,"z":-0.0}', '[1,2.5,-3,0]', '"plain"']) {
    assert.equal(stringify(parse(source)), source);
  }
  assert.equal(parse('[7]')[0], 7);
  assert.ok(isRaw(parse('[1.0]')[0]));
  assert.equal(text(parse('12345678901234567890')), '12345678901234567890');
  assert.equal(text(4.5), '4.5');
});

test('values are the same whatever the order of their fields', () => {
  assert.ok(same(parse('{"a":1,"b":{"c":[1,2],"d":null}}'), parse('{"b":{"d":null,"c":[1,2]},"a":1}')));
  assert.ok(same(parse('12345678901234567890'), parse('12345678901234567890')));
  assert.ok(!same(parse('12345678901234567890'), parse('12345678901234567891')));
  assert.ok(!same(parse('1.0'), parse('1')));
  assert.ok(!same([1, 2], [2, 1]));
  assert.ok(!same({}, []));
  assert.ok(!same(undefined, null));
  assert.ok(!same(1, '1'));
});
