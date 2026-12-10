import { computed } from 'vue'
import { isRef, refKey } from '../service/resources.js'
import { ReadSection } from './InspectorSections.js'
import ResourceValue from './ResourceValue.js'

const skos = name => ({ namespace:'skos', apiVersion:'owl.chthonios.org/v1', kind:'ObjectProperty', name })
const rdfs = name => ({ namespace:'rdfs', apiVersion:'rdf.chthonios.org/v1', kind:'Property', name })

// Each section includes resource fields and assertions in either direction.
const section = (title, field, predicate, reverse) => ({title, field, predicate, reverse})
const hierarchy = [
  section('Broader concepts','broader', skos('broader'), skos('narrower')),
  section('Narrower concepts','narrower', skos('narrower'), skos('broader')),
  section('Member of schemes','inScheme', skos('inScheme')),
  section('Top concept of schemes','topConceptOf', skos('topConceptOf'), skos('hasTopConcept'))
]
const scheme = [
  section('Top concepts','hasTopConcept',skos('hasTopConcept'),skos('topConceptOf')),
  section('Concepts in this scheme',null,null,skos('inScheme'))
]
const classes = [section('Superclasses','subClassOf',rdfs('subClassOf'))]
const properties = [
  section('Domain · subject classes','domain',rdfs('domain')),
  section('Range · object classes or datatypes','range',rdfs('range'))
]

export function vocabularyGroups(resource) {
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
  props:['resource','reader'], emits:['open'],
  setup(props) {
    const groups = computed(() => vocabularyGroups(props.resource))
    async function read(group, opts) {
      const old = opts.previous
      const terms = new Map()
      function add(value) {
        if (value != null) terms.set(isRef(value) ? refKey(value) : JSON.stringify(value), value)
      }
      for (const term of old?.items ?? []) add(term)
      const fields = props.resource.spec?.[group.predicate?.namespace] ?? {}
      if (group.field) [fields[group.field]].flat().forEach(add)
      const queries = [
        ['subject', group.predicate, 'object'], ['object', group.reverse, 'subject']
      ].filter(([,predicate]) => predicate)
      const offsets = {}, warnings = []
      await Promise.all(queries.map(async ([side,predicate,target]) => {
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
      }))
      return {items:[...terms.values()], offsets, replace:true, warnings,
        next:Object.values(offsets).some(offset => offset != null) ? opts.offset+1 : null}
    }
    return {groups, read, refKey}
  },
  template:`<div v-if="groups.length" class="ins-vocabulary">
    <ReadSection v-for="group in groups" :key="group.title" :title="group.title" empty="None recorded."
      :identity="refKey(resource) + group.title" :load="opts => read(group,opts)" v-slot="{items}">
      <ul v-if="items.length" class="ins-values"><li v-for="(term,i) in items" :key="i"><ResourceValue :value="term" @open="$emit('open',$event)" /></li></ul>
    </ReadSection>
  </div>`
}
