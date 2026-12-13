import { test } from 'node:test'
import assert from 'node:assert/strict'
import { documentLink, documentFormat, publishedGraph, recordType } from '../site/js/service/documents.js'

const base = 'https://example.test/tools/iac'
const source = base + '/documents/acme/source.md'
const graphRef = { namespace: 'acme', kind: 'Document', name: 'view', apiVersion: 'bibo.chthonios.org/v1' }
const row = { s: graphRef, p: 'mentions', o: { language:'en', value:'A passage' }, n:'mention', ns:'acme' }
const graph = (r, opts={}) => JSON.stringify({view: { ref: graphRef, title: 'Acme' }, statements:[r], ...opts})

test('published rows become context Statements with the original identity and typed literal', () => {
  const result = publishedGraph(graph({...row, c: graphRef, a: {'context.chthonios.org/claim':'claim-01', other:'unused'}}))
  assert.deepEqual(result.statements[0], {apiVersion:'context.chthonios.org/v1',kind:'Statement',
    metadata:{name:'mention',namespace:'acme',annotations:{'context.chthonios.org/claim':'claim-01'}},
    spec:{subject:graphRef,predicate:'mentions',object:row.o,context:graphRef}})
  for (const bad of [graph({...row, s:{kind:'Thing'}}), graph({...row, ns:'../acme'}), graph(row,{view:{}}),
    graph({...row,p:{}}), graph({...row,o:{apiVersion:'bad'}}), 'console.log("example")']) {
    assert.equal(publishedGraph(bad), null)
  }
})

test('source-relative navigation requires a full core Document path under the configured mount', () => {
  const ref = {namespace:'other', apiVersion:'iac.chthonios.org/v1', kind:'Document', name:'a source.md'}
  assert.deepEqual(documentLink('../other/a%20source.md',source,base), ref)
  assert.deepEqual(documentLink('/tools/iac/documents/other/a%20source.md',source,base), ref)
  for (const href of ['https://outsider.test/documents/a/b', '/documents/acme/not-under-mount', '../a/b%2Fc', '../a/b%5Cc',
    'javascript:alert(1)', 'data:text/html,hello', '#fragment', 'https://user@example.test/tools/iac/documents/ns/file', '../foo/%']) {
    assert.equal(documentLink(href,source,base), null)
  }
})

test('recognize Markdown, HTML, transcript and recorded artifacts', () => {
  assert.equal(documentFormat('text/markdown;charset=utf-8','transcript'), 'markdown')
  assert.equal(documentFormat('text/html','page'), 'html')
  assert.equal(documentFormat('application/octet-stream','old.json'), 'json')
  assert.equal(documentFormat('text/plain','settings.yaml'), 'yaml')
  assert.equal(documentFormat('application/yaml','configuration'), 'yaml')
  assert.equal(documentFormat('application/x-yaml','configuration'), 'yaml')
  assert.equal(documentFormat('application/octet-stream','feed.xml'), 'xml')
  assert.equal(documentFormat('application/xml','payload'), 'xml')
  assert.equal(documentFormat('application/problem+json','payload'), 'json')
  assert.equal(documentFormat('application/pdf','paper.pdf'), 'binary')
  assert.equal(documentFormat('text/plain','session-0.txt'), 'text')
  assert.equal(recordType({format:'corpus-baseline-v1'},'baseline.json'),'Baseline manifest')
  assert.equal(recordType({changes:[]},'foo.json'),'Comparison record')
})
