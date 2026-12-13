import { ref, shallowRef, computed, watch, onMounted } from 'vue'
import { marked } from 'marked'
import DOMPurify from 'dompurify'
import * as yaml from '../../vendor/js-yaml.mjs'
import Graph from './Graph.js'
import ResourceValue from './ResourceValue.js'
import { documentLink, documentFormat, publishedGraph, recordType, readableField, splitFrontMatter } from '../service/documents.js'

const allowedTags = ['p', 'br', 'hr', 'strong', 'em', 'b', 'i', 'u', 'del', 's', 'mark', 'small',
  'sup', 'sub', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'blockquote',
  'pre', 'code', 'kbd', 'samp', 'table', 'caption', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td',
  'a', 'section', 'article', 'main', 'aside', 'div', 'span', 'figure', 'figcaption', 'details', 'summary']

function inertTemplate(source) {
  // Template contents belong to an inert document. No source nodes enter the live page.
  const template = document.createElement('template')
  template.innerHTML = source
  return template
}

function formatXml(source) {
  const document = new DOMParser().parseFromString(source, 'application/xml')
  if (document.querySelector('parsererror')) return source
  const escape = value => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;')
  const render = (node, depth = 0) => {
    const indent = '  '.repeat(depth)
    if (node.nodeType === Node.TEXT_NODE) return node.nodeValue.trim()
    if (node.nodeType === Node.COMMENT_NODE) return `${indent}<!--${node.nodeValue}-->`
    if (node.nodeType !== Node.ELEMENT_NODE) return ''
    const attrs = [...node.attributes].map(attr => ` ${attr.name}="${escape(attr.value)}"`).join('')
    const children = [...node.childNodes].filter(child => child.nodeType !== Node.TEXT_NODE || child.nodeValue.trim())
    if (!children.length) return `${indent}<${node.tagName}${attrs}/>`
    if (children.every(child => child.nodeType === Node.TEXT_NODE)) {
      return `${indent}<${node.tagName}${attrs}>${children.map(child => child.nodeValue).join('')}</${node.tagName}>`
    }
    if (children.some(child => child.nodeType === Node.TEXT_NODE)) return `${indent}${new XMLSerializer().serializeToString(node)}`
    return `${indent}<${node.tagName}${attrs}>\n${children.map(child => render(child, depth + 1)).join('\n')}\n${indent}</${node.tagName}>`
  }
  return render(document.documentElement)
}

export const Preview = {
  props: ['html', 'sourceURL', 'endpoint', 'embedded'],
  emits: ['open'],
  setup(props, { emit }) {
    const host = ref(null)
    onMounted(() => {
      const shadow = host.value.attachShadow({ mode: 'open' })
      watch(() => [props.html, props.sourceURL, props.endpoint], () => {
        const source = inertTemplate(props.html)
        const body = DOMPurify.sanitize(source.content, {
          ALLOWED_TAGS: allowedTags, ALLOWED_ATTR: ['href'], ALLOW_DATA_ATTR: false, ALLOW_ARIA_ATTR: false,
          FORBID_CONTENTS: ['script','style','template','iframe','object','embed','form','svg','math','noscript'],
          RETURN_DOM_FRAGMENT: true
        })
        for (const anchor of body.querySelectorAll('a')) {
          const target = documentLink(anchor.getAttribute('href'), props.sourceURL, props.endpoint)
          if (!target) { anchor.replaceWith(...anchor.childNodes); continue }
          const link = document.createElement('button')
          link.type = 'button'
          link.append(...anchor.childNodes)
          link.title = target.namespace + '/' + target.name
          link.addEventListener('click', () => emit('open', target))
          anchor.replaceWith(link)
        }
        const style = document.createElement('style')
        style.textContent = ':host{display:block;overflow:auto;overflow-wrap:anywhere;line-height:1.65;color:inherit} :first-child{margin-top:0} h1,h2,h3{line-height:1.2;color:inherit} pre{white-space:pre-wrap} table{border-collapse:collapse} th,td{border:1px solid var(--border,#999);padding:.4em .6em;text-align:start} blockquote{margin:1em 0;padding-inline-start:1em;border-inline-start:3px solid var(--accent,#947743)} button{appearance:none;background:transparent;color:var(--accent,#566648);border:0;padding:0;text-align:start;font:inherit;text-decoration:underline;cursor:pointer} button:focus-visible{outline:2px solid currentColor}'
        if (props.embedded) {
          style.textContent += 'h1,h2{font:400 1.6rem/1.25 var(--display);letter-spacing:-.03em;margin:1em 0 .4em} p{margin:.5em 0;text-wrap:pretty} style + *{margin-top:0} :last-child{margin-bottom:0} button{text-underline-offset:.16em}'
        }
        shadow.replaceChildren(style, body)
      }, { immediate: true })
    })
    return { host }
  },
  template: '<div ref="host"></div>'
}

export default {
  name: 'DocumentView', components: { Preview, Graph, ResourceValue },
  props: { resource: { type: Object, required: true }, reader: { type: Object, required: true } },
  emits: ['open'],
  setup(props) {
    const text = ref(''), mime = ref(''), download = ref(''), error = ref(''), busy = ref(false)
    const graph = shallowRef(null), parsed = shallowRef(null), limit = ref(80)
    const format = computed(() => documentFormat(mime.value, props.resource.name))
    const formattedText = computed(() => {
      try {
        if (format.value === 'json') return JSON.stringify(JSON.parse(text.value), null, 2)
        if (format.value === 'yaml') return yaml.dump(yaml.load(text.value))
        if (format.value === 'xml') return formatXml(text.value)
      } catch { /* Show malformed source verbatim. */ }
      return text.value
    })
    const sourceURL = computed(() => props.reader.documentURL(props.resource))
    const markdown = computed(() => splitFrontMatter(text.value))
    const html = computed(() => format.value === 'markdown' ? marked.parse(markdown.value.body) : text.value)
    const type = computed(() => recordType(parsed.value, props.resource.name))
    const prior = computed(() => {
      const previous = parsed.value?.previous
      if (type.value === 'Baseline manifest' && typeof previous === 'string' && /^[a-f\d]{64}$/i.test(previous)) {
        return { ...props.resource, name: 'baseline-' + previous + '.json' }
      }
      return null
    })

    watch(() => [props.resource, props.reader], async (_, __, cleanup) => {
      const controller = new AbortController()
      let objectURL
      cleanup(() => { controller.abort(); if (objectURL) URL.revokeObjectURL(objectURL) })
      busy.value = true
      mime.value = download.value = error.value = text.value = ''
      graph.value = parsed.value = null
      limit.value = 80
      try {
        const response = await props.reader.document(props.resource, controller.signal)
        const blob = await response.blob()
        if (controller.signal.aborted) return
        mime.value = blob.type || response.headers.get('Content-Type') || ''
        // The original bytes remain available as a download regardless of preview format.
        objectURL = URL.createObjectURL(blob.slice(0, blob.size, 'application/octet-stream'))
        download.value = objectURL
        if (format.value !== 'binary') {
          const original = await blob.text()
          if (controller.signal.aborted) return
          text.value = original
          if (format.value === 'html') {
            const payload = inertTemplate(original).content.querySelector('script#data[type="application/json"]')
            if (payload) graph.value = publishedGraph(payload.textContent)
          }
          if (format.value === 'json') {
            try { parsed.value = JSON.parse(original) } catch { /* Preserve malformed documents verbatim. */ }
          }
        }
      } catch (err) {
        if (!controller.signal.aborted) error.value = err.message
      } finally { if (!controller.signal.aborted) busy.value = false }
    }, { immediate: true })
    return { text, download, error, busy, format, formattedText, sourceURL, html, markdown, graph, parsed, limit, type, prior, readableField }
  },
  template: `
    <section class="ins-document">
      <p v-if="busy" role="status">Reading document…</p>
      <p v-else-if="error" role="alert" class="ins-error">Could not read this document. {{ error }}</p>
      <template v-else>
        <div class="ins-section-heading"><h3>{{ graph ? graph.title : type || 'Document' }}</h3>
          <a v-if="download" class="ins-link" :href="download" :download="resource.name">Download original</a></div>
        <template v-if="graph"><p>{{ Math.min(limit, graph.statements.length) }} of {{ graph.statements.length }} published Statements</p>
          <Graph :statements="graph.statements.slice(0,limit)" @open="$emit('open',$event)" />
          <button v-if="limit < graph.statements.length" @click="limit += 80">Show more Statements</button></template>
        <template v-else-if="format === 'html' || format === 'markdown'">
          <details v-if="format === 'markdown' && markdown.metadata"><summary>Document metadata</summary><pre>{{ markdown.metadata }}</pre></details>
          <Preview class="ins-preview" role="region" aria-label="Document preview" :html="html" :sourceURL="sourceURL" :endpoint="reader.base" @open="$emit('open',$event)" />
        </template>
        <template v-else-if="type"><div v-for="(value,key) in parsed" :key="key" class="ins-record-field">
          <h4>{{ readableField(key) }}</h4><ResourceValue :value="key === 'previous' && prior ? prior : value" @open="$emit('open',$event)" />
        </div><details><summary>Original document</summary><pre><code :class="'language-' + format">{{ formattedText }}</code></pre></details></template>
        <pre v-else-if="format !== 'binary'" class="ins-original"><code :class="'language-' + format">{{ formattedText }}</code></pre>
        <p v-else>Download this file to open it in a compatible application.</p>
      </template>
    </section>`
}
