import { documentLink } from '../service/documents.js'
import { ref, shallowRef, watch, computed, onBeforeUnmount } from 'vue'
import ResourceValue from './ResourceValue.js'
import { refOf, refKey, label } from '../service/resources.js'

// Each section owns one paged read, including its cancellation and any partial results.
export const ReadSection = {
  props: { title: String, empty: String, load: { type: Function, required: true }, identity: String },
  emits: ['loaded'],
  setup(props, { emit }) {
    const items = shallowRef([]), meta = shallowRef({}), busy = ref(false), error = ref('')
    const next = ref(null)
    let controller
    async function read(offset, append) {
      controller?.abort()
      const active = controller = new AbortController()
      busy.value = true
      error.value = ''
      try {
        const page = await props.load({ offset: offset ?? 0, limit: 25, signal: active.signal, previous: offset > 0 ? meta.value : undefined })
        if (active.signal.aborted) return
        items.value = append && !page.replace ? [...items.value, ...page.items] : page.items
        emit('loaded', items.value)
        meta.value = page
        next.value = page.next ?? null
      } catch (err) {
        if (!active.signal.aborted) error.value = err.message
      } finally { if (!active.signal.aborted) busy.value = false }
    }
    watch(() => props.identity, () => {
      items.value = []; meta.value = {}; next.value = null
      read(0, false)
    }, { immediate: true })
    onBeforeUnmount(() => controller?.abort())
    return { items, meta, next, busy, error, more: () => read(next.value, items.value.length > 0) }
  },
  template: `<section class="ins-read-section">
    <div class="ins-section-heading"><h3>{{ title }}</h3><small v-if="!busy && !error && items.length">{{ items.length }} shown<span v-if="Number.isFinite(meta.count) && meta.count > items.length"> of {{ meta.count }}</span></small></div>
    <slot :items="items" :meta="meta"></slot>
    <p v-if="busy" role="status">Loading…</p><p v-if="error" role="alert" class="ins-error">{{ error }}</p>
    <p v-if="!busy && !error && !items.length && next == null && !meta.warnings?.length" class="ins-muted">{{ empty }}</p>
    <p class="ins-notice" v-for="warning in meta.warnings" :key="warning" role="status">{{ warning }}</p>
    <p v-if="meta.partial && !next" class="ins-muted">The service returned partial results.</p>
    <button v-if="next != null || error" type="button" :disabled="busy" :aria-label="(error ? 'Retry ' : 'Load more ') + title" @click="more">{{ error ? 'Retry' : 'Load more' }}</button>
  </section>`
}

const EvidencePassage = {
  components: { ResourceValue },
  props: ['reader','resource'], emits: ['open'],
  setup(props) {
    const entry = shallowRef(null), busy = ref(false), error = ref('')
    let controller
    async function toggle(event) {
      if (!event.currentTarget.open) { controller?.abort(); busy.value = false; return }
      if (entry.value || busy.value) return
      const active = controller = new AbortController()
      busy.value = true; error.value = ''
      try {
        const result = await props.reader.detail(props.resource, active.signal)
        if (!active.signal.aborted) entry.value = result
      } catch (err) {
        if (!active.signal.aborted) error.value = err.message
      } finally { if (!active.signal.aborted) busy.value = false }
    }
    onBeforeUnmount(() => controller?.abort())
    const fields = computed(() => {
      const s = entry.value?.spec ?? {}
      return Object.fromEntries(Object.entries({
        quote: s.eval?.quote ?? s.quote ?? s.bibo?.quote,
        locator: s.eval?.locator ?? s.locator ?? s.bibo?.locator,
        source: s.dcterms?.source ?? s.source,
        sourceKey: s.eval?.sourceKey ?? s.sourceKey
      }).filter(([,value]) => value != null))
    })
    return { entry, fields, busy, error, toggle }
  },
  template: `<details @toggle="toggle"><summary>Read evidence passage</summary>
    <p v-if="busy" role="status">Reading evidence…</p>
    <p v-else-if="error" role="alert">{{ error }}</p>
    <ResourceValue v-else-if="Object.keys(fields).length" :value="fields" @open="$emit('open',$event)" />
    <p v-else-if="entry" class="ins-muted">This evidence has no recorded passage or source locator.</p>
  </details>`
}

export const RelationRows = {
  components: { ResourceValue, EvidencePassage },
  props: ['items', 'side', 'reader'], emits: ['open'],
  setup(props) {
    const relatedEnd = item => item.spec?.[props.side === 'subject' ? 'object' : 'subject']
    return { refOf, refKey, relatedEnd }
  },
  template: `<ul v-if="items.length" class="ins-rows"><li v-for="item in items" :key="refKey(refOf(item))">
    <div class="ins-row-title"><ResourceValue :value="item.spec?.predicate" @open="$emit('open',$event)" />
      <span aria-hidden="true">→</span><ResourceValue :value="relatedEnd(item)" @open="$emit('open',$event)" /></div>
    <button class="ins-subtle-link" @click="$emit('open',refOf(item))">Statement · {{ item.metadata.name }}</button>
    <EvidencePassage v-if="relatedEnd(item)?.kind === 'Evidence'" :key="refKey(relatedEnd(item))" :resource="relatedEnd(item)" :reader="reader" @open="$emit('open',$event)" />
  </li></ul>`
}

export const EventRow = {
  components: { ResourceValue },
  props: ['event', 'reader', 'graph'], emits: ['open'],
  setup(props, { emit }) {
    const busy = ref(false), message = ref('')
    let active
    const date = computed(() => {
      const time = props.event.spec?.time
      if (time == null) return ''
      const date = new Date(time)
      return Number.isNaN(date.valueOf()) ? String(time) : date.toLocaleString()
    })
    async function transcript() {
      active?.abort()
      const controller = active = new AbortController()
      message.value = ''; busy.value = true
      try {
        const doc = await props.reader.transcript(props.graph, props.event.spec.context.session, controller.signal)
        if (controller.signal.aborted) return
        if (doc) emit('open', doc)
        else message.value = 'No graph-owned transcript was found for this session.'
      } catch (err) { if (!controller.signal.aborted) message.value = err.message }
      finally { if (!controller.signal.aborted) busy.value = false }
    }
    onBeforeUnmount(() => active?.abort())
    return { refOf, label, date, busy, message, transcript }
  },
  template: `<li class="ins-event">
    <div class="ins-section-heading"><button class="ins-link" @click="$emit('open',refOf(event))">{{ event.spec?.reason || label(event) }}</button><small>{{ date }}</small></div>
    <p v-if="event.spec?.note" class="ins-literal">{{ event.spec.note }}</p>
    <ResourceValue v-if="event.spec?.context" :value="event.spec.context" @open="$emit('open',$event)" />
    <button v-if="event.spec?.context?.session" type="button" :disabled="busy" @click="transcript">{{ busy ? 'Looking up transcript…' : 'Open session transcript' }}</button>
    <p v-if="message" role="status">{{ message }}</p>
  </li>`
}

export const SourceURI = {
  props: ['value','resource','reader'], emits: ['open'],
  setup(props) {
    const target = computed(() => {
      const uri = props.value?.value ?? props.value
      if (typeof uri !== 'string' || !uri.trim()) return null
      const source = props.reader.documentURL({ ...props.resource, kind:'Document', apiVersion:'iac.chthonios.org/v1' })
      const doc = documentLink(uri, source, props.reader.base)
      if (doc) return { doc }
      try {
        const url = new URL(uri)
        if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) return { external: url.href }
      } catch { /* An unresolved URI remains visible in the recorded fields. */ }
      return null
    })
    return { target }
  },
  template: `<button v-if="target?.doc" class="ins-link" @click="$emit('open',target.doc)">Read source document · {{ target.doc.name }}</button>
    <a v-else-if="target?.external" class="ins-link" :href="target.external" target="_blank" rel="noopener noreferrer">Open source URI ↗</a>`
}

