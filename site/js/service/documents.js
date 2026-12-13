// These documents use the compact rows emitted by chthonios-context's graph_view renderer.
const contextAPI = 'context.chthonios.org/v1'
const coreAPI = 'iac.chthonios.org/v1'
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
export const segment = value => typeof value === 'string' && value.length > 0 &&
  !/[\/\\\u0000-\u001f\u007f]/.test(value) && value !== '.' && value !== '..'

function validRef(value) {
  return record(value) && segment(value.kind) && segment(value.name) && segment(value.namespace) &&
    typeof value.apiVersion === 'string' && value.apiVersion.split('/').length === 2 &&
    value.apiVersion.split('/').every(segment)
}

function validTerm(value) {
  if (value == null) return false
  if (record(value) && ('kind' in value || 'apiVersion' in value || 'namespace' in value)) return validRef(value)
  return true
}

function copyRef({ apiVersion, namespace, kind, name }) {
  return { apiVersion, namespace, kind, name }
}

export function publishedGraph(json) {
  let data
  try { data = JSON.parse(json) } catch { return null }
  if (!validRef(data?.view?.ref) || typeof data.view.title !== 'string' ||
      !Array.isArray(data.statements) || !data.statements.length) return null
  const statements = []
  for (const row of data.statements) {
    if (!record(row) || !segment(row.n) || !segment(row.ns) || !validTerm(row.s) ||
        !(validRef(row.p) || typeof row.p === 'string') || !validTerm(row.o) || (row.c != null && !validTerm(row.c)) ||
        (row.a != null && !record(row.a))) return null
    const annotations = Object.fromEntries(Object.entries(row.a || {}).filter(([key, value]) =>
      (key.startsWith('context.chthonios.org/') || key.startsWith('rdf.chthonios.org/')) && typeof value === 'string'))
    const spec = { subject: validRef(row.s) ? copyRef(row.s) : row.s, predicate: validRef(row.p) ? copyRef(row.p) : row.p, object: validRef(row.o) ? copyRef(row.o) : row.o }
    if (row.c != null) spec.context = validRef(row.c) ? copyRef(row.c) : row.c
    statements.push({ apiVersion: contextAPI, kind: 'Statement',
      metadata: { name: row.n, namespace: row.ns, annotations }, spec })
  }
  return { title: data.view.title, statements }
}

export function documentLink(href, sourceURL, endpoint) {
  if (typeof href !== 'string' || !href.trim() || href.startsWith('#')) return null
  try {
    const url = new URL(href, sourceURL)
    const base = new URL(endpoint)
    const prefix = base.pathname.replace(/\/$/, '') + '/documents/'
    if (!/^https?:$/.test(url.protocol) || url.origin !== base.origin || url.username || url.password ||
        !url.pathname.startsWith(prefix)) return null
    const parts = url.pathname.slice(prefix.length).split('/').map(decodeURIComponent)
    if (parts.length !== 2 || !parts.every(segment)) return null
    return { apiVersion: coreAPI, namespace: parts[0], kind: 'Document', name: parts[1] }
  } catch { return null }
}

export function documentFormat(contentType, name) {
  const mime = (contentType || '').split(';')[0].trim().toLowerCase()
  if (/^(text\/markdown|text\/x-markdown)$/.test(mime)) return 'markdown'
  if (mime === 'text/html') return 'html'
  if (mime === 'application/json' || mime.endsWith('+json')) return 'json'
  if (/^(application|text)\/(x-)?yaml$/.test(mime)) return 'yaml'
  if (mime === 'application/xml' || mime === 'text/xml' || mime.endsWith('+xml')) return 'xml'
  if (!mime || ['text/plain', 'application/octet-stream'].includes(mime)) {
    if (/\.(md|mdown|markdown)$/i.test(name)) return 'markdown'
    if (/\.html?$/i.test(name)) return 'html'
    if (/\.json$/i.test(name)) return 'json'
    if (/\.(ya?ml)$/i.test(name)) return 'yaml'
    if (/\.xml$/i.test(name)) return 'xml'
    if (/\.(txt|log|csv|ttl)$/i.test(name)) return 'text'
  }
  return mime.startsWith('text/') ? 'text' : 'binary'
}

export function recordType(value, name) {
  if (!record(value)) return ''
  if (value.format === 'corpus-baseline-v1') return 'Baseline manifest'
  if (/comparison/i.test(name) || /compar/i.test(value.format || '') ||
      ['changes', 'findings', 'oldEvidence', 'newEvidence', 'comparisonId', 'reviewState'].some(key => key in value)) return 'Comparison record'
  return ''
}

export function readableField(name) {
  return name.replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' ').replace(/^./, char => char.toUpperCase())
}

// OKF indexes carry YAML for other readers. Keep it available separately from the rendered prose.
export function splitFrontMatter(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)
  if (!match || !/^\w[\w-]*:/m.test(match[1])) return { metadata: '', body: text }
  return { metadata: match[1], body: text.slice(match[0].length) }
}
