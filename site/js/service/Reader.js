import {CORE, CONTEXT, isRef, parseKey, refKey, refOf} from './resources.js';

const SKOS = 'skos.chthonios.org/v1';
const PROV = 'prov.chthonios.org/v1';
const BIBO = 'bibo.chthonios.org/v1';
const FLOW = 'flow.chthonios.org/v1';
const PARENT = 'iac.chthonios.org/parent-resource';
const SOURCE = 'context.chthonios.org/source';
const PAGE_SIZE = 40;
const HAS_PART = 'rdf.chthonios.org/v1/dcterms/Property/hasPart';
const PART_LIMIT = 50;
const SEARCH_FIELDS = new Set(['name', 'subject', 'predicate', 'object', 'context']);

function segment(value) {
  if (typeof value !== 'string' || !value || value === '.' || value === '..' || /[/\\\u0000-\u001f]/.test(value)) {
    throw new Error('Invalid resource path segment.');
  }
  return encodeURIComponent(value);
}

function resourcePath(ref) {
  if (!isRef(ref)) throw new Error('A complete resource reference is required.');
  return '/namespaces/' + [ref.namespace, ref.kind, ref.name].map(segment).join('/');
}

function documentPath(ref) {
  if (!isRef(ref) || ref.kind !== 'Document' || ref.apiVersion !== CORE) throw new Error('A core Document reference is required.');
  return '/documents/' + segment(ref.namespace) + '/' + segment(ref.name);
}

function flowPath(ref) {
  if (ref?.apiVersion !== FLOW || ref.kind !== 'Flow') throw new Error('A Flow reference is required.');
  return resourcePath(ref);
}

function paging({offset = 0, limit = PAGE_SIZE} = {}) {
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1) throw new Error('Invalid page.');
  return {offset, limit};
}

function slicePage(rows, options) {
  const {offset, limit} = paging(options);
  const items = rows.slice(offset, offset + limit);
  return {items, next: offset + items.length < rows.length ? offset + items.length : null, count: rows.length};
}

function resourcePage(data, options, aggregate = false) {
  const items = data?.spec?.items;
  if (!Array.isArray(items)) throw new Error('IAC returned an invalid ResourceList.');
  const {offset, limit} = paging(options);
  const meta = data.metadata ?? {};
  // Older aggregate responses report only the number of input rows, before list transforms.
  if (aggregate && meta.count === 0 && Number.isSafeInteger(meta.size) && meta.size > 0) {
    return {items, next: offset + meta.size, count: null};
  }
  let count = Number.isSafeInteger(meta.count) && meta.count >= 0 ? meta.count : null;
  if (aggregate && count === 0 && offset > 0) count = null;
  const size = aggregate && Number.isSafeInteger(meta.size) ? meta.size : items.length;
  const more = meta.continue ?? (count === null ? size >= limit : offset + size < count);
  if (more && (size <= 0 || (meta.offset != null && meta.offset !== offset))) {
    throw new Error('IAC returned a non-advancing resource page.');
  }
  return {items, next: more ? offset + size : null, count};
}

async function allPages(read) {
  const items = [];
  let offset = 0;
  do {
    const page = await read(offset);
    items.push(...page.items);
    offset = page.next;
  } while (offset !== null);
  return items;
}

function searchClause({query = '', queryField = 'name'}) {
  if (!query.trim()) return [];
  if (!SEARCH_FIELDS.has(queryField)) throw new Error('Unknown search field.');
  return [queryField + ' like %' + query.trim() + '%'];
}

async function digest(bytes) {
  if (!globalThis.crypto?.subtle) throw new Error('SHA-256 verification needs HTTPS or localhost.');
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
}

// A graph belongs to the graph its dcterms.isPartOf names, when that graph is in the same list.
export function groupGraphs(resources) {
  const graphs = new Map(resources.map(resource => [refKey(resource), resource]));
  const parents = new Map();
  for (const [key, resource] of graphs) {
    const parent = [resource.spec?.dcterms?.isPartOf].flat().map(refKey).find(value => value !== key && graphs.has(value));
    if (parent) parents.set(key, parent);
  }
  const children = new Map();
  const roots = [];
  for (const key of graphs.keys()) {
    const seen = new Set([key]);
    let top = key;
    while (parents.has(top) && !seen.has(parents.get(top))) seen.add(top = parents.get(top));
    // Graphs that name each other as parent have no top, so each stands alone.
    if (top === key || parents.has(top)) roots.push(key);
    else children.set(parents.get(key), [...(children.get(parents.get(key)) ?? []), key]);
  }
  const under = (key, within) => (children.get(key) ?? []).flatMap(child =>
    [{resource: graphs.get(child), within}, ...under(child, graphs.get(child))]);
  return roots.map(key => ({resource: graphs.get(key), topics: under(key, null)}));
}

function isDocument(ref) {
  return isRef(ref) && ref.kind === 'Document' && ref.apiVersion === CORE;
}

export class Reader {
  constructor(client) {
    this.client = client;
    this.baselineCursors = new WeakMap();
  }

  get base() { return this.client.base; }

  async list(path, params, options = {}, aggregate = false) {
    const data = await this.client.get(path, {...params, ...paging(options)}, options.signal);
    return resourcePage(data, options, aggregate);
  }

  kind(namespace, apiVersion, kind, options = {}) {
    if (!apiVersion) throw new Error('Choose an API version for the kind.');
    const path = namespace == null ? '/kinds/' + segment(kind) : '/namespaces/' + segment(namespace) + '/' + segment(kind);
    const w = [...(options.where ?? []), ...searchClause(options)];
    return this.list(path, {apiVersion, ...(w.length && {w}), ...(options.sort && {s: options.sort})}, options);
  }

  namespaces(options = {}) {
    return this.kind('default', CORE, 'Namespace', options);
  }

  async collection(namespace, tab, options = {}) {
    switch (tab) {
      case 'graphs':
        return this.kind(namespace, PROV, 'Entity', {...options, where: ['name like g-%']});
      case 'schemes':
        return this.kind(namespace, SKOS, 'ConceptScheme', options);
      case 'statements':
        return this.kind(namespace, CONTEXT, 'Statement', options);
      case 'documents':
        return this.documents(namespace, options);
      case 'resources':
        return this.namespaceResources(namespace, options);
      default:
        throw new Error('Unknown namespace collection.');
    }
  }

  // Every corpus in a namespace: its main graph, and the topic graphs that are part of it.
  async corpora(namespace, signal) {
    return groupGraphs(await allPages(offset => this.collection(namespace, 'graphs', {offset, limit: 200, signal})));
  }

  // The sections of a corpus: the parts of its source documents, in order.
  async parts(corpus, signal) {
    const sources = [corpus.spec?.dcterms?.source].flat().filter(isRef).map(refKey);
    if (!sources.length) return [];
    const all = await allPages(offset => this.kind(corpus.metadata.namespace, BIBO, 'DocumentPart', {offset, limit: 200, signal}));
    const place = part => sources.indexOf(refKey([part.spec?.dcterms?.isPartOf].flat()[0]));
    return all.filter(part => place(part) >= 0).sort((a, b) => place(a) - place(b) ||
      a.metadata.name.localeCompare(b.metadata.name, 'en', {numeric: true}));
  }

  async namespaceResources(namespace, options = {}) {
    const path = '/namespaces/' + segment(namespace) + '/-/resources';
    const query = options.query?.trim().toLowerCase();
    if (!query) return this.list(path, {}, options, true);
    const {offset, limit} = paging(options);
    const items = [];
    let next = offset;
    let batch = Math.max(limit, PAGE_SIZE);
    do {
      options.signal?.throwIfAborted();
      const params = {offset: next, limit: batch};
      const data = await this.client.get(path, params, options.signal);
      const page = resourcePage(data, params, true);
      const matches = page.items.filter(item => item.metadata?.name?.toLowerCase().includes(query));
      const remaining = limit - items.length;
      if (matches.length > remaining) {
        if (data.metadata?.size != null && data.metadata.size !== page.items.length) {
          // List transforms dropped some input rows. A smaller read gives an exact source cursor.
          if (batch === remaining) throw new Error('IAC returned more resources than the requested page size.');
          batch = remaining;
          continue;
        }
        next += page.items.indexOf(matches[remaining - 1]) + 1;
        items.push(...matches.slice(0, remaining));
        break;
      }
      items.push(...matches);
      next = page.next;
      batch = Math.max(limit, PAGE_SIZE);
    } while (next !== null && items.length < limit);
    return {items, next, count: !offset && next === null ? items.length : null, sourceOffset: offset};
  }

  async documents(namespace, options = {}) {
    // Each group has an independent name index. Translate one display offset into their concatenated lists.
    const groups = [[CORE, 'Document'], [BIBO, 'Document'], [BIBO, 'DocumentPart']];
    const {offset, limit} = paging(options);
    const items = [];
    let start = offset;
    let total = 0;
    let partial = false;
    for (const [version, kind] of groups) {
      // The count is still needed when the display page ends in an earlier group.
      const remaining = Math.max(1, limit - items.length);
      const read = (offset, limit) => this.kind(namespace, version, kind, {...options, offset, limit});
      let page;
      try {
        page = await read(start, remaining);
      } catch (error) {
        if (version !== BIBO || ![400, 404].includes(error.status)) throw error;
        partial = true;
        continue;
      }
      if (items.length < limit) items.push(...page.items);
      if (page.next !== null) return {items, next: offset + items.length, count: null, partial};
      let length = page.count ?? start + page.items.length;
      // An out-of-range offset on a count-less server does not reveal the group's actual length.
      if (page.count === null && !page.items.length && start > 0) {
        let cursor = 0;
        do {
          const earlier = await read(cursor, PAGE_SIZE);
          length = cursor + earlier.items.length;
          cursor = earlier.next;
        } while (cursor !== null && cursor < start);
      }
      total += length;
      start = Math.max(0, start - length);
    }
    return {items, count: total, next: offset + items.length < total ? offset + items.length : null, partial};
  }

  async catalog(options = {}) {
    const read = kind => allPages(offset => this.kind('default', CORE, kind, {offset, limit: 50, signal: options.signal}));
    const [groups, aliases, crds] = await Promise.all([read('ApiGroup'), read('Aliases'), read('CustomResourceDefinition')]);
    const entries = new Map();
    const globalKinds = new Set(['Namespace', 'ApiGroup', 'Aliases', 'ResourceSchema', 'ResourceIndexPolicy', 'CustomResourceDefinition']);
    function entry(apiVersion, kind) {
      if (!apiVersion || !kind) throw new Error('Invalid kind declaration.');
      const key = apiVersion + '/' + kind;
      if (!entries.has(key)) entries.set(key, {
        apiVersion, kind, aliases: [], global: (apiVersion === CORE && globalKinds.has(kind)) ||
          (apiVersion === 'rbac.chthonios.org/v1' && ['User', 'Group'].includes(kind))
      });
      return entries.get(key);
    }
    for (const group of groups) {
      for (const version of group.spec?.versions ?? []) {
        for (const resource of version.resources ?? []) entry(group.metadata.name + '/' + version.path, resource.kind);
      }
    }
    for (const {spec} of aliases) {
      // Built-in RBAC aliases advertise the legacy core group.
      const api = spec.apiVersion === CORE && ['Role', 'RoleBinding', 'User', 'Group'].includes(spec.kind) ?
        'rbac.chthonios.org/v1' : spec.apiVersion;
      entry(api, spec.kind).aliases.push(...(spec.names ?? []));
    }
    for (const {spec} of crds) {
      const value = entry(spec.apiVersion, spec.kind);
      value.global = Boolean(spec.global);
      value.aliases.push(...(spec.aliases ?? []));
    }
    const query = options.query?.trim().toLowerCase() ?? '';
    const rows = [...entries.values()].filter(row =>
      (!row.global || !options.namespace || options.namespace === 'default') &&
      [row.kind, row.apiVersion, ...row.aliases].some(value => value.toLowerCase().includes(query)));
    rows.forEach(row => { row.aliases = [...new Set(row.aliases)]; });
    rows.sort((a, b) => a.kind.localeCompare(b.kind) || a.apiVersion.localeCompare(b.apiVersion));
    return slicePage(rows, options);
  }

  detail(ref, signal) {
    return this.client.get(resourcePath(ref), {apiVersion: ref.apiVersion}, signal);
  }

  // One graph, or several read as one.
  graphStatements(graphs, options = {}) {
    const keys = [graphs].flat().map(refKey);
    if (keys.length > PART_LIMIT) throw new Error('This corpus has too many topics to show together. Choose a topic.');
    const context = keys.length === 1 ? 'context = ' + keys[0] : 'context in (' + keys.join(',') + ')';
    return this.kind(null, CONTEXT, 'Statement', {...options, where: [context, ...(options.where ?? [])]});
  }

  // The claims that come from one section. The server can't search by section, so every claim is read.
  async partStatements(graphs, part, {offset, limit, ...options} = {}) {
    const all = await allPages(from => this.graphStatements(graphs, {...options, offset: from, limit: 1000}));
    return slicePage(all.filter(item => item.metadata?.annotations?.[SOURCE] === part), {offset, limit});
  }

  relations(ref, direction, options = {}) {
    if (!['subject', 'object'].includes(direction)) throw new Error('Unknown Statement index.');
    const where = [direction + ' = ' + refKey(ref)];
    if (options.predicate) where.push('predicate = ' + refKey(options.predicate));
    return this.kind(null, CONTEXT, 'Statement', {...options, where});
  }

  children(ref, options = {}) {
    return this.kind(null, options.apiVersion ?? CONTEXT, options.kind ?? 'Statement',
      {...options, where: ['parent = ' + refKey(ref), ...(options.where ?? [])]});
  }

  revisions(ref, options = {}) {
    return this.list(resourcePath(ref) + '/-/revisions', {apiVersion: ref.apiVersion}, options);
  }

  activity(ref, options = {}) {
    return this.kind(ref.namespace, CORE, 'Event', {...options,
      where: ['parent = ' + refKey(ref), 'reporter = chthonios-context-agents'], sort: ['time asc', 'name asc']});
  }

  async transcript(graph, session, signal) {
    if (!session) return null;
    const hash = await digest(new TextEncoder().encode(JSON.stringify([refKey(graph), session])));
    const ref = {apiVersion: CORE, kind: 'Document', namespace: graph.namespace, name: 'session-' + hash.slice(0, 32) + '.txt'};
    try {
      const resource = await this.detail(ref, signal);
      return resource.metadata?.annotations?.[PARENT] === refKey(graph) ? ref : null;
    } catch (error) {
      if (error.status === 404) return null;
      throw error;
    }
  }

  document(ref, signal) { return this.client.bytes(documentPath(ref), signal); }

  documentURL(ref) { return this.base.replace(/\/$/, '') + documentPath(ref); }

  // What a player draws of a Flow, and the schema of each of its forms.
  outline(ref, signal) { return this.client.flow(flowPath(ref) + '/outline', {}, signal); }

  // A Flow's run on an input, with every answer it waits for.
  trace(ref, input, answers, signal) { return this.client.flow(flowPath(ref) + '/trace', {input, answers}, signal); }

  // The Producers of a namespace, which can answer a Flow's questions. A label says that a Producer's reply comes later.
  async producers(namespace, signal) {
    const all = await allPages(offset => this.kind(namespace, CORE, 'Producer', {offset, limit: 200, signal}));
    return all.map(({metadata}) => ({name: metadata.name, later: metadata.labels?.['flow.chthonios.org/reply'] === 'later'}))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  // Sends a message through a Producer: request waits for the reply, and send for the endpoint to take it.
  ask(namespace, producer, body, signal) {
    const path = resourcePath({apiVersion: CORE, namespace, kind: 'Producer', name: producer.name});
    return this.client.call(path + (producer.later ? '/send' : '/request'), body, signal);
  }

  // The FlowAnswer that a call's later reply is stored as, or null while there is none.
  async reply(namespace, call, signal) {
    const page = await this.kind(namespace, FLOW, 'FlowAnswer', {where: ['name = ' + call], limit: 1, signal});
    return page.items[0]?.spec?.flow ?? null;
  }

  // What the stored check of a Flow found, or null when it can't be read.
  async verdict(ref, signal) {
    const path = resourcePath({...ref, apiVersion: FLOW, kind: 'FlowCheck', name: ref.name + '-check'});
    try { return (await this.client.get(path, {apiVersion: FLOW}, signal))?.spec?.flow?.status ?? null; }
    catch (error) { signal?.throwIfAborted(); return null; }
  }

  async similar(ref, signal, options = {}) {
    if (ref.apiVersion !== CONTEXT || ref.kind !== 'Statement') throw new Error('Similarity requires a context Statement.');
    const data = await this.client.similar(resourcePath(ref) + '/similar', {apiVersion: CONTEXT, ...paging(options)}, signal);
    const candidates = data?.candidates ?? (Array.isArray(data) ? data : data?.spec?.items);
    if (!Array.isArray(candidates)) throw new Error('IAC returned an invalid similarity result.');
    const page = data?.spec?.items ? resourcePage(data, options) : slicePage(candidates, options);
    const items = [];
    const resolved = new Map();
    for (const candidate of page.items) {
      if (candidate.metadata) {
        items.push({resource: candidate, ref: refOf(candidate)});
        continue;
      }
      const raw = candidate.statement ?? candidate.ref;
      const target = typeof raw === 'string' ? parseKey(raw) : refOf({...raw, namespace: raw?.namespace || ref.namespace});
      if (!target || target.apiVersion !== CONTEXT || target.kind !== 'Statement') {
        items.push({...candidate, ref: null, error: 'Missing context Statement reference.'});
        continue;
      }
      const key = refKey(target);
      if (!resolved.has(key)) {
        try {
          resolved.set(key, {resource: await this.detail(target, signal)});
        } catch (error) {
          if (signal?.aborted || error.name === 'AbortError') throw error;
          resolved.set(key, {error: error.message});
        }
      }
      items.push({...candidate, ref: target, ...resolved.get(key)});
    }
    return {...page, items};
  }

  async verifyBaseline(record, graphKey, signal) {
    try {
      const response = await this.document(record.ref, signal);
      const bytes = await response.arrayBuffer();
      signal?.throwIfAborted();
      if (await digest(bytes) !== record.digest) throw new Error('Baseline digest does not match its filename.');
      const manifest = JSON.parse(new TextDecoder().decode(bytes));
      if (manifest.format !== 'corpus-baseline-v1' || refKey(manifest.graph) !== graphKey) {
        throw new Error('Baseline format or graph does not match the acceptance link.');
      }
      if (manifest.previous !== null && !/^[\da-f]{64}$/.test(manifest.previous ?? '')) {
        throw new Error('Invalid baseline predecessor.');
      }
      return {...record, previous: manifest.previous, fullSourceCoverage: manifest.complete, verified: true};
    } catch (error) {
      if (signal?.aborted || error.name === 'AbortError') throw error;
      return {...record, verified: false, error: error.message};
    }
  }

  async baselines(graph, options = {}) {
    const {offset, limit} = paging(options);
    const graphKey = refKey(graph);
    const base = this.base;
    const authScope = this.client.auth?.controller?.signal;
    const signals = [authScope, options.signal].filter(Boolean);
    const signal = signals.length ? AbortSignal.any(signals) : undefined;
    const previous = offset ? options.previous : null;
    const cursor = previous && this.baselineCursors.get(previous);
    // The inspector owns the previous page. Dropping the view releases its progress and records.
    if (offset && (!cursor || previous.next !== offset || cursor.graphKey !== graphKey ||
        cursor.base !== base || cursor.authScope !== authScope)) {
      throw new Error('Baseline history changed. Reopen this graph to read its current records.');
    }
    const progress = cursor ? {...cursor} : {graphKey, base, authScope, links: 0, children: 0, linksUnavailable: false};
    const records = new Map((previous?.items ?? []).map(record => [refKey(record.ref), record]));
    const warnings = [...(previous?.warnings ?? [])];
    const request = {limit: Math.max(1, Math.floor(limit / 2)), signal};
    async function readSource(source, title, read) {
      if (progress[source] === null) return [];
      try {
        const page = await read({...request, offset: progress[source]});
        progress[source] = page.next;
        return page.items;
      } catch (error) {
        if (signal?.aborted || error.name === 'AbortError') throw error;
        progress[source] = null;
        if (source === 'links') progress.linksUnavailable = true;
        warnings.push(title + ' could not be read. ' + error.message);
        return [];
      }
    }
    signal?.throwIfAborted();
    const [links, documents] = await Promise.all([
      readSource('links', 'Graph document links', opts => this.graphStatements(graph, {...opts,
        where: ['subject = ' + graphKey, 'object like ' + CORE + '/%/Document/%.json']})),
      readSource('children', 'Graph-owned documents', opts => this.children(graph, {...opts,
        apiVersion: CORE, kind: 'Document', where: ['name like %.json']}))
    ]);
    signal?.throwIfAborted();
    for (const resource of documents) {
      const ref = refOf(resource);
      if (isDocument(ref) && ref.name.endsWith('.json') && !records.has(refKey(ref))) {
        records.set(refKey(ref), {ref, accepted: false});
      }
    }
    for (const link of links) {
      const {subject, context, predicate, object} = link.spec ?? {};
      if (graphKey !== refKey(subject) || graphKey !== refKey(context) || !isDocument(object) || !object.name.endsWith('.json')) continue;
      const key = refKey(object);
      const entry = records.get(key) ?? {ref: object, accepted: false};
      const match = /^baseline-([\da-f]{64})\.json$/.exec(object.name);
      if (match && refKey(predicate) === HAS_PART && object.namespace === graph.namespace &&
          link.metadata?.name === object.name.slice(0, -5)) {
        records.set(key, {...entry, accepted: true, digest: match[1], link: refOf(link)});
      } else if (!entry.link) records.set(key, {...entry, link: refOf(link)});
    }
    // The first page discovers records. Each requested continuation verifies a bounded batch.
    const pending = [...records.values()].filter(record => record.accepted && record.verified === undefined);
    if (previous) {
      for (const record of pending.splice(0, Math.min(4, limit))) {
        signal?.throwIfAborted();
        records.set(refKey(record.ref), await this.verifyBaseline(record, graphKey, signal));
      }
    }
    signal?.throwIfAborted();
    const more = progress.links !== null || progress.children !== null || pending.length > 0;
    const accepted = [...records.values()].filter(record => record.accepted);
    const digests = new Set(accepted.filter(record => record.verified).map(record => record.digest));
    const predecessors = new Set(accepted.filter(record => record.verified && record.previous).map(record => record.previous));
    const complete = !more && !warnings.length && accepted.every(record => record.verified) &&
      [...predecessors].every(value => digests.has(value));
    const items = [...records.values()].map(record => ({...record,
      acceptanceUnknown: !record.accepted && (progress.links !== null || progress.linksUnavailable),
      head: complete && record.accepted && !predecessors.has(record.digest)}));
    const heads = items.filter(item => item.head).map(item => item.ref);
    const page = {items, count: more || warnings.length ? null : items.length, next: more ? offset + 1 : null,
      replace: true, heads, competing: heads.length > 1, complete, warnings};
    if (more) this.baselineCursors.set(page, progress);
    return page;
  }
}
