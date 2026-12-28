import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { schedule } from '../site/js/flow/schedule.js';

const flows = JSON.parse(await readFile(new URL('./fixtures/flows.json', import.meta.url)));
const last = name => flows[name].traces.filter(t => t.status === 200).at(-1).reply;
const visit = (id, parent, element) => ({id, flow:'f', node:'n', in:{}, ...(parent && {parent}), ...(element != null && {element})});

test('a flat run plays one visit a step', () => {
  const trace = last('context-flows-loan/loan-approval'), plan = schedule(trace);
  assert.equal(plan.total, 2);
  assert.deepEqual(trace.visits.map(v => plan.beatOf(v.id)), [0, 1]);
  assert.deepEqual(plan.at(1), [trace.visits[1]]);
});

test('the runs of an each play together, and what follows waits for the longest', () => {
  const plan = schedule({pending:[], visits:[visit('0'), visit('0#0/0','0',0), visit('0#0/1','0',0), visit('0#0/2','0',0), visit('0#1/0','0',1), visit('1')]});
  assert.deepEqual(['0','0#0/0','0#1/0','0#0/2','1'].map(plan.beatOf), [0, 1, 1, 3, 4]);
  assert.equal(plan.endOf('0'), 3);
  assert.equal(plan.endOf('1'), 4);
  assert.deepEqual(plan.children('0'), ['0#0', '0#1']);
  assert.equal(plan.total, 5);
});

test('a flow inside a flow plays between its visit and the next', () => {
  const plan = schedule({pending:[], visits:[visit('0'), visit('0/0','0'), visit('0/0/0','0/0'), visit('0/1','0'), visit('1')]});
  assert.deepEqual(['0','0/0','0/0/0','0/1','1'].map(plan.beatOf), [0, 1, 2, 3, 4]);
  assert.deepEqual(plan.children('0'), ['0#']);
});

test('what waits is known, and an empty run has no steps', () => {
  const trace = flows['context-flows/corpus-check'].traces.map(t => t.reply).find(r => r.pending?.length === 2);
  const plan = schedule(trace), waiting = trace.pending.flatMap(p => p.visits);
  assert.ok(waiting.every(id => plan.waiting.has(id)));
  assert.equal(plan.beatOf(waiting[0]), plan.beatOf(waiting[1]));
  assert.equal(schedule({visits:[], pending:[]}).total, 0);
});

test('a long run is planned quickly', () => {
  const visits = [visit('0')];
  for (let i = 0; i < 2500; i++) visits.push(visit(`0#${i}/0`,'0',i), visit(`0#${i}/1`,'0',i));
  const start = performance.now();
  assert.equal(schedule({visits, pending:[]}).total, 3);
  assert.ok(performance.now() - start < 200);
});
