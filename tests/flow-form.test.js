import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { draftOf, fieldNames, hint, readDraft, shape, typedSoFar } from '../site/js/flow/form.js';
import { parse, same, stringify } from '../site/js/flow/json.js';

const flows = JSON.parse(await readFile(new URL('./fixtures/flows.json', import.meta.url)));
const text = more => ({type:'string', ...more});
const record = (properties, required = Object.keys(properties)) =>
  ({type:'object', properties, required, 'x-order':Object.keys(properties)});
const float = {anyOf:[{type:'number',format:'double'},{enum:['NaN','Infinity','-Infinity','-0.0']}]};
const int = {anyOf:[{type:'integer'},{type:'string',pattern:'^-?[1-9][0-9]{15,}$'}]};

// What typing this gives: a value, or the field's error.
function typed(schema, typing) {
  const draft = draftOf(schema);
  draft.text = typing;
  const {ok, value} = readDraft(schema, draft);
  return ok ? {value} : {error:draft.error};
}
const gives = (schema, typing, value = typing) => assert.deepEqual(typed(schema, typing), {value}, typing);
const refuses = (schema, ...typings) => typings.forEach(typing => assert.ok(typed(schema, typing).error, typing));

test('whole numbers hold their range, and a long one is sent as text', () => {
  const small = {type:'integer', minimum:0, maximum:255};
  gives(small, ' 255 ', 255);
  refuses(small, '', '256', '-1', '1.0', '1e2', 'lots');
  assert.match(typed(small, '300').error, /0 to 255/);
  gives(int, '-42', -42);
  gives(int, '9007199254740991', 9007199254740991);
  // Lean reads a number up to 2^53 itself, and text only beyond it.
  gives(int, '9007199254740992', 9007199254740992);
  gives(int, '-9007199254740992', -9007199254740992);
  gives(int, '9007199254740993', '9007199254740993');
  gives(int, '007', 7);
  // The client keeps the digits of a schema's limits, so the greatest UInt64 is held to exactly.
  gives({anyOf:[parse('{"type":"integer","minimum":0,"maximum":18446744073709551615}'), int.anyOf[1]]}, '18446744073709551615');
  assert.ok(typed({anyOf:[parse('{"type":"integer","minimum":0,"maximum":18446744073709551615}'), int.anyOf[1]]}, '18446744073709551616').error);
});

test('decimals and floats are as Lean reads them', () => {
  const decimal = text({format:'decimal'});
  for (const good of ['0', '6200.00', '-0.5', '12']) gives(decimal, good);
  refuses(decimal, '', '.5', '5.', '+1', '1e3', '01', '-0', '-0.00', '1,000');
  gives(float, '2.5', 2.5);
  gives(float, '1e3', 1000);
  for (const word of ['NaN', 'Infinity', '-Infinity', '-0.0']) gives(float, word);
  gives(float, '-0', '-0.0');
  refuses(float, '', '0x10', '1e999', 'inf', '1.');
});

test('dates, times, instants and durations are as Lean reads them', () => {
  gives(text({format:'date'}), '2024-02-29');
  refuses(text({format:'date'}), '2026-02-29', '2026-13-01', '0000-01-01', '26-1-1', '');
  for (const good of ['13:05:00', '00:00:00.123456789']) gives(text({format:'time'}), good);
  refuses(text({format:'time'}), '13:05', '24:00:00', '13:05:60', '13:05:00.', '13:05:00.1234567890', '13:05:00Z');
  for (const good of ['2026-12-23T13:05:00Z', '2026-12-23T13:05:00.5+11:00']) gives(text({format:'date-time'}), good);
  refuses(text({format:'date-time'}), '2026-12-23T13:05:00', '2026-02-30T13:05:00Z', '2026-12-23 13:05:00Z', '2026-12-23T13:05:00+24:00');
  for (const good of ['PT90S', '-PT0.5S', 'PT1H30M5.5S', 'PT1H']) gives(text({format:'duration'}), good);
  refuses(text({format:'duration'}), 'PT', 'P1D', 'PT5', 'PT1M1H', '90');
});

test('identifiers, bytes and text', () => {
  gives(text({format:'uuid'}), '123E4567-e89b-12d3-a456-426614174000');
  refuses(text({format:'uuid'}), '123e4567', '');
  for (const good of ['about:blank', 'urn:x:1', 'https://example.org/é']) gives(text({format:'uri'}), good);
  refuses(text({format:'uri'}), 'example.org', 'https://a b', '');
  for (const good of ['', 'aGVsbG8=', 'aGk=']) gives(text({contentEncoding:'base64'}), good);
  refuses(text({contentEncoding:'base64'}), 'abc', 'aGVsbG8', '====', 'a-_=');
  gives(text(), '  spaces stay ');
  gives(text(), '');
});

test('JSON is kept digit for digit', () => {
  assert.equal(stringify(typed({}, '{"n": 12345678901234567890}').value), '{"n":12345678901234567890}');
  assert.ok(typed({}, '{n:1}').error);
  assert.ok(typed({}, '').error);
  const value = parse('{"n":12345678901234567890}');
  assert.ok(same(readDraft({}, draftOf({}, value)).value, value));
});

test('nothing is chosen for a person', () => {
  const bool = {type:'boolean'};
  assert.match(typed(bool, '').error, /Choose/);
  gives(bool, 'false', false);
  const union = {oneOf:[record({tag:{const:'Yes'}}), record({tag:{const:'No'}, value:text()})]};
  const draft = draftOf(union);
  assert.equal(readDraft(union, draft).ok, false);
  assert.equal(draft.error, 'Choose one');
  draft.choose('No');
  draft.inner.text = 'because';
  assert.deepEqual(readDraft(union, draft), {ok:true, value:{tag:'No', value:'because'}});
  draft.choose('Yes');
  assert.deepEqual(readDraft(union, draft).value, {tag:'Yes'});
  // With one case there is nothing to choose.
  assert.equal(draftOf({oneOf:[union.oneOf[1]]}).tag, 'No');
});

test('an optional value is left out, or is what is typed', () => {
  const schema = record({moment:{anyOf:[text({format:'date'}), {type:'null'}]}}, []);
  const draft = draftOf(schema);
  assert.deepEqual(readDraft(schema, draft), {ok:true, value:{}});
  draft.fields.moment.on = true;
  assert.equal(readDraft(schema, draft).ok, false);
  draft.fields.moment.inner.text = '2026-12-28';
  assert.deepEqual(readDraft(schema, draft).value, {moment:'2026-12-28'});
  assert.equal(draftOf(schema, {moment:'2026-12-28'}).fields.moment.on, true);
  const alone = schema.properties.moment;
  assert.deepEqual(readDraft(alone, draftOf(alone)), {ok:true, value:null});
});

test('a field named as an object already has it is only what was given', () => {
  const names = ['constructor', 'toString', '__proto__'];
  const schema = {type:'object', required:[], 'x-order':names, properties:Object.fromEntries(names.map(name => [name, {anyOf:[text(), {type:'null'}]}]))};
  assert.equal(stringify(readDraft(schema, draftOf(schema, {})).value), '{}');
  assert.equal(stringify(readDraft(schema, draftOf(schema, JSON.parse('{"constructor":"a","__proto__":"b"}'))).value), '{"constructor":"a","__proto__":"b"}');
});

test('what is typed so far can be put into a form of another type', () => {
  const old = record({n:int, day:text({format:'date'}), list:{type:'array',items:int}, pick:{oneOf:[record({tag:{const:'A'},value:int}), record({tag:{const:'B'}})]}, flag:{type:'boolean'}, any:{}});
  const draft = draftOf(old, {n:1, list:[1]});
  draft.fields.n.text = 'lots'; draft.fields.pick.choose('A'); draft.fields.pick.inner.text = '7'; draft.fields.any.text = '{"a":1.0}';
  const wider = {...old, properties:{...old.properties, more:text()}, 'x-order':[...old['x-order'], 'more']};
  const again = draftOf(wider, typedSoFar(old, draft));
  assert.equal(again.fields.n.text, 'lots');
  assert.equal(again.fields.list.rows[0].inner.text, '1');
  assert.equal(again.fields.pick.inner.text, '7');
  assert.equal(again.fields.flag.text, '');
  assert.equal(again.fields.any.text, '{"a":1.0}');
});

test('every wrong field is marked, in the order they were declared', () => {
  const schema = record({b:{type:'integer',minimum:0,maximum:9}, a:text({format:'date'}), c:text()});
  assert.deepEqual(fieldNames(schema), ['b', 'a', 'c']);
  const draft = draftOf(schema, {b:12, a:'soon', c:'x'});
  assert.equal(readDraft(schema, draft).ok, false);
  assert.ok(draft.fields.b.error && draft.fields.a.error);
  assert.equal(draft.fields.c.error, '');
  draft.fields.b.text = '3'; draft.fields.a.text = '2026-12-28';
  assert.ok(readDraft(schema, draft).ok);
  assert.equal(draft.fields.b.error, '');
});

test('lists, sets and maps', () => {
  const list = {type:'array', items:text()}, set = {...list, uniqueItems:true}, map = {type:'object', additionalProperties:int};
  const draft = draftOf(list, ['a', 'a']);
  assert.deepEqual(readDraft(list, draft).value, ['a', 'a']);
  draft.add(); draft.rows[2].inner.text = 'b'; draft.remove(draft.rows[0]);
  assert.deepEqual(readDraft(list, draft).value, ['a', 'b']);
  const twice = draftOf(set, ['a', 'a']);
  assert.equal(readDraft(set, twice).ok, false);
  assert.match(twice.error, /once/);
  const units = draftOf(map, {tea:2, jam:1});
  assert.deepEqual(readDraft(map, units).value, {tea:2, jam:1});
  units.rows[1].key = 'tea';
  assert.equal(readDraft(map, units).ok, false);
  const odd = draftOf(map, {});
  odd.add(); odd.rows[0].key = '__proto__'; odd.rows[0].inner.text = '1';
  assert.equal(stringify(readDraft(map, odd).value), '{"__proto__":1}');
  assert.deepEqual([list, map, {}, int, float, {type:'boolean'}, record({})].map(shape), ['list','map','json','scalar','scalar','bool','record']);
});

test('a hint says what to type', () => {
  assert.equal(hint({type:'integer',minimum:0,maximum:255}), '0 to 255');
  assert.equal(hint(int), 'whole number');
  assert.equal(hint(text({format:'decimal'})), 'decimal');
  assert.equal(hint({anyOf:[text({format:'date'}),{type:'null'}]}), 'date, optional');
  assert.equal(hint(text()), '');
});

// An optional field that is null is one that is left out: Lean reads both, and writes null.
const bare = value => Array.isArray(value) ? value.map(bare) : value && typeof value === 'object' ?
  Object.fromEntries(Object.entries(value).filter(([, held]) => held !== null).map(([name, held]) => [name, bare(held)])) : value;

test('every value of the recorded runs comes back as it was', () => {
  let seen = 0;
  const check = (schema, value) => {
    const draft = draftOf(schema, value), read = readDraft(schema, draft);
    assert.ok(read.ok, stringify(value));
    assert.ok(same(read.value, bare(value)), stringify(value) + ' became ' + stringify(read.value));
    seen++;
  };
  for (const {outline, traces} of Object.values(flows)) {
    const node = visit => outline.flows.find(f => f.name === visit.flow).nodes.find(n => n.name === visit.node);
    for (const {nodes} of outline.flows) for (const n of nodes) for (const x of n.examples) { check(n.in, x.in); check(n.out, x.out); }
    for (const {status, reply} of traces) if (status === 200) for (const visit of reply.visits) {
      check(node(visit).in, visit.in);
      if (visit.out !== undefined) check(node(visit).out, visit.out);
    }
  }
  assert.ok(seen > 40, String(seen));
});

test('a value that no longer fits its type gives a form to correct, and not a fault', () => {
  const schema = record({n:int, list:{type:'array',items:int}, map:{type:'object',additionalProperties:int}, pick:{oneOf:[record({tag:{const:'A'}}), record({tag:{const:'B'}})]}, inner:record({x:int}), flag:{type:'boolean'}});
  for (const old of ['text', 7, null, [], {n:{}, list:{a:1}, map:[1], pick:{tag:'Z'}, inner:'x', flag:3}, {list:'ab', map:'ab', pick:'A', inner:null}]) {
    assert.equal(readDraft(schema, draftOf(schema, old)).ok, false);
  }
});
