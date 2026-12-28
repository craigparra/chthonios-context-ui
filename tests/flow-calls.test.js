import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parse, stringify } from '../site/js/flow/json.js';
import { callFor, dropped, message, newCall, ready, reloaded, replied, said, unsettled, wiring } from '../site/js/flow/calls.js';

const judge = {name: 'judge-now', later: false}, later = {name: 'judge-later', later: true};
const claim = {key: 'check-item/check-claim', flow: 'check-item', node: 'check-claim', in: {id: 'claim-1'}, visits: ['1/0']};
const other = {...claim, in: {id: 'claim-2'}, visits: ['1/1']};

test('a call has a name of its own, and its message says what was asked', () => {
  const call = newCall(claim, judge), again = newCall(claim, judge);
  assert.match(call.id, /^call-[0-9a-f]{32}$/);
  assert.notEqual(call.id, again.id);
  assert.deepEqual({...call, id: ''}, {id: '', key: claim.key, in: claim.in, flow: 'check-item', node: 'check-claim', producer: 'judge-now', later: false, state: 'sent', auto: true});
  assert.deepEqual(message(call, 'acme'), {headers: {'x-chth-flow-call': call.id, 'x-chth-flow-namespace': 'acme',
    'x-chth-flow-flow': 'check-item', 'x-chth-flow-node': 'check-claim', 'Content-Type': 'application/json'}, body: {id: 'claim-1'}});
  assert.equal(newCall({key: 'hash.sha256', flow: 'label-file', interface: 'hash.sha256', in: 1}, judge).node, 'hash.sha256');
});

test('a call belongs to its question, and a new one takes its place', () => {
  const first = newCall(claim, judge), second = newCall(other, later);
  assert.equal(callFor([first, second], other), second);
  assert.equal(callFor([first], other), undefined);
  assert.deepEqual(dropped([first, second], claim), [second]);
});

test('a reply is read digit for digit, and one that is not JSON says so', () => {
  const call = newCall(claim, judge);
  const good = replied(call, '{"n":12345678901234567890}');
  assert.equal(good.state, 'replied');
  assert.equal(stringify(good.out), '{"n":12345678901234567890}');
  assert.equal(replied(call, 'null').out, null);
  assert.equal(replied(call, 'null').state, 'replied');
  for (const text of ['', ' \n']) assert.deepEqual([replied(call, text).state, replied(call, text).why], ['failed', 'The reply was empty.']);
  const bad = replied(call, 'He said "no"\nand hung up');
  assert.deepEqual([bad.state, bad.why], ['failed', 'The reply is not JSON: He said "no" and hung up']);
  assert.ok(replied(call, 'x'.repeat(5000)).why.length < 200);
});

test('a failure that may have reached the service is not called a failure', () => {
  const now = newCall(claim, judge), queued = newCall(claim, later);
  assert.deepEqual([unsettled(now, {status: 500, message: 'answered 503'}).state, unsettled(now, {status: 500, message: 'answered 503'}).why], ['failed', 'answered 503']);
  for (const status of [0, 502, 504]) {
    assert.equal(unsettled(now, {status, message: 'lost'}).state, 'unknown');
    assert.deepEqual([unsettled(queued, {status, message: 'lost'}).state, unsettled(queued, {status, message: 'lost'}).doubt], ['waiting', 'lost']);
  }
});

test('after a reload a call that waited is unknown, one that replies later is still looked for, and nothing is sent', () => {
  const at = (producer, state, more) => ({...newCall(claim, producer), state, ...more});
  assert.deepEqual(reloaded([at(judge, 'sent'), at(later, 'sent'), at(later, 'waiting'), at(judge, 'failed', {why: 'x'}), at(judge, 'replied', {out: 1})]).map(c => c.state),
    ['unknown', 'waiting', 'waiting', 'failed', 'replied']);
});

test('a reply answers a question that is still open, and never one a person has taken over', () => {
  const call = replied(newCall(claim, judge), '1');
  assert.equal(ready([call], [other, claim]), call);
  assert.equal(ready([call], [other]), undefined);
  assert.equal(ready([{...call, auto: false}], [claim]), undefined);
  assert.equal(ready([newCall(claim, judge)], [claim]), undefined);
  assert.equal(ready([call], [claim], one => one === claim), undefined);
});

test('each state is said in words', () => {
  const call = newCall(claim, judge);
  assert.equal(said(call), 'Asking judge-now…');
  assert.equal(said({...call, later: true}), 'Asking judge-now…');
  assert.equal(said({...call, state: 'waiting'}), 'Sent to judge-now. The reply comes later.');
  assert.equal(said({...call, state: 'waiting', why: 'Access denied (403).'}), "Sent to judge-now, but its reply can't be looked for: Access denied (403).");
  assert.equal(said({...call, state: 'waiting', doubt: 'Could not reach it.'}), "It isn't known whether later-one got this: Could not reach it. Its reply is looked for.".replace('later-one', 'judge-now'));
  assert.equal(said({...call, state: 'unknown'}), 'Sent to judge-now, reply unknown. It may have acted.');
  assert.equal(said({...call, state: 'failed', why: 'down'}), 'judge-now gave no answer: down');
  assert.equal(said({...call, state: 'replied'}), 'judge-now has replied.');
  assert.equal(said({...call, state: 'replied', why: 'offline'}), "judge-now has replied, but the run couldn't take it: offline");
});

test('who answers a node is kept in the browser, for one flow of one server', () => {
  const kept = new Map();
  const storage = {getItem: k => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v)};
  const ref = {namespace: 'acme', name: 'loan'}, mine = wiring(storage, 'http://a/iac/', ref);
  assert.equal(mine.get('f/a'), null);
  mine.set('f/a', 'judge-now'); mine.set('__proto__', 'x'); mine.set('f/b', 'judge-later'); mine.set('f/b', null);
  assert.deepEqual([mine.get('f/a'), mine.get('__proto__'), mine.get('f/b'), mine.get('constructor')], ['judge-now', 'x', null, null]);
  assert.equal(wiring(storage, 'http://b/iac/', ref).get('f/a'), null);
  for (const text of ['{', 'null', '[1]', '[["f/a",3]]']) assert.equal(wiring({getItem: () => text}, 'b', ref).get('f/a'), null, text);
  wiring(undefined, 'b', ref).set('f/a', 'x');
});
