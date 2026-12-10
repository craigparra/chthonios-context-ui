import assert from 'node:assert/strict';
import test from 'node:test';
import cytoscape from 'cytoscape';
import { buildGraph, graphKey } from '../site/js/service/graph.js';

const apiVersion = 'context.chthonios.org/v1';
const ref = (namespace, version, kind, name) => ({ namespace, apiVersion: version, kind, name });
const concept = name => ref('local', 'skos.chthonios.org/v1', 'Concept', name);
const claim = (name, subject, predicate, object, namespace = 'claims') => ({
  apiVersion, kind: 'Statement', metadata: { namespace, name }, spec: { subject, predicate, object }
});
const asRef = row => ref(row.metadata.namespace, row.apiVersion, row.kind, row.metadata.name);
const edges = model => model.elements.filter(element => element.group === 'edges');

test('a claim edge and a node referring to that claim retain independent IDs and the same full selection', () => {
  const base = claim('one', concept('a'), 'applies to', concept('b'));
  const cites = claim('two', concept('a'), 'cites', asRef(base));
  const model = buildGraph([base, cites, base]);
  const [edge, citation] = edges(model);
  assert.equal(edges(model).length, 2);
  assert.notEqual(citation.data.target, edge.data.id);
  assert.deepEqual(model.targets.get(citation.data.target), asRef(base));
  assert.deepEqual(model.targets.get(edge.data.id), asRef(base));
  assert.equal(citation.data.source, edge.data.source);
  assert.equal(edge.classes, 'free');
});

test('status and provenance stay with their exact claim, including nested and out-of-scope subjects', () => {
  const a = claim('same', concept('a'), 'relates to', concept('b'));
  const b = claim('same', concept('b'), 'relates to', concept('c'), 'other');
  const property = ref('context', 'owl.chthonios.org/v1', 'ObjectProperty', 'status');
  const accepted = ref('context', 'skos.chthonios.org/v1', 'Concept', 'accepted');
  const status = claim('state', asRef(a), property, accepted);
  const note = claim('note', asRef(a), 'reviewed with', concept('notes'));
  const nested = claim('note-author', asRef(note), 'attributed to', concept('reader'));
  const differentProperty = { ...property, apiVersion: 'other.chthonios.org/v1' };
  const other = claim('spelling', asRef(b), differentProperty, accepted);
  const missing = claim('external-claim', { ...asRef(a), namespace: 'elsewhere' }, property, accepted);
  const rdf = claim('rdf-claim', { ...asRef(a), apiVersion: 'rdf.chthonios.org/v1' }, property, accepted);
  const model = buildGraph([status, note, nested, other, missing, rdf, b, a]);
  assert.equal(edges(model).length, 4);
  assert.deepEqual(model.related.get(graphKey(a)).map(row => row.ref.name), ['state', 'note']);
  assert.deepEqual(model.related.get(graphKey(note)).map(row => row.ref.name), ['note-author']);
  assert.equal(model.claims.size, 8);
  const acceptedEdge = edges(model).find(edge => edge.data.id === 'claim:' + graphKey(a));
  assert.match(acceptedEdge.data.label, /context:accepted/);
  const otherEdge = edges(model).find(edge => edge.data.id === 'claim:' + graphKey(b));
  assert.doesNotMatch(otherEdge.data.label, /accepted/);
});

test('literal endpoints preserve the claim for selection and can be hidden', () => {
  const rows = [
    claim('title', concept('book'), 'title', { value: '<hello>', language: 'fr' }),
    claim('number', concept('book'), 'count', { value: 0, datatype: 'xsd:integer' }),
    claim('false', concept('book'), 'closed', false),
    claim('text-subject', 'free text', 'names', concept('book'))
  ];
  const shown = buildGraph(rows);
  const literals = shown.elements.filter(element => element.classes === 'literal');
  assert.equal(literals.length, 4);
  assert.deepEqual(literals.map(node => shown.targets.get(node.data.id)), rows.map(asRef));
  assert.match(literals[0].data.label, /<hello>.*fr/);
  assert.match(literals[1].data.label, /0.*integer/);
  assert.match(literals[2].data.label, /false/);
  const hidden = buildGraph(rows, false);
  assert.equal(edges(hidden).length, 0);
  assert.equal(hidden.elements.length, 1);
  assert.equal(hidden.claims.size, 4);
});

test('ambiguous separators, special names and colliding resource kinds survive Cytoscape ingestion', () => {
  const left = ref('a/b', 'c', 'Document', '__proto__');
  const right = ref('a', 'b/c', 'Document', '__proto__');
  const third = { ...right, kind: 'Statement', name: '\u2028 "#[a]:foo' };
  const fourth = { ...right, apiVersion: 'core.chthonios.org/v1' };
  const rows = [
    claim('claim:x', left, 'same label', right),
    claim('claim:x', right, 'same label', third, 'remote'),
    claim('claim:y', fourth, 'same label', fourth)
  ];
  const model = buildGraph(rows);
  const graph = cytoscape({ headless: true, elements: model.elements });
  try {
    assert.equal(graph.nodes().length, 4);
    assert.equal(graph.edges().length, 3);
    for (const node of graph.nodes()) assert.ok(model.targets.get(node.id()));
    for (const edge of graph.edges()) {
      assert.equal(edge.source().length, 1);
      assert.equal(edge.target().length, 1);
    }
    assert.notEqual(graphKey(left), graphKey(right));
  } finally {
    graph.destroy();
  }
});
