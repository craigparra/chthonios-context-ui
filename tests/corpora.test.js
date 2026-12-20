import test from 'node:test';
import assert from 'node:assert/strict';
import {Reader, groupGraphs} from '../site/js/service/Reader.js';
import {refKey, refOf} from '../site/js/service/resources.js';

const ref = (name, namespace = 'book') => ({apiVersion:'prov.chthonios.org/v1', kind:'Entity', namespace, name});
const graph = (name, isPartOf) => ({apiVersion:'prov.chthonios.org/v1', kind:'Entity', metadata:{namespace:'book', name},
  spec:{dcterms:{title:name, ...(isPartOf && {isPartOf})}}});
const shape = resources => groupGraphs(resources).map(({resource, topics}) =>
  [refOf(resource).name, topics.map(topic => refOf(topic.resource).name + (topic.within ? '<' + refOf(topic.within).name : ''))]);

test('topics gather under their corpus at any depth, whatever order they arrive in', () => {
  assert.deepEqual(shape([graph('g-a', ref('g-top')), graph('g-quoted', ref('g-a')), graph('g-top'), graph('g-b', [ref('g-top')])]),
    [['g-top', ['g-a', 'g-quoted<g-a', 'g-b']]]);
});

test('no graph is lost when its parent is missing, elsewhere, itself or circular', () => {
  const found = shape([graph('g-1', ref('g-missing')), graph('g-2', ref('g-1', 'other')), graph('g-3', ref('g-3')),
    graph('g-4', ref('g-5')), graph('g-5', ref('g-4')), graph('g-6', ref('g-5')), graph('g-7', 'text')]);
  assert.deepEqual(found.map(([name]) => name), ['g-1', 'g-2', 'g-3', 'g-4', 'g-5', 'g-6', 'g-7']);
  assert.ok(found.every(([, topics]) => !topics.length));
});

test('a corpus reads every page of graphs, and its graphs are queried as one', async () => {
  const all = [graph('g-top'), graph('g-a', ref('g-top'))];
  const queries = [];
  const reader = new Reader({get(path, params) {
    queries.push(params.w);
    if (path === '/kinds/Statement') return {metadata:{count:0}, spec:{items:[]}};
    return {metadata:{count:2, size:1, offset:params.offset, continue:params.offset === 0}, spec:{items:[all[params.offset]]}};
  }});
  const [corpus] = await reader.corpora('book');
  assert.equal(corpus.topics.length, 1);
  await reader.graphStatements([ref('g-top'), ref('g-a')]);
  assert.deepEqual(queries.at(-1), ['context in (' + refKey(ref('g-top')) + ',' + refKey(ref('g-a')) + ')']);
  await reader.graphStatements([ref('g-top')]);
  assert.deepEqual(queries.at(-1), ['context = ' + refKey(ref('g-top'))]);
  assert.throws(() => reader.graphStatements(Array.from({length:51}, (_, i) => ref('g-' + i))), /Choose a topic/);
});
