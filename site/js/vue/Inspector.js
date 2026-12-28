import { computed, ref, shallowRef, watch } from 'vue'
import DocumentView from './DocumentView.js'
import VocabularyOverview, { vocabularyGroups } from './Vocabulary.js'
import ResourceValue from './ResourceValue.js'
import { ReadSection, EventRow, RelationRows, SourceURI } from './InspectorSections.js'
import { refOf, refKey, parseKey, label, description, isRef, CORE, CONTEXT } from '../service/resources.js'

const tabs = ['overview', 'relationships', 'activity', 'reconciliation', 'details', 'similar']
const childKinds = [
  { apiVersion: CONTEXT, kind: 'Statement' }, { apiVersion: CORE, kind: 'Document' }, { apiVersion: CORE, kind: 'Event' }
]
const qualifiedKind = kind => kind.apiVersion + ' · ' + kind.kind
const annotation = (item, name) => item?.metadata?.annotations?.[name]
const revisionOf = item => annotation(item, 'iac.chthonios.org/revision') ?? item.metadata?.resourceVersion ?? item.metadata?.revision

export default {
  name: 'ResourceInspector',
  components: { VocabularyOverview, DocumentView, ResourceValue, ReadSection, RelationRows, EventRow, SourceURI },
  props: { reader: { type: Object, required: true }, resource: { type: Object, required: true }, initialTab: String, graphScope: Object },
  emits: ['open', 'graph', 'play', 'tab'],
  setup(props, { emit }) {
    const manifest = shallowRef(null), error = ref(''), missing = ref(false), loading = ref(false)
    const identity = computed(() => refKey(props.resource))
    const tab = computed(() => tabs.includes(props.initialTab) ? props.initialTab : 'overview')
    const current = computed(() => manifest.value ?? props.resource)
    const statement = computed(() => props.resource.kind === 'Statement' && props.resource.apiVersion === CONTEXT)
    const file = computed(() => props.resource.kind === 'Document' && props.resource.apiVersion === CORE)
    const graph = computed(() => props.resource.kind === 'Entity' || props.resource.name.startsWith('g-') ||
      refKey(props.graphScope) === identity.value || ['activity','reconciliation'].includes(tab.value))
    const flow = computed(() => props.resource.kind === 'Flow' && props.resource.apiVersion === 'flow.chthonios.org/v1')
    const available = computed(() => tabs.filter(name => {
      if (name === 'similar') return statement.value
      if (name === 'activity' || name === 'reconciliation') return graph.value
      return true
    }))
    const parent = computed(() => parseKey(annotation(manifest.value,'iac.chthonios.org/parent-resource')))
    const quote = computed(() => annotation(manifest.value,'context.chthonios.org/evidence'))
    const claim = computed(() => annotation(manifest.value,'context.chthonios.org/claim'))
    const discoverKinds = ref(false)
    const kindIndex = shallowRef(childKinds), chosen = ref(qualifiedKind(childKinds[0]))
    const selectedKind = computed(() => kindIndex.value.find(k => qualifiedKind(k) === chosen.value) || childKinds[0])
    const childQuery = opts => props.reader.children(props.resource, { ...opts, ...selectedKind.value })
    const listCatalog = opts => props.reader.catalog(opts)
    const addKinds = items => {
      const all = new Map([...childKinds, ...items].map(kind => [qualifiedKind(kind), {apiVersion: kind.apiVersion, kind: kind.kind}]))
      kindIndex.value = [...all.values()]
    }
    const candidateDetails = item => Object.fromEntries(Object.entries(item)
      .filter(([key]) => !['ref','resource','statement','error'].includes(key)))
    const rel = (side, opts) => props.reader.relations(props.resource, side, opts)
    async function load(_, __, cleanup) {
      const controller = new AbortController()
      cleanup(() => controller.abort())
      loading.value = true; error.value = ''; missing.value = false; manifest.value = null
      discoverKinds.value = false; kindIndex.value = childKinds; chosen.value = qualifiedKind(childKinds[0])
      try {
        const item = await props.reader.detail(props.resource, controller.signal)
        if (!controller.signal.aborted) {
          manifest.value = item
          missing.value = !item
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          if (err.status === 404) missing.value = true
          else error.value = err.message
        }
      } finally { if (!controller.signal.aborted) loading.value = false }
    }
    const retry = ref(0)
    watch(() => [identity.value, props.reader, retry.value], load, { immediate: true })
    const vocabulary = computed(() => manifest.value && vocabularyGroups(manifest.value).length > 0)
    function openRelated(name) { emit('tab', name) }
    return { vocabulary, manifest, error, missing, loading, identity, tab, current, parent, available, graph, flow, file, statement, claim, quote,
      discoverKinds, kindIndex, chosen, childQuery, listCatalog, addKinds, candidateDetails, rel, retry, openRelated, qualifiedKind, revisionOf, refOf, refKey, label, description, isRef }
  },
  template: `
    <article class="resource-inspector" aria-label="Resource inspector">
      <header class="ins-header">
        <small class="ins-kind">{{ resource.kind }} · {{ resource.namespace }}</small>
        <h2>{{ label(current) }}</h2>
        <code class="ins-identity">{{ identity }}</code>
      </header>
      <nav class="ins-tabs" aria-label="Resource views">
        <button v-for="view in available" :key="view" :aria-current="view === tab ? 'page' : undefined" @click="openRelated(view)">{{ view[0].toUpperCase() + view.slice(1) }}</button>
      </nav>
      <div class="ins-body" :key="identity">
        <p v-if="loading" role="status">Reading resource…</p>
        <template v-else-if="error"><p class="ins-error" role="alert">{{ error }}</p><button @click="retry++">Retry resource</button></template>
        <template v-else>
          <p v-if="missing" class="ins-notice">No stored resource was found for this reference. Its relationships may still be available.</p>
          <template v-if="tab === 'overview'">
            <p v-if="description(manifest)" class="ins-description">{{ description(manifest) }}</p>
            <template v-if="statement && manifest">
              <dl class="ins-fields ins-triple">
                <template v-for="field in ['subject','predicate','object','context']" :key="field">
                  <dt>{{ field === 'context' ? 'Graph' : field[0].toUpperCase()+field.slice(1) }}</dt>
                  <dd v-if="field === 'context' && isRef(manifest.spec?.context)">
                    <button class="ins-link" @click="$emit('graph',manifest.spec.context)">{{ manifest.spec.context.namespace }}:{{ manifest.spec.context.name }}</button>
                    <small class="ins-identity">{{ refKey(manifest.spec.context) }}</small>
                  </dd>
                  <dd v-else-if="field === 'context' && !manifest.spec?.context" class="ins-muted">Namespace statement</dd>
                  <dd v-else><ResourceValue :value="manifest.spec?.[field]" full @open="$emit('open',$event)" />
                    <SourceURI v-if="field === 'object' && manifest.spec?.predicate?.namespace === 'bibo' && manifest.spec.predicate.name === 'uri'" :value="manifest.spec.object" :reader="reader" :resource="resource" @open="$emit('open',$event)" />
                  </dd>
                </template>
              </dl>
              <h3>Evidence</h3><p v-if="claim"><strong>Claim identifier</strong> · {{ claim }}</p>
              <blockquote v-if="quote" class="ins-quote">{{ quote }}</blockquote>
              <p v-else class="ins-muted">This Statement has no verbatim evidence annotation.</p>
              <template v-for="side in ['subject','object']" :key="side"><ReadSection
                :title="side === 'subject' ? 'Claim annotations and status' : 'Linked evidence and references'"
                :empty="side === 'subject' ? 'No additional claim annotations or status Statements were found.' : 'No Statements reference this claim as their object.'"
                :identity="identity + side" :load="opts => rel(side,opts)" v-slot="{ items }">
                <RelationRows :reader="reader" :side="side" :items="items" @open="$emit('open',$event)" />
              </ReadSection></template>
            </template>
            <DocumentView v-else-if="file" :resource="resource" :reader="reader" @open="$emit('open',$event)" />
            <template v-else>
              <SourceURI v-if="manifest?.spec?.bibo?.uri" :value="manifest.spec.bibo.uri" :reader="reader" :resource="resource" @open="$emit('open',$event)" />
              <div v-if="flow && manifest" class="ins-actions"><button class="quiet" @click="$emit('play',resource)"><i aria-hidden="true" class="ph ph-play"></i>Play this flow</button></div>
              <div v-if="graph" class="ins-actions"><button @click="$emit('graph',resource)">Explore graph Statements</button></div>
              <VocabularyOverview v-if="vocabulary" :reader="reader" :resource="manifest" @open="$emit('open',$event)" @graph="$emit('graph',$event)" />
              <details v-if="vocabulary"><summary>All resource fields</summary><ResourceValue :value="manifest.spec" @open="$emit('open',$event)" /></details>
              <section v-else-if="manifest && Object.keys(manifest.spec || {}).length"><h3>Resource fields</h3>
                <ResourceValue :value="manifest.spec" @open="$emit('open',$event)" /></section>
            </template>
            <p v-if="parent">Parent · <ResourceValue :value="parent" @open="$emit('open',$event)" /></p>
          </template>
          <template v-else-if="tab === 'relationships'">
            <ReadSection v-for="side in ['subject','object']" :key="side" :identity="identity + side" :load="opts => rel(side,opts)"
              :title="side === 'subject' ? 'Outgoing Statements' : 'Incoming Statements'" empty="No Statements were found in this direction." v-slot="{items}">
              <RelationRows :reader="reader" :side="side" :items="items" @open="$emit('open',$event)" />
            </ReadSection>
          </template>
          <ReadSection v-else-if="tab === 'activity'" title="Workflow activity" empty="No workflow Events were found for this graph."
            :identity="identity" :load="opts => reader.activity(resource,opts)" v-slot="{items,meta}">
            <ol v-if="items.length" class="ins-rows"><EventRow v-for="event in items" :key="refKey(event)" :event="event" :reader="reader" :graph="resource" @open="$emit('open',$event)" /></ol>
          </ReadSection>
          <ReadSection v-else-if="tab === 'reconciliation'" title="Baselines and comparisons" empty="No linked baseline or comparison document was found."
            :identity="identity" :load="opts => reader.baselines(resource,opts)" v-slot="{items,meta}">
            <p v-if="meta.competing" class="ins-notice">Competing baseline heads are recorded for this graph.</p>
            <p v-if="meta.next != null" class="ins-muted">Load more to check the remaining baseline records.</p>
            <p v-else-if="meta.complete === false" class="ins-notice">Baseline coverage is partial. Some records may be unavailable.</p>
            <ul class="ins-rows"><li v-for="item in items" :key="refKey(item.ref)">
              <strong>{{ item.accepted ? 'Baseline acceptance link' : item.acceptanceUnknown ? 'Document · acceptance unconfirmed' : 'Comparison or unaccepted artifact' }}</strong>
              <ResourceValue :value="item.ref" @open="$emit('open',$event)" />
              <p v-if="item.head">Recorded baseline head</p>
              <p v-if="item.link">Membership Statement · <ResourceValue :value="refOf(item.link)" @open="$emit('open',$event)" /></p>
              <p v-if="item.error" role="status">{{ item.error }}</p>
              <p v-if="item.fullSourceCoverage === false" class="ins-notice">Partial source coverage</p>
            </li></ul>
          </ReadSection>
          <ReadSection v-else-if="tab === 'similar'" title="Similar Statements" empty="The service returned no similar Statements."
            :identity="identity" :load="opts => reader.similar(resource,opts.signal,opts)" v-slot="{items}">
            <ul class="ins-rows"><li v-for="(item,i) in items" :key="i">
              <ResourceValue :value="item.ref || item" @open="$emit('open',$event)" />
              <ResourceValue :value="candidateDetails(item)" @open="$emit('open',$event)" /><p v-if="item.error">{{ item.error }}</p>
              <p v-if="item.resource?.spec">{{ label(item.resource) }}</p>
            </li></ul>
          </ReadSection>
          <template v-else-if="tab === 'details'">
            <details open><summary>Resource manifest</summary><pre v-if="manifest">{{ JSON.stringify(manifest,null,2) }}</pre>
              <p v-else>No manifest available.</p></details>
            <ReadSection title="Retained revisions" empty="No retained revisions were found." :identity="identity" :load="opts => reader.revisions(resource,opts)" v-slot="{items}">
              <details v-for="(item,i) in items" :key="i"><summary>Revision {{ revisionOf(item) ?? (i+1) }}</summary><pre>{{ JSON.stringify(item,null,2) }}</pre></details>
            </ReadSection>
            <label class="ins-choice">Child kind<select v-model="chosen"><option v-for="kind in kindIndex" :key="qualifiedKind(kind)">{{ qualifiedKind(kind) }}</option></select></label>
            <details @toggle="e => discoverKinds = e.currentTarget.open"><summary>Discover more child kinds</summary>
              <ReadSection v-if="discoverKinds" title="Available kinds" empty="No registered kinds were found." :identity="identity" :load="listCatalog" @loaded="addKinds">
                <p>Discovered kinds appear in the child kind selector.</p>
              </ReadSection></details>
            <ReadSection title="Child resources" empty="No children of this kind were found." :identity="identity + chosen" :load="childQuery" v-slot="{items}">
              <ul class="ins-rows"><li v-for="item in items" :key="refKey(item)"><ResourceValue :value="refOf(item)" @open="$emit('open',$event)" /></li></ul>
            </ReadSection>
            <button v-if="!graph" @click="$emit('graph',resource)">Explore Statements in this context</button>
          </template>
        </template>
      </div>
    </article>`
}
