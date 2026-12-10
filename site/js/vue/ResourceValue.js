import { h } from 'vue'
import { isRef, refKey, parseKey } from '../service/resources.js'
import { readableField } from '../service/documents.js'

export default {
  name: 'ResourceValue',
  props: { value: null, full: Boolean, depth: { type: Number, default: 0 } },
  emits: ['open'],
  setup(props, { emit }) {
    function render(value, depth) {
      const ref = isRef(value) ? value : typeof value === 'string' && /^[a-z\d.-]+\.[a-z\d-]+\/v\d[^/]*\//i.test(value) ? parseKey(value) : null
      if (ref) return h('span', { class: 'ins-reference' }, [
        h('button', { class: 'ins-link', title: refKey(ref), onClick: () => emit('open', ref) }, ref.namespace + ':' + ref.name),
        props.full ? h('small', { class: 'ins-identity' }, refKey(ref)) : null
      ])
      if (value == null) return h('span', { class: 'ins-muted' }, 'None')
      if (typeof value !== 'object') return h('span', { class: 'ins-literal' }, String(value))
      if (depth > 8) return h('pre', JSON.stringify(value, null, 2))
      if (Array.isArray(value)) return value.length ? h('ul', { class: 'ins-values' },
        value.map(item => h('li', [render(item, depth + 1)]))) : h('span', { class: 'ins-muted' }, 'None recorded')
      if (Object.hasOwn(value, 'value') && Object.keys(value).every(k => ['value', 'language', 'datatype'].includes(k))) {
        return h('span', { class: 'ins-value' }, [render(value.value, depth + 1),
          value.language ? h('small', { class: 'ins-tag' }, value.language) : null,
          value.datatype ? h('small', { class: 'ins-tag' }, typeof value.datatype === 'string' ? value.datatype : JSON.stringify(value.datatype)) : null])
      }
      return h('dl', { class: 'ins-fields' }, Object.entries(value).flatMap(([key, val]) => [
        h('dt', readableField(key)), h('dd', [render(val, depth + 1)])]))
    }
    return () => render(props.value, props.depth)
  }
}
