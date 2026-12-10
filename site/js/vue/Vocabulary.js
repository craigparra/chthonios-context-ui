import { computed, watch } from 'vue'
import { isRef, refKey, refOf, label } from '../service/resources.js'
import { ReadSection } from './InspectorSections.js'
import ResourceValue from './ResourceValue.js'

const skos = name => ({ namespace:'skos', apiVersion:'owl.chthonios.org/v1', kind:'ObjectProperty', name })
const dcterms = name => ({ namespace:'dcterms', apiVersion:'rdf.chthonios.org/v1', kind:'Property', name })
const rdfs = name => ({ namespace:'rdfs', apiVersion:'rdf.chthonios.org/v1', kind:'Property', name })

// Each section includes resource fields and assertions in either direction.
const section = (title, field, predicate, reverse, scanKind) => ({title, field, predicate, reverse, scanKind})
const concept = {apiVersion:'skos.chthonios.org/v1',kind:'Concept'}
const conceptScheme = {apiVersion:'skos.chthonios.org/v1',kind:'ConceptScheme'}
const entity = {apiVersion:'prov.chthonios.org/v1',kind:'Entity'}
const hierarchy = [
  section('Broader concepts','broader', skos('broader'), skos('narrower'), concept),
  section('Narrower concepts','narrower', skos('narrower'), skos('broader'), concept),
  section('Member of schemes','inScheme', skos('inScheme')),
  section('Top concept of schemes','topConceptOf', skos('topConceptOf'), skos('hasTopConcept'), conceptScheme)
]
const scheme = [
  section('Top concepts','hasTopConcept',skos('hasTopConcept'),skos('topConceptOf'), concept),
  section('Concepts in this scheme',null,null,skos('inScheme'), concept)
]
const topics = [
  section('Topic graphs','hasPart',dcterms('hasPart'),dcterms('isPartOf'), entity),
  section('Parent corpus graphs','isPartOf',dcterms('isPartOf'),dcterms('hasPart'), entity)
]
const classes = [section('Superclasses','subClassOf',rdfs('subClassOf'))]
const properties = [
  section('Domain · subject classes','domain',rdfs('domain')),
  section('Range · object classes or datatypes','range',rdfs('range'))
]

export function vocabularyGroups(resource) {
  if (resource.kind === entity.kind && resource.apiVersion === entity.apiVersion) return topics
  if (resource.kind === 'ConceptScheme' && resource.apiVersion === 'skos.chthonios.org/v1') return scheme
  if ((resource.kind === 'Concept' && resource.apiVersion === 'skos.chthonios.org/v1') ||
      hierarchy.some(group => resource.spec?.skos?.[group.field] != null)) return hierarchy
  if (/Property$/.test(resource.kind) || ['domain','range'].some(field => resource.spec?.rdfs?.[field] != null)) return properties
  if (resource.kind === 'Class' || resource.spec?.rdfs?.subClassOf != null) return classes
  return []
}

export default {
  name:'VocabularyOverview',
  components:{ ReadSection, ResourceValue },
  props:['resource','reader'], emits:['open','graph'],
  setup(props) {
    const groups = computed(() => vocabularyGroups(props.resource))
    // Several SKOS predicates share the same kind page. Hold these requests for this
    // inspector's lifetime and discard their data when its resource or reader changes.
    let controller
    const pages = new Map()
    watch(() => [props.reader, refKey(props.resource)], (_, __, cleanup) => {
      controller = new AbortController()
      pages.clear()
      cleanup(() => controller.abort())
    }, {immediate:true})
    function scanPage(kind, namespace, offset, limit) {
      const key = JSON.stringify([kind, namespace, offset, limit])
      if (!pages.has(key)) {
        const request = props.reader.kind(namespace,kind.apiVersion,kind.kind,{limit,offset,signal:controller.signal})
        pages.set(key,request)
        if (pages.size > 16) pages.delete(pages.keys().next().value)
        request.catch(() => { if (pages.get(key) === request) pages.delete(key) })
      }
      return pages.get(key)
    }
    async function read(group, opts) {
      const old = opts.previous
      const terms = new Map()
      const graphGroup = topics.includes(group)
      function add(value, title) {
        if (value == null || (graphGroup && (value.kind !== entity.kind || value.apiVersion !== entity.apiVersion))) return
        const key = isRef(value) ? refKey(value) : JSON.stringify(value)
        terms.set(key, {value, title:title || terms.get(key)?.title})
      }
      for (const term of old?.items ?? []) add(term.value,term.title)
      const fields = props.resource.spec?.[group.predicate?.namespace] ?? {}
      if (group.field) [fields[group.field]].flat().forEach(value => add(value))
      const queries = [
        ['subject', group.predicate, 'object'], ['object', group.reverse, 'subject']
      ].filter(([,predicate]) => predicate)
      const offsets = {}, warnings = []
      const pending = queries.map(async ([side,predicate,target]) => {
        const offset = old ? old.offsets[side] : 0
        if (offset == null) return
        try {
          const result = await props.reader.relations(props.resource, side, {limit:opts.limit,signal:opts.signal,offset,predicate})
          for (const statement of result.items) add(statement.spec?.[target])
          offsets[side] = result.next
        } catch (err) {
          if (opts.signal.aborted) throw err
          offsets[side] = offset
          warnings.push(predicate.name + ' · ' + err.message)
        }
      })
      if (group.scanKind) {
        for (const scope of ['local','global']) {
          const offset = old ? old.offsets[scope] : 0
          if (offset == null) continue
          const namespace = scope === 'local' ? refOf(props.resource).namespace : null
          pending.push((async () => {
            try {
              const page = await scanPage(group.scanKind,namespace,offset,opts.limit)
              for (const item of page.items) {
                if (scope === 'global' && refOf(item)?.namespace === refOf(props.resource).namespace) continue
                const field = item.spec?.[group.reverse.namespace]?.[group.reverse.name]
                if ([field].flat().some(value => isRef(value) && refKey(value) === refKey(props.resource))) {
                  add(refOf(item),label(item))
                }
              }
              offsets[scope] = page.next
            } catch (err) {
              if (opts.signal.aborted) throw err
              offsets[scope] = offset
              warnings.push(group.scanKind.kind + ' · ' + err.message)
            }
          })())
        }
      }
      await Promise.all(pending)
      return {items:[...terms.values()], offsets, replace:true, warnings,
        next:Object.values(offsets).some(offset => offset != null) ? opts.offset+1 : null}
    }
    return {groups, read, refKey, topics}
  },
  template:`<div v-if="groups.length" class="ins-vocabulary">
    <ReadSection v-for="group in groups" :key="group.title" :title="group.title" empty="None recorded."
      :identity="refKey(resource) + group.title" :load="opts => read(group,opts)" v-slot="{items,meta}">
      <ul v-if="items.length" class="ins-values"><li v-for="(term,i) in items" :key="i">
        <button v-if="topics.includes(group)" class="ins-link" @click="$emit('graph',term.value)">{{ term.title || term.value.name }}</button>
        <template v-else><strong v-if="term.title && term.title !== term.value.name">{{ term.title }} · </strong><ResourceValue :value="term.value" @open="$emit('open',$event)" /></template>
      </li></ul>
      <p v-if="meta.next != null && !meta.warnings?.length" class="ins-muted">Additional resource pages remain to be checked.</p>
    </ReadSection>
  </div>`
}
