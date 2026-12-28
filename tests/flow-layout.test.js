import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { cameraFor, layout, pathOf } from '../site/js/flow/layout.js';
import { schedule } from '../site/js/flow/schedule.js';

const flows = JSON.parse(await readFile(new URL('./fixtures/flows.json', import.meta.url)));
const recorded = (name, pick = traces => traces.at(-1)) => {
  const {outline, traces} = flows[name], trace = pick(traces.filter(t => t.status === 200)).reply;
  return {outline, trace, plan:schedule(trace)};
};
const node = (name, more) => ({name, kind:'function', ...more});
const edge = (name, from, to, more) => ({name, from, to, case:'C', ...more});
const flow = (name, start, nodes, edges) => ({name, start, nodes, edges});
const real = drawn => drawn.items.filter(item => !item.bend);
const holds = (outer, inner) => outer.x <= inner.x && outer.y <= inner.y && outer.x + outer.w >= inner.x + inner.w && outer.y + outer.h >= inner.y + inner.h;
const apart = (a, b) => a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;

function sound(drawn) {
  const boxes = real(drawn), at = new Map(drawn.items.map(item => [item.id, item]));
  for (const box of [...drawn.items, ...drawn.frames]) assert.ok([box.x, box.y, box.w, box.h].every(Number.isFinite), box.id);
  for (const [i, a] of boxes.entries()) for (const b of boxes.slice(i + 1)) assert.ok(apart(a, b), a.id + ' overlaps ' + b.id);
  for (const box of [...boxes, ...drawn.frames]) assert.ok(holds({x:0,y:0,w:drawn.width,h:drawn.height}, box), box.id + ' is outside');
  for (const link of drawn.links) {
    const from = at.get(link.from), to = at.get(link.to);
    if (!link.back) assert.ok(from.x + from.w < to.x, link.id);
    assert.ok(!pathOf(link, at).includes('NaN'));
  }
}

test('every recorded run is laid out soundly at every step', () => {
  for (const [name, {traces}] of Object.entries(flows)) for (const {status, reply} of traces) if (status === 200) {
    const {outline} = flows[name], plan = schedule(reply);
    sound(layout(outline, null, {beat:-1}));
    for (let beat = 0; beat < plan.total; beat++) sound(layout(outline, plan, {beat}));
  }
});

test('the start comes first, and only what has played is seen', () => {
  const {outline, plan} = recorded('context-flows-loan/loan-approval');
  const drawn = layout(outline, plan, {beat:1}), by = name => real(drawn).find(item => item.node?.name === name);
  assert.equal(Math.min(...real(drawn).map(item => item.x)), by('assess').x);
  assert.equal(by('credit-officer').state, 'now');
  assert.equal(by('assess').state, 'seen');
  assert.equal(by('approve').state, 'idle');
  const taken = drawn.links.filter(link => link.taken);
  assert.deepEqual(taken.map(link => link.label), ['above-limit']);
  assert.ok(taken[0].hot);
  assert.ok(drawn.links.find(link => link.label === 'within-limit').refused);
  assert.equal(layout(outline, plan, {beat:0}).links.filter(link => link.taken).length, 0);
});

test('a flow inside a flow opens as it runs, and closes when it has', () => {
  const {outline, plan} = recorded('context-flows-echo/echo-text');
  const frames = beat => layout(outline, plan, {beat}).frames.length;
  assert.deepEqual([0, 1, 2].map(frames), [0, 0, 1]);
  const drawn = layout(outline, plan, {beat:2}), frame = drawn.frames[0];
  const inside = real(drawn).filter(item => item.run !== '#');
  assert.ok(inside.length && inside.every(item => holds(frame, item)));
});

test('the runs of an each are lanes, and stay open while they wait', () => {
  const {outline, plan} = recorded('context-flows/corpus-check', traces => traces.find(t => t.reply.pending.length === 2));
  const drawn = layout(outline, plan, {beat:plan.total - 1});
  assert.equal(drawn.frames.length, 1);
  assert.equal(drawn.frames[0].lanes.length, 2);
  assert.equal(real(drawn).filter(item => item.waiting).length, 2);
});

test('at most four lanes are drawn, and the one that is followed is among them', () => {
  const outline = {flow:'top', flows:[flow('top','a',[node('a'),node('b')],[edge('e','a','b',{via:'one'})]), flow('one','x',[node('x')],[])]};
  const visits = [{id:'0',flow:'top',node:'a',edge:'e',to:'b'}];
  for (let i = 0; i < 200; i++) visits.push({id:`0#${i}/0`,parent:'0',element:i,flow:'one',node:'x'});
  const plan = schedule({visits, pending:[]});
  const lanes = selected => layout(outline, plan, {beat:1, selected}).frames[0].lanes.map(lane => lane.number);
  assert.deepEqual(lanes(null), [1, 2, 3, 4]);
  assert.deepEqual(lanes('0#150/0'), [1, 2, 3, 151]);
  assert.equal(layout(outline, plan, {beat:1}).frames[0].more, 196);
});

test('a loop goes back, two edges between the same nodes are drawn apart, and otherwise is an edge', () => {
  const outline = {flow:'f', flows:[flow('f','a',[node('a'),node('b'),node('c'),node('alone')],
    [edge('one','a','b'), edge('two','a','b'), edge('again','b','a',{bound:3,otherwise:'c'}), edge('self','a','a')])]};
  const drawn = layout(outline, null, {beat:-1});
  sound(drawn);
  const link = label => drawn.links.find(one => one.label === label);
  assert.ok(link('again').back && link('self').back && !link('otherwise').back);
  assert.notEqual(link('one').bow, link('two').bow);
  const plan = schedule({pending:[], visits:[{id:'0',flow:'f',node:'b',edge:'again',to:'c',bound:{left:0,otherwise:true}},{id:'1',flow:'f',node:'c'}]});
  const spent = layout(outline, plan, {beat:1}).links.filter(one => one.taken).map(one => one.label);
  assert.deepEqual(spent, ['otherwise']);
});

test('a long name gets room', () => {
  const outline = {flow:'f', flows:[flow('f','a-node-with-quite-a-long-name',[node('a-node-with-quite-a-long-name')],[])]};
  assert.ok(layout(outline, null, {beat:-1}).items[0].w > 200);
});

test('the camera shows it all when it fits, and otherwise follows what is playing', () => {
  const stage = {width:800, height:400};
  const small = {width:300, height:100, items:[{id:'a',x:0,y:0,w:150,h:50,state:'now'}]};
  assert.equal(cameraFor(small, stage).k, 1.2);
  const wide = {width:4000, height:100, items:[{id:'a',x:0,y:0,w:150,h:50,state:'idle',start:true},{id:'b',x:3850,y:0,w:150,h:50,state:'now'}]};
  const camera = cameraFor(wide, stage), right = (3850 + 150) * camera.k + camera.x;
  assert.ok(right <= 800 && right > 600);
  assert.ok(cameraFor(wide, stage, {whole:true}).k < .25);
  assert.ok(Object.values(cameraFor(small, {width:0, height:0})).every(Number.isFinite));
});
