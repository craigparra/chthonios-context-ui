import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Reader} from '../site/js/service/Reader.js';
import {CORE, CONTEXT, refKey, refOf, parseKey, label, description, termText} from '../site/js/service/resources.js';

const graph = {namespace: 'acme', apiVersion: 'prov.chthonios.org/v1', kind: 'Entity', name: 'g-design'};
const statement = {apiVersion: CONTEXT, kind: 'Statement', namespace: 'external', name: 'rule'};
const doc = name => ({apiVersion: CORE, kind: 'Document', namespace: 'acme', name});
const manifest = (ref, spec = {}, annotations = {}) => ({apiVersion: ref.apiVersion, kind: ref.kind, metadata: {name: ref.name, namespace: ref.namespace, annotations}, spec});
const list = (items = [], metadata = {count: items.length, continue: false}) => ({spec: {items}, metadata});
const hash = data => createHash('sha256').update(data).digest('hex');

test('typed identity, language fallback, structural literals and version collisions', () => {
  const r = manifest(graph, {rdfs: {label: [{value: 'Nom', language: 'fr'}, {value: 'Name', language: 'en-GB'}]}, skos: {definition: {value: 'Définition', language: 'fr'}}});
  assert.equal(label(r), 'Name');
  assert.equal(label(r, 'fr'), 'Nom');
  assert.equal(description(r), 'Définition');
  assert.deepEqual(parseKey(refKey(r)), graph);
  assert.deepEqual(refOf({apiVersion: CORE, kind: 'Namespace', metadata: {name: 'acme'}}),
    {apiVersion: CORE, kind: 'Namespace', name: 'acme', namespace: 'default'});
  assert.notEqual(refKey(doc('shared')), refKey({...doc('shared'), apiVersion: 'bibo.chthonios.org/v1'}));
  assert.equal(termText({value: 'blanc', language: 'fr'}), '"blanc"@fr');
  assert.equal(termText({value: 1, datatype: 'xsd:int'}), '"1"^^xsd:int');
  assert.equal(termText({value: {toString: 123}}), '{"value":{"toString":123}}');
});

test('aggregate cursor advances by source size through transformed empty pages', async () => {
  const calls = [];
  const reader = new Reader({get(path, params) {
    assert.equal(path, '/namespaces/acme/-/resources');
    calls.push(params.offset);
    if (!params.offset) return list([], {count: 0, size: 2});
    if (params.offset === 2) return list([manifest(graph)], {count: 0, size: 1});
    return list([], {count: 0, size: 0});
  }});
  const first = await reader.collection('acme', 'resources', {limit: 2});
  assert.deepEqual(first, {items: [], next: 2, count: null});
  const second = await reader.collection('acme', 'resources', {limit: 2, offset: first.next});
  assert.equal(second.next, 3);
  const last = await reader.collection('acme', 'resources', {limit: 2, offset: second.next});
  assert.equal(last.next, null);
  assert.deepEqual(calls, [0, 2, 3]);
});

test('named graph, term and parent reads use versioned global indexes, preserve the abort signal and carry server continuations', async () => {
  const calls = [];
  const signal = new AbortController().signal;
  const reader = new Reader({get(path, params, passedSignal) {
    assert.equal(passedSignal, signal);
    calls.push([path, params]);
    return list([manifest(statement)], {continue: true, count: 9, offset: 3, size: 1});
  }});
  const options = {signal, offset: 3, limit: 8};
  const page = await reader.graphStatements(graph, {...options, queryField:'subject', query:'Person'});
  assert.deepEqual(refOf(page.items[0]), statement);
  assert.deepEqual([page.count, page.next], [9, 4]);
  await reader.collection('acme', 'statements', options);
  await reader.relations(graph, 'subject', options);
  await reader.relations(graph, 'object', options);
  await reader.children(graph, {...options, kind: 'Document', apiVersion: CORE});
  await reader.revisions(graph, options);
  assert.deepEqual(calls.map(([path]) => path), ['/kinds/Statement','/namespaces/acme/Statement','/kinds/Statement','/kinds/Statement','/kinds/Document','/namespaces/acme/Entity/g-design/-/revisions']);
  assert.deepEqual(calls[0][1].w, ['context = ' + refKey(graph), 'subject like %Person%']);
  assert.deepEqual(calls[2][1].w, ['subject = ' + refKey(graph)]);
  assert.deepEqual(calls[3][1].w, ['object = ' + refKey(graph)]);
  assert.deepEqual(calls[4][1].w, ['parent = ' + refKey(graph)]);
  assert.deepEqual(calls.map(([,p]) => p.apiVersion), [CONTEXT,CONTEXT,CONTEXT,CONTEXT,CORE,graph.apiVersion]);
});

test('catalog merges ApiGroups, Aliases and CRDs without merging colliding kinds', async () => {
  const reader = new Reader({get(path, params) {
    assert.equal(params.apiVersion, CORE);
    const kind = path.split('/').pop();
    if (kind === 'ApiGroup') return list([{metadata: {name:'iac.chthonios.org'}, spec:{versions:[{path:'v1', resources:[{kind:'Document'},{kind:'ApiGroup'}]}]}}]);
    if (kind === 'Aliases') return list([{spec:{apiVersion:CORE,kind:'Document',names:['file']}}]);
    if (kind === 'CustomResourceDefinition') return list([{spec:{apiVersion:'bibo.chthonios.org/v1',kind:'Document',aliases:['publication']}}]);
    assert.fail(path);
  }});
  const page = await reader.catalog({namespace:'acme'});
  assert.deepEqual(page.items.map(k => [k.apiVersion,k.kind,k.aliases]), [
    ['bibo.chthonios.org/v1','Document',['publication']], [CORE,'Document',['file']]
  ]);
});

test('documents page across core and bibliographic representations', async () => {
  const documents = {
    [CORE + '/Document']: ['x', 'y'], ['bibo.chthonios.org/v1/Document']: ['x'],
    ['bibo.chthonios.org/v1/DocumentPart']: ['part']
  };
  const reader = new Reader({get(path, params) {
    const kind = path.split('/').pop();
    const entries = documents[params.apiVersion + '/' + kind];
    const items = entries.slice(params.offset,params.offset + params.limit)
      .map(name => manifest({...doc(name), apiVersion:params.apiVersion, kind}));
    return list(items,{count:entries.length, continue:params.offset + items.length < entries.length});
  }});
  const page = await reader.collection('acme','documents',{limit:3});
  assert.equal(page.next,3);
  assert.deepEqual(page.items.map(refKey), [refKey(doc('x')),refKey(doc('y')),'bibo.chthonios.org/v1/acme/Document/x']);
  const last = await reader.collection('acme','documents',{offset:page.next,limit:3});
  assert.deepEqual(last.items.map(r=>r.kind),['DocumentPart']);
  assert.equal(last.next,null);
});

test('workflow activity is filtered and sorted before paging, transcripts require the same graph parent', async () => {
  const signal = new AbortController().signal;
  const transcript = doc('session-' + hash(JSON.stringify([refKey(graph),'session-1'])).slice(0,32) + '.txt');
  let parent = refKey(graph);
  const reader = new Reader({get(path, params, sig) {
    assert.equal(sig,signal);
    if (path.endsWith('/Event')) {
      assert.deepEqual(params.w, ['parent = ' + parent,'reporter = chthonios-context-agents']);
      assert.deepEqual(params.s, ['time asc','name asc']);
      assert.equal(path,'/namespaces/acme/Event');
      return list([]);
    }
    assert.equal(path,'/namespaces/acme/Document/' + transcript.name);
    return manifest(transcript, {}, {'iac.chthonios.org/parent-resource':parent});
  }});
  await reader.activity(graph,{signal});
  assert.deepEqual(await reader.transcript(graph,'session-1',signal),transcript);
  parent = refKey({...graph,name:'g-another'});
  assert.equal(await reader.transcript(graph,'session-1',signal),null);
});

test('similar resolves candidates once per full reference and retains unavailable evidence', async () => {
  const calls = [];
  const other = {...statement,namespace:'other'};
  const reader = new Reader({
    similar(path, params) {
      assert.equal(path,'/namespaces/external/Statement/rule/similar');
      assert.equal(params.apiVersion,CONTEXT);
      return {candidates:[{statement,via:'same-claim'},{statement,via:'pattern'},{statement:other}]};
    },
    get(path, params) {
      assert.equal(params.apiVersion,CONTEXT);
      calls.push(path);
      if (path.includes('/other/')) throw new Error('Missing Statement');
      return manifest(statement);
    }
  });
  const page = await reader.similar(statement);
  assert.equal(page.count,3);
  assert.deepEqual(page.items.map(item=>item.ref),[statement,statement,other]);
  assert.equal(page.items[1].via,'pattern');
  assert.equal(page.items[2].error,'Missing Statement');
  assert.equal(calls.length,2);
});

test('baseline discovery verifies exact bytes, retains independent heads and pending graph children', async () => {
  const bytes = new Map();
  const links = [];
  function baseline(previous, decision) {
    const raw = JSON.stringify({format:'corpus-baseline-v1', graph, previous, decision, claims:[{id:'c1',quote:'Source words.'}]});
    const digest = hash(raw);
    const file = doc('baseline-' + digest + '.json');
    bytes.set(file.name,raw);
    const predicate = {apiVersion:'rdf.chthonios.org/v1', namespace:'dcterms', kind:'Property', name:'hasPart'};
    links.push(manifest({...statement,name:file.name.slice(0,-5)}, {subject:graph, predicate, context:graph, object:file}));
    return digest;
  }
  const base = baseline(null,'initial');
  baseline(base,'review A');
  baseline(base,'review B');
  const pending = doc('comparison-source-2.json');
  const reader = new Reader({
    get(path, params) {
      if (path.endsWith('/Document')) return list([manifest(pending)]);
      assert.equal(path,'/kinds/Statement');
      assert.ok(params.w.includes('context = ' + refKey(graph)));
      assert.ok(params.w.includes('subject = ' + refKey(graph)));
      return list(links);
    },
    bytes(path) { return new Response(bytes.get(path.split('/').pop())); }
  });
  const page = await reader.baselines(graph);
  assert.equal(page.competing,true);
  assert.equal(page.heads.length,2);
  assert.equal(page.complete,true);
  assert.equal(page.items.find(x=>x.ref.name===pending.name).accepted,false);
  assert.equal(page.items.find(x=>x.digest===base).head,false);
  bytes.set('baseline-' + base + '.json','{}');
  const broken = await reader.baselines(graph);
  assert.equal(broken.complete,false);
  assert.match(broken.items.find(x=>x.digest===base).error,/digest/);
});

test('core byte reads use escaped filenames and reject refs to bibliographic Documents', async () => {
  const ref = doc('my file.md');
  const path = '/documents/acme/my%20file.md';
  const reader = new Reader({base:'https://reader.test/custom/iac/', bytes(value) {
    assert.equal(value,path);
    return new Response('abc');
  }});
  assert.equal(await (await reader.document(ref)).text(),'abc');
  assert.equal(reader.documentURL(ref),'https://reader.test/custom/iac' + path);
  assert.throws(()=>reader.document({...ref,apiVersion:'bibo.chthonios.org/v1'}),/core Document/);
});

test('document paging supports count-less lists and endpoints with only core Documents', async () => {
  const files = [doc('one'),doc('two')].map(ref => manifest(ref));
  const bibliographic = manifest({...doc('three'), apiVersion:'bibo.chthonios.org/v1'});
  const reader = new Reader({get(path, params) {
    if (path.endsWith('/DocumentPart')) throw Object.assign(new Error('Kind unavailable'),{status:400});
    const group = params.apiVersion === CORE ? files : [bibliographic];
    return list(group.slice(params.offset,params.offset + params.limit),{continue:params.offset + params.limit < group.length});
  }});
  const last = await reader.collection('acme','documents',{limit:2,offset:2});
  assert.deepEqual(last.items,[bibliographic]);
  assert.equal(last.count,3);
  assert.equal(last.next,null);
  assert.equal(last.partial,true);
});
