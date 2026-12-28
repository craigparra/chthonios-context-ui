import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import Discover from './Discover.js';
import FlowPlayer from './FlowPlayer.js';
import { readDiscovery } from '../service/discovery.js';
import Graph from './Graph.js';
import NamespaceOverview from './NamespaceOverview.js';
import Inspector from './Inspector.js';
import { canaryNotice, profiles } from '../config/config.js';
import { CONTEXT, CORE, refKey, refOf, parseKey, label, termText } from '../service/resources.js';
import { readRoute, routeHref } from './navigation.js';
import { appearance } from './preferences.js';
import { vocabularyNames } from './vocabularies.js';

const sections = {
  discover: ['Discover', 'compass'],
  overview: ['Overview', 'house'],
  namespaces: ['Namespaces', 'squares-four'],
  resources: ['Resources', 'stack'],
  graphs: ['Named graphs', 'graph'],
  schemes: ['Concept schemes', 'tree-structure'],
  statements: ['Statements', 'arrows-left-right'],
  documents: ['Documents', 'files'],
  kinds: ['Resource kinds', 'shapes'],
  kind: ['Resources', 'stack'],
};
const globalSections = ['discover', 'namespaces', 'schemes', 'documents', 'kinds'];
const scopedSections = ['overview', 'graphs', 'statements', 'schemes', 'documents', 'resources', 'kinds'];
// Document types in the reference pack's curated BIBO vocabulary.
const sourceKinds = ['Article','Book','BookSection','Chapter','Collection','Document','DocumentPart','Email','Excerpt','LegalDocument','Letter','Manual','Note','Patent','Quote','Report','Series','Slide','Slideshow','Specification','Standard','Webpage','Website'];
const globalKinds = { schemes: ['skos.chthonios.org/v1', 'ConceptScheme'], documents: [CORE, 'Document'] };
const intro = {
  discover: 'Open a corpus index to see its sources and the questions it can answer.',
  namespaces: 'Open a namespace to explore its graphs, vocabulary and source documents.',
  resources: 'Browse the resources held in this namespace.',
  graphs: 'Open a corpus to see all its claims, then narrow them by topic.',
  schemes: 'Follow concepts, their relationships and the schemes that organize them.',
  statements: 'Follow a claim from its subject and predicate to its object and evidence.',
  documents: 'Read source material, published graph views and agent transcripts.',
  kinds: 'Browse the resource kinds advertised by this endpoint.',
};

export default {
  components: { Discover, FlowPlayer, NamespaceOverview, GraphView: Graph, ResourceInspector: Inspector },
  setup() {
    const client = inject('client'), auth = inject('auth'), reader = inject('reader');
    reader.client = client;
    const waking = ref(false), notice = canaryNotice(location.hostname);
    client.onWaiting = waiting => { waking.value = waiting; };
    const route = shallowRef(readRoute());
    const rows = shallowRef([]), page = ref({ next: null, count: null });
    const pending = ref(false), failure = ref(''), epoch = ref(0), signedIn = ref(false);
    const fullGraph = ref(false), fullGraphOffset = ref(null), fullGraphTrail = ref(null);
    const graphLoadProgress = ref({loaded:0, total:null});
    const search = ref(route.value.q || ''), field = ref(route.value.field || 'name');
    const dialog = ref(null), prompt = shallowRef(null), menu = ref(false);
    const username = ref(''), password = ref(''), searchInput = ref(null), modal = ref(null), firstInput = ref(null);
    const listRoot = ref(null), inspectorRoot = ref(null);
    let resolveLogin, activePrompt, request, lastProfile, focusBeforeDialog;
    const section = computed(() => route.value.section);
    const ns = computed(() => route.value.ns || '');
    const graphKey = computed(() => route.value.graph);
    const graph = computed(() => parseKey(graphKey.value));
    const graphTitle = ref('');
    const corpora = shallowRef([]), corpusWarning = ref(''), parts = shallowRef([]);
    // The corpus holding the open graph. Opening its main graph reads every topic too.
    const corpus = computed(() => graphKey.value ? corpora.value.find(({resource, topics}) =>
      [resource, ...topics.map(topic => topic.resource)].some(item => refKey(item) === graphKey.value)) : null);
    const graphScope = computed(() => corpus.value && refKey(corpus.value.resource) === graphKey.value ?
      [graph.value, ...corpus.value.topics.map(topic => refOf(topic.resource))] : graph.value);
    const graphHref = resource => routeHref({profile:route.value.profile, ns:resource.metadata.namespace, section:'statements',
      graph:refKey(resource), view:route.value.graph ? route.value.view : 'graph'});
    function topicLabel(item) {
      const key = refKey(item.spec?.context);
      const topic = corpus.value?.topics.find(({resource}) => refKey(resource) === key);
      return topic ? label(topic.resource) : '';
    }
    // Where a claim comes from: its topic graph, its section, or only its namespace.
    function origin(item) {
      const from = item.metadata.annotations?.['context.chthonios.org/source'];
      const part = from && parts.value.find(one => refKey(refOf(one)) === from);
      return [topicLabel(item), part && label(part)].filter(Boolean).join(' · ') || item.metadata.namespace;
    }
    const narrowTo = part => { location.hash = href({part, offset:null, trail:null, ref:null, tab:null}); };
    const claims = options => route.value.part ? reader.partStatements(graphScope.value, route.value.part, options) : reader.graphStatements(graphScope.value, options);
    const selectedKey = computed(() => route.value.ref);
    const selected = computed(() => parseKey(selectedKey.value));
    const profile = computed(() => Object.hasOwn(profiles, route.value.profile) ? profiles[route.value.profile] : null);
    const playing = computed(() => section.value === 'play' && Boolean(ns.value && route.value.flow && profile.value));
    const isStatements = computed(() => section.value === 'statements' || (section.value === 'kind' && route.value.version === CONTEXT && route.value.kind === 'Statement'));
    const title = computed(() => {
      if (graph.value) return graphTitle.value || graph.value.name;
      if (section.value === 'overview') return ns.value;
      if (section.value === 'kind') return route.value.kind;
      return sections[section.value]?.[0] || 'Unknown view';
    });
    const href = (patch) => routeHref({ ...route.value, ...patch });
    const sectionHref = (key, scope = ns.value) => routeHref({profile: route.value.profile, ns: scope, section:key});
    const openRef = (resource) => { location.hash = href({ref:refKey(resource), tab:null}); menu.value = false; };
    const openGraph = (resource) => { location.hash = routeHref({profile:route.value.profile,ns:resource.namespace,section:'statements',graph:refKey(resource),view:'graph'}); };
    const openPlayer = (resource) => { location.hash = routeHref({profile:route.value.profile,ns:resource.namespace,section:'play',flow:resource.name}); };
    const flowHref = computed(() => routeHref({profile:route.value.profile,ns:ns.value,section:'kind',version:'flow.chthonios.org/v1',kind:'Flow',
      ref:refKey({apiVersion:'flow.chthonios.org/v1',kind:'Flow',namespace:ns.value,name:route.value.flow})}));
    const hasNext = computed(() => page.value.next != null);
    const offset = computed(() => Math.max(0, Number(route.value.offset) || 0));
    const pageSize = computed(() => {
      const value = Number(route.value.limit);
      return Number.isSafeInteger(value) && value >= 1 && value <= 1000 ? value : 30;
    });
    const namespaceTitle = (row) => {
      const name = row.metadata.name;
      const serverLabel = label(row);
      return serverLabel && serverLabel !== name && serverLabel !== 'default:' + name ? serverLabel : vocabularyNames.get(name) || name;
    };
    function rowHref(row) {
      if (section.value === 'namespaces') return sectionHref('overview', row.metadata.name);
      if (section.value === 'kinds') return routeHref({profile:route.value.profile,ns:ns.value,section:'kind',version:row.apiVersion,kind:row.kind});
      if (section.value === 'graphs') return routeHref({profile:route.value.profile,ns:ns.value,section:'statements',graph:refKey(refOf(row)),view:'graph'});
      return href({ref:refKey(refOf(row)),tab:null});
    }
    function finishPrompt(result) {
      const done = resolveLogin;
      if (!done) return;
      resolveLogin = null; activePrompt = null;
      password.value = ''; username.value = ''; prompt.value = null; dialog.value = null;
      done(result);
    }
    auth.onChallenge = (challenge) => new Promise(resolve => {
      activePrompt = challenge; resolveLogin = resolve; prompt.value = challenge;
      username.value = ''; password.value = ''; dialog.value = 'login';
      const abort = () => { if (activePrompt === challenge) finishPrompt(null); };
      if (challenge.signal?.aborted) abort();
      else challenge.signal?.addEventListener('abort', abort, {once:true});
    });
    auth.onChange = (value) => { signedIn.value = value; };
    function closeDialog() {
      if (dialog.value === 'login') finishPrompt(null);
      else dialog.value = null;
    }
    watch(dialog, async (value, previous) => {
      if (value) {
        if (!previous) focusBeforeDialog = document.activeElement;
        await nextTick();
        if (!modal.value?.open) modal.value?.showModal();
        firstInput.value?.focus();
      } else {
        modal.value?.close();
        focusBeforeDialog?.focus?.();
      }
    }, {flush:'post'});
    async function load() {
      request?.abort();
      const controller = new AbortController();
      request = controller;
      rows.value = []; page.value = {next:null,count:null}; failure.value = ''; corpusWarning.value = '';
      fullGraph.value = false; fullGraphOffset.value = null; fullGraphTrail.value = null;
      graphLoadProgress.value = {loaded:0, total:null};
      pending.value = true;
      const r = route.value;
      try {
        if (lastProfile !== r.profile) {
          auth.clear(); signedIn.value = false; lastProfile = undefined;
          if (!profile.value) throw new Error('Unknown endpoint profile. Choose an endpoint to continue.');
          client.configure(new URL(profile.value.base, location.href).href, auth);
          lastProfile = r.profile;
        }
        const opts = {offset:offset.value,limit:section.value === 'namespaces' ? 48 : (r.graph && r.view === 'graph' ? pageSize.value : 30),signal:controller.signal,query:r.q || '',queryField:r.field || 'name'};
        if (r.section === 'discover') {
          const discovery = await readDiscovery(reader, controller.signal);
          if (!controller.signal.aborted) page.value = { discovery };
          return;
        }
        if ((r.section === 'overview' && r.ns) || playing.value) return;
        let result;
        if (r.graph && !graph.value) throw new Error('Invalid graph reference in this link.');
        if (graph.value) {
          let known = [], warning = '';
          try { known = await reader.corpora(graph.value.namespace, controller.signal); }
          catch (error) { warning = 'The topics of this corpus could not be read, so only this graph is shown. ' + error.message; }
          if (controller.signal.aborted) return;
          corpora.value = known; corpusWarning.value = warning;
          const found = corpus.value ? await reader.parts(corpus.value.resource, controller.signal).catch(() => []) : [];
          if (controller.signal.aborted) return;
          parts.value = found;
          result = await claims(opts);
        }
        else if (r.section === 'graphs' && r.ns && !r.q) {
          const found = await reader.corpora(r.ns, controller.signal);
          if (controller.signal.aborted) return;
          if (found.length === 1) {
            // Replacing the address keeps Back working.
            location.replace(graphHref(found[0].resource));
            return;
          }
          const items = found.slice(opts.offset, opts.offset + opts.limit);
          const end = opts.offset + items.length;
          result = {items:items.map(item => item.resource), topics:new Map(items.map(item => [refKey(item.resource), item.topics.length])),
            count:found.length, next:end < found.length ? end : null};
        }
        else if (r.section === 'namespaces') result = await reader.namespaces(opts);
        else if (r.section === 'kinds') result = await reader.catalog({...opts,namespace:r.ns});
        else if (r.section === 'kind') result = await reader.kind(r.ns || null,r.version,r.kind,opts);
        else if (r.section === 'documents' && sourceKinds.includes(r.doctype)) result = await reader.kind(r.ns || null,'bibo.chthonios.org/v1',r.doctype,opts);
        else if (r.ns && scopedSections.includes(r.section)) result = await reader.collection(r.ns,r.section,opts);
        else if (globalKinds[r.section]) result = await reader.kind(null,...globalKinds[r.section],opts);
        else throw new Error('Unknown collection. Choose a section from the navigation.');
        if (!controller.signal.aborted) { rows.value = result.items; page.value = result; }
      } catch (error) {
        if (!controller.signal.aborted) failure.value = error.message || String(error);
      } finally {
        if (!controller.signal.aborted) { pending.value = false; signedIn.value = auth.authenticated; }
      }
    }
    async function loadFullGraph() {
      if (!graph.value || pending.value) return;
      request?.abort();
      const controller = new AbortController();
      request = controller;
      pending.value = true; failure.value = ''; rows.value = []; page.value = {next:null,count:null};
      fullGraphOffset.value = offset.value;
      fullGraphTrail.value = route.value.trail || null;
      graphLoadProgress.value = {loaded:0, total:null};
      let cursor = 0;
      const items = [];
      try {
        do {
          const result = await claims({offset:cursor, limit:1000, signal:controller.signal});
          if (!result.items.length && result.next != null) throw new Error('The graph endpoint returned an empty page while more Statements were available.');
          items.push(...result.items);
          cursor = result.next;
          graphLoadProgress.value = {loaded:items.length, total:result.count};
        } while (cursor != null && !controller.signal.aborted);
        if (!controller.signal.aborted) {
          rows.value = items;
          page.value = {next:null,count:items.length};
          fullGraph.value = true;
        }
      } catch (error) {
        if (!controller.signal.aborted) failure.value = error.message || String(error);
      } finally {
        if (!controller.signal.aborted) { pending.value = false; signedIn.value = auth.authenticated; }
      }
    }
    function setPageSize(value) {
      const limit = Math.min(1000, Math.max(1, Number(value) || 30));
      location.hash = href({limit,offset:null,trail:null,ref:null,tab:null});
    }
    function showCurrentPage() {
      location.hash = href({offset:fullGraphOffset.value || null,trail:fullGraphTrail.value,ref:null,tab:null});
    }
    const scope = computed(() => JSON.stringify(['profile','section','ns','kind','version','graph','part','q','field','offset','limit','doctype'].map(k=>route.value[k])));
    watch([scope,epoch], load, {immediate:true});
    watch([graphKey, profile, epoch], async (_, __, cleanup) => {
      graphTitle.value = '';
      if (!graph.value || !profile.value) return;
      const controller = new AbortController();
      cleanup(() => controller.abort());
      try {
        const resource = await reader.detail(graph.value, controller.signal);
        if (!controller.signal.aborted) graphTitle.value = label(resource);
      } catch { /* A graph reference remains navigable without access to its metadata. */ }
    }, {immediate:true});
    function documentType(type) {
      location.hash = href({doctype:type, offset:null, trail:null, ref:null, tab:null});
    }
    const trail = computed(() => (route.value.trail || '').split(',').filter(Boolean).map(Number).filter(n => Number.isSafeInteger(n) && n >= 0));
    const nextHref = computed(() => href({offset:page.value.next,trail:[...trail.value,offset.value].join(','),ref:null,tab:null}));
    const previousHref = computed(() => href({offset:trail.value.at(-1) || null,trail:trail.value.slice(0,-1).join(','),ref:null,tab:null}));
    function selectTab(tab) { location.hash = href({tab}); }
    function syncRoute() {
      route.value = readRoute(); search.value = route.value.q || ''; field.value = route.value.field || 'name'; menu.value = false;
    }
    function refresh() { epoch.value++; }
    function logout() {
      request?.abort(); auth.clear(); signedIn.value = false; rows.value = [];
      dialog.value = null;
      location.hash = sectionHref('discover','');
      syncRoute();
      refresh();
    }
    function setProfile(id) {
      location.hash = routeHref({profile:id,section:'discover'}); dialog.value = null;
    }
    function find() { location.hash = href({q:search.value.trim(),field:field.value,offset:null,trail:null,ref:null,tab:null}); }
    function clearFind() { search.value = ''; find(); }
    function graphInfo(tab) { location.hash = href({ref:refKey(graph.value),tab}); }
    watch(selected, async (value, prev) => {
      await nextTick();
      if (value) inspectorRoot.value?.focus();
      else if (prev) listRoot.value?.focus();
    });
    function keys(event) {
      if (event.key === 'Escape' && !dialog.value) {
        if (menu.value) menu.value = false;
        else if (selected.value) location.hash = href({ref:null, tab:null});
      }
      if (event.key === '/' && !dialog.value && !['INPUT','TEXTAREA','SELECT'].includes(document.activeElement?.tagName)) {
        event.preventDefault();
        (searchInput.value ?? listRoot.value.querySelector('input[type="search"]'))?.focus();
      }
    }
    onMounted(() => { window.addEventListener('hashchange', syncRoute); window.addEventListener('keydown', keys); });
    onBeforeUnmount(() => {request?.abort(); auth.clear(); window.removeEventListener('hashchange',syncRoute);window.removeEventListener('keydown',keys);});
    return {playing,openPlayer,flowHref,waking,notice,route,section,sections,globalSections,scopedSections,intro,profiles,profile,ns,graph,selected,isStatements,title,
      corpus,corpusWarning,graphHref,parts,origin,narrowTo,
      rows,page,pending,failure,epoch,signedIn,fullGraph,pageSize,graphLoadProgress,dialog,prompt,menu,username,password,modal,firstInput,searchInput,inspectorRoot,listRoot,search,field,appearance,reader,
      href,selectTab,sectionHref,rowHref,sourceKinds,documentType,nextHref,previousHref,openRef,openGraph,graphInfo,closeDialog,finishPrompt,logout,setProfile,refresh,find,clearFind,offset,hasNext,loadFullGraph,setPageSize,showCurrentPage,
      namespaceTitle,refKey,refOf,label,termText};
  },
};
