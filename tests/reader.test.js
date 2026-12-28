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
  const forged = {...links[0], metadata: {...links[0].metadata}, spec: {...links[0].spec,
    predicate: {namespace:'rdf', apiVersion:'rdf.chthonios.org/v1', kind:'Property', name:'type'}}};
  forged.spec.object = doc('baseline-' + 'b'.repeat(64) + '.json');
  forged.metadata.name = forged.spec.object.name.slice(0,-5);
  links.push(forged);
  const downloads = [];
  const reader = new Reader({
    get(path, params) {
      if (path.endsWith('/Document')) return list([manifest(pending)]);
      assert.equal(path,'/kinds/Statement');
      assert.ok(params.w.includes('context = ' + refKey(graph)));
      assert.ok(params.w.includes('subject = ' + refKey(graph)));
      return list(links);
    },
    bytes(path) {
      downloads.push(path);
      return new Response(bytes.get(path.split('/').pop()));
    }
  });
  const first = await reader.baselines(graph);
  assert.deepEqual(downloads,[]);
  assert.equal(first.complete,false);
  assert.equal(first.items.find(x=>x.ref.name===forged.spec.object.name).accepted,false);
  assert.deepEqual(first.heads,[]);
  const page = await reader.baselines(graph,{offset:first.next,previous:first});
  assert.equal(page.competing,true);
  assert.equal(page.heads.length,2);
  assert.equal(page.complete,true);
  assert.equal(page.items.find(x=>x.ref.name===pending.name).accepted,false);
  assert.equal(page.items.find(x=>x.digest===base).head,false);
  assert.equal(downloads.length,3);
  bytes.set('baseline-' + base + '.json','{}');
  const refreshed = await reader.baselines(graph);
  const broken = await reader.baselines(graph,{offset:refreshed.next,previous:refreshed});
  assert.equal(broken.complete,false);
  assert.deepEqual(broken.heads,[]);
  assert.match(broken.items.find(x=>x.digest===base).error,/digest/);
});

test('baseline status stays unknown when acceptance links are denied, with accessible child records preserved', async () => {
  const file = doc('comparison-02.json');
  const reader = new Reader({get(path) {
    if (path.endsWith('/Statement')) throw Object.assign(new Error('Access denied (403).'),{status:403});
    return list([manifest(file)]);
  }});
  const page = await reader.baselines(graph);
  assert.equal(page.complete,false);
  assert.equal(page.next,null);
  assert.deepEqual(page.heads,[]);
  assert.deepEqual(page.items[0].ref,file);
  assert.equal(page.items[0].acceptanceUnknown,true);
  assert.match(page.warnings.join(' '),/403/);
});

test('baseline continuation verifies each accepted file once and enforces endpoint, credential and cancellation scopes', async () => {
  const files = new Map();
  const links = Array.from({length: 7}, (_,i) => {
    const bytes = JSON.stringify({format:'corpus-baseline-v1',graph,previous:null,decision:i});
    const file = doc('baseline-' + hash(bytes) + '.json');
    files.set(file.name,bytes);
    const predicate = {apiVersion:'rdf.chthonios.org/v1',kind:'Property',namespace:'dcterms',name:'hasPart'};
    return manifest({...statement,name:file.name.slice(0,-5)}, {subject:graph,context:graph,predicate,object:file});
  });
  const reads = [];
  const client = {base:'https://one/iac/',auth:{controller:new AbortController()},
    get(path,params) {
      if (path.endsWith('/Document')) return list([]);
      const items = links.slice(params.offset,params.offset + params.limit);
      return list(items,{count:links.length,offset:params.offset,continue:params.offset + items.length < links.length});
    },
    bytes(path) {
      const name = path.split('/').pop();
      reads.push(name);
      return new Response(files.get(name));
    }};
  const reader = new Reader(client);
  const first = await reader.baselines(graph,{limit:8});
  assert.equal(first.items.length,4);
  assert.equal(reads.length,0);
  client.base = 'https://two/iac/';
  await assert.rejects(reader.baselines(graph,{limit:8,offset:first.next,previous:first}),/history changed/);
  client.base = 'https://one/iac/';
  const signal = AbortSignal.abort();
  await assert.rejects(reader.baselines(graph,{limit:8,offset:first.next,previous:first,signal}),{name:'AbortError'});
  const second = await reader.baselines(graph,{limit:8,offset:first.next,previous:first});
  assert.equal(second.items.length,7);
  assert.equal(reads.length,4);
  assert.deepEqual(second.heads,[]);
  const last = await reader.baselines(graph,{limit:8,offset:second.next,previous:second});
  assert.equal(last.next,null);
  assert.equal(last.heads.length,7);
  assert.equal(reads.length,new Set(reads).size);
  const previous = client.auth.controller;
  client.auth.controller = new AbortController();
  previous.abort();
  await assert.rejects(reader.baselines(graph,{limit:8,offset:second.next,previous:second}),/history changed/);
});

test('aggregate search returns matches beyond the first source page and retains a raw continuation', async () => {
  const rows = ['a','b','entry-c','d','entry-e','entry-f','g'].map(name=>manifest(doc(name)));
  const offsets = [];
  const reader = new Reader({get(path,params) {
    offsets.push(params.offset);
    const items = rows.slice(params.offset,params.offset + Math.min(params.limit, 2));
    return list(items,{count:rows.length,offset:params.offset,size:items.length,continue:params.offset + items.length < rows.length});
  }});
  const first = await reader.collection('acme','resources',{limit:2,query:'entry'});
  assert.deepEqual(first.items.map(x=>x.metadata.name),['entry-c','entry-e']);
  assert.equal(first.sourceOffset,0);
  assert.equal(first.next,5);
  assert.equal(first.count,null);
  const last = await reader.collection('acme','resources',{limit:2,query:'entry',offset:first.next});
  assert.deepEqual(last.items.map(x=>x.metadata.name),['entry-f']);
  assert.equal(last.sourceOffset,5);
  assert.equal(last.next,null);
  const none = await reader.collection('acme','resources',{limit:2,query:'unknown'});
  assert.equal(none.count,0);
  assert.equal(none.next,null);
  assert.ok(offsets.includes(4));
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

test('filtered aggregate pagination preserves matches when list transforms omit source rows', async () => {
  const source = [null, 'match-a', null, 'match-b', null, 'match-c'];
  const reader = new Reader({get(path, params) {
    const input = source.slice(params.offset, params.offset + params.limit);
    return list(input.filter(Boolean).map(name => manifest(doc(name))), {count:0, size:input.length});
  }});
  const first = await reader.collection('acme','resources',{limit:2,query:'match'});
  assert.deepEqual(first.items.map(row=>row.metadata.name),['match-a','match-b']);
  const last = await reader.collection('acme','resources',{limit:2,query:'match',offset:first.next});
  assert.deepEqual(last.items.map(row=>row.metadata.name),['match-c']);
  assert.equal(last.next,null);
});

test('a Flow is outlined and traced, and its check is read when there is one', async () => {
  const flow = {apiVersion:'flow.chthonios.org/v1', kind:'Flow', namespace:'acme', name:'loan'};
  const posts = [];
  let check = () => ({spec:{flow:{status:'sound'}}});
  const reader = new Reader({
    flow(path, body) { posts.push([path, body]); return {}; },
    get(path, params) {
      assert.equal(path, '/namespaces/acme/FlowCheck/loan-check');
      assert.equal(params.apiVersion, 'flow.chthonios.org/v1');
      return check();
    }});
  await reader.outline(flow);
  await reader.trace(flow, {amount:1}, {});
  assert.deepEqual(posts, [['/namespaces/acme/Flow/loan/outline', {}], ['/namespaces/acme/Flow/loan/trace', {input:{amount:1}, answers:{}}]]);
  assert.equal(await reader.verdict(flow), 'sound');
  check = () => { throw Object.assign(new Error('none'), {status:404}); };
  assert.equal(await reader.verdict(flow), null);
  assert.throws(() => reader.outline({...flow, kind:'FlowCheck'}), /Flow reference/);
});

test('a Producer is found, asked and sent to, and a later reply is looked for by name', async () => {
  const posts = [], gets = [];
  let items = [];
  const reader = new Reader({
    call(path, body) { posts.push([path, body]); return 'said'; },
    get(path, params) { gets.push([path, params]); return {metadata:{}, spec:{items}}; }});
  items = [{metadata:{namespace:'acme',name:'b',labels:{'flow.chthonios.org/reply':'later'}}}, {metadata:{namespace:'acme',name:'a'}}];
  assert.deepEqual(await reader.producers('acme'), [{name:'a',later:false},{name:'b',later:true}]);
  assert.equal(gets[0][0], '/namespaces/acme/Producer');
  assert.equal(gets[0][1].apiVersion, 'iac.chthonios.org/v1');
  assert.equal(await reader.ask('acme', {name:'a',later:false}, {body:1}), 'said');
  await reader.ask('acme', {name:'b',later:true}, {body:2});
  assert.deepEqual(posts, [['/namespaces/acme/Producer/a/request',{body:1}],['/namespaces/acme/Producer/b/send',{body:2}]]);
  items = [];
  assert.equal(await reader.reply('acme', 'call-1'), null);
  assert.deepEqual(gets.at(-1), ['/namespaces/acme/FlowAnswer', {apiVersion:'flow.chthonios.org/v1', w:['name = call-1'], offset:0, limit:1}]);
  items = [{metadata:{name:'call-1'},spec:{flow:{asked:'a',reply:'null'}}}];
  assert.deepEqual(await reader.reply('acme', 'call-1'), {asked:'a',reply:'null'});
});
