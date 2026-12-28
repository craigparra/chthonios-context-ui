import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { parse, stringify } from '../site/js/flow/json.js';
import { firstChange, grouped, store, unused, withAnswer } from '../site/js/flow/run.js';

const flows = JSON.parse(await readFile(new URL('./fixtures/flows.json', import.meta.url)));
const corpus = flows['context-flows/corpus-check'].traces.map(t => t.reply);
const pending = (key, input) => ({key, in:input});

test('an answer replaces the one to the same question, and only that', () => {
  let answers = withAnswer([], pending('f/a', {x:1,y:2}), 'one', 'person');
  answers = withAnswer(answers, pending('f/a', {x:2}), 'two', 'example');
  answers = withAnswer(answers, pending('f/a', {y:2,x:1}), 'three', 'person');
  assert.deepEqual(answers.map(a => a.out).sort(), ['three', 'two']);
  assert.deepEqual(grouped(answers), {'f/a':[{in:{x:2},out:'two'},{in:{y:2,x:1},out:'three'}]});
  assert.equal(stringify(grouped(withAnswer([], pending('__proto__', 1), 2, 'person'))), '{"__proto__":[{"in":1,"out":2}]}');
});

test('the first visit that a new trace changes, and the first that was already done', () => {
  const [asked, two] = corpus;
  assert.deepEqual(firstChange(asked, two), {id:asked.visits[0].id, redrawn:null});
  assert.equal(firstChange(two, two), null);
  assert.deepEqual(firstChange(null, two), {id:two.visits[0].id, redrawn:null});
  const visits = [{id:'0',out:1,to:'b'},{id:'1',node:'b',out:2}];
  assert.deepEqual(firstChange({visits}, {visits:[visits[0], {id:'1',node:'b',out:3}]}), {id:'1', redrawn:'1'});
  // A visit that is no longer reached changes where the run stood before it.
  assert.deepEqual(firstChange({visits}, {visits:[visits[0]]}), {id:'0', redrawn:'0'});
  assert.deepEqual(firstChange({visits:[visits[0]]}, {visits}), {id:'1', redrawn:null});
});

test('a gather that went on without an answer is redrawn by it, and one that waited is not', () => {
  const lane = out => ({id:'0#1/0',node:'x',...(out && {out})}), gather = tag => ({id:'1',node:'g',out:{tag}});
  assert.deepEqual(firstChange({visits:[lane(), gather('One')]}, {visits:[lane(5), gather('Two')]}), {id:'0#1/0', redrawn:'1'});
  assert.deepEqual(firstChange({visits:[lane(), gather('Wait')]}, {visits:[lane(5), gather('Two')]}), {id:'0#1/0', redrawn:null});
  // A visit whose guard waited for a call had its output already, but it was the one being asked about.
  assert.deepEqual(firstChange({pending:[{visits:['0']}], visits:[{id:'0',out:1,guards:[null]}]}, {visits:[{id:'0',out:1,guards:[true]}]}), {id:'0', redrawn:null});
});

test('an answer that no visit asks for is unused', () => {
  const trace = {visits:[{id:'0',flow:'f',node:'a',in:{x:1}}]};
  assert.equal(unused({key:'f/a',in:{x:1}}, trace), false);
  assert.equal(unused({key:'f/a',in:{x:2}}, trace), true);
  assert.equal(unused({key:'f/b',in:{x:1}}, trace), true);
  // Which visit calls an interface isn't in a trace once it is answered.
  assert.equal(unused({key:'hash.sha256',in:{data:''}}, trace), false);
});

test('a run is saved for its server and its flow, digit for digit', () => {
  const kept = new Map();
  const storage = {getItem:k => kept.get(k) ?? null, setItem:(k,v) => kept.set(k,v), removeItem:k => kept.delete(k)};
  const ref = {namespace:'acme',name:'loan'}, mine = store(storage, 'http://a/iac/', ref);
  assert.equal(mine.load(), null);
  const run = {graph:'g', input:parse('{"n":12345678901234567890}'), answers:[{key:'f/a',in:1,out:2,from:'person'}], beat:3};
  mine.save(run);
  assert.equal(stringify(mine.load()), stringify(run));
  assert.equal(store(storage, 'http://b/iac/', ref).load(), null);
  assert.equal(store(storage, 'http://a/iac/', {...ref,name:'other'}).load(), null);
  mine.clear();
  assert.equal(mine.load(), null);
});

test('a call and the answer it gave are saved with the run', () => {
  const kept = new Map(), storage = {getItem:k => kept.get(k) ?? null, setItem:(k,v) => kept.set(k,v)};
  const mine = store(storage, 'b', {namespace:'n',name:'f'});
  const call = {id:'call-1',key:'f/b',in:1,flow:'f',node:'b',producer:'p',later:true,state:'waiting',auto:true};
  const run = {graph:'g',input:1,answers:withAnswer([], pending('f/a', 1), 2, 'call', {producer:'p',call:'call-0'}),beat:0,calls:[call]};
  mine.save(run);
  assert.deepEqual(mine.load(), run);
  assert.deepEqual(run.answers, [{key:'f/a',in:1,out:2,from:'call',producer:'p',call:'call-0'}]);
  for (const bad of [{answers:[{key:'f/a',in:1,out:2,from:'call'}]}, {calls:[{...call,state:'odd'}]}, {calls:[{...call,id:3}]}, {calls:{}}, {calls:[{...call,state:'replied'}]}]) {
    mine.save({...run,...bad});
    assert.equal(mine.load(), null, stringify(bad));
  }
});

test('a run that could not be saved says so', () => {
  const run = {graph:'g',input:1,answers:[],beat:0}, ref = {namespace:'n',name:'f'};
  assert.equal(store({setItem:() => {}}, 'b', ref).save(run), true);
  assert.equal(store({setItem:() => { throw new Error('full'); }}, 'b', ref).save(run), false);
  assert.equal(store(undefined, 'b', ref).save(run), false);
});

test('a storage that fails or holds rubbish is an empty one', () => {
  const broken = () => { throw new Error('denied'); };
  const none = store({getItem:broken,setItem:broken,removeItem:broken}, 'b', {namespace:'n',name:'f'});
  none.save({graph:'g',input:1,answers:[],beat:0}); none.clear();
  assert.equal(none.load(), null);
  assert.equal(store(undefined, 'b', {namespace:'n',name:'f'}).load(), null);
  for (const rubbish of ['{', 'null', '[]', '{"graph":"g"}', '{"graph":"g","input":1,"answers":[{}],"beat":0}']) {
    assert.equal(store({getItem:() => rubbish}, 'b', {namespace:'n',name:'f'}).load(), null, rubbish);
  }
});
