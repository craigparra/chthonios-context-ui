import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'

const endpoint = 'https://iac.example.test/services/context/iac'
const harness = `<!doctype html><meta charset="utf-8"><script type="importmap">
{"imports":{"vue":"/vendor/vue.js","marked":"/vendor/marked.js","dompurify":"/vendor/purify.js","cytoscape":"/vendor/cytoscape.js"}}
</script><div id="root"></div>`

async function mount(page, name, type, original) {
  await page.route('**/document-component.html', route => route.fulfill({contentType:'text/html',body:harness}))
  await page.goto('/document-component.html')
  await page.evaluate(async ({name,type,original,endpoint}) => {
    const { createApp, h } = await import('vue')
    const { default: DocumentView } = await import('/js/vue/DocumentView.js')
    const resource = {name,namespace:'source',kind:'Document',apiVersion:'iac.chthonios.org/v1'}
    const reader = {
      base:endpoint, documentURL: () => endpoint + '/documents/source/' + name,
      document: () => Promise.resolve(new Response(original, {headers:{'Content-Type':type}}))
    }
    window.componentApp = createApp({render: () => h(DocumentView,{reader,resource,onOpen:ref => { window.openedRef = ref }})})
    window.componentApp.mount('#root')
  },{name,type,original,endpoint})
}

test('sanitized HTML isolates formatting, strips active content and keeps original bytes', async ({page}) => {
  const unexpected = []
  await page.route('https://preview-asset.example/**', route => { unexpected.push(route.request().url()); return route.abort() })
  const html = '<h1>Source report</h1><p><em>Evidence</em></p><img src="https://preview-asset.example/pic.png"><style>body{display:none}</style><script>window.sourceRan=true</script><form><input></form><iframe src="https://preview-asset.example/frame"></iframe><a href="../history/record.md">Source history</a>'
  await mount(page,'report.html','text/html',html)
  await expect(page.getByRole('heading',{name:'Source report'})).toBeVisible()
  await expect(page.locator('.ins-preview em')).toHaveText('Evidence')
  expect(await page.locator('.ins-preview').evaluate(host =>
    host.shadowRoot.querySelectorAll('script,img,iframe,form,input,a,link,object,embed').length)).toBe(0)
  expect(await page.evaluate(() => window.sourceRan)).toBeUndefined()
  await page.getByRole('button',{name:'Source history'}).click()
  expect(await page.evaluate(() => window.openedRef)).toEqual({kind:'Document',name:'record.md',namespace:'history',apiVersion:'iac.chthonios.org/v1'})
  expect(unexpected).toEqual([])
  const started = page.waitForEvent('download')
  await page.getByRole('link',{name:'Download original'}).click()
  const download = await started
  expect(download.suggestedFilename()).toBe('report.html')
  expect(await readFile(await download.path(),'utf8')).toBe(html)
})

test('formatted Markdown opens a source-relative document and retains language markup', async ({page}) => {
  await mount(page,'reference.md','text/markdown','# Terminology\n\n**Concepts** and [transcript](./run.txt).')
  await expect(page.getByRole('heading',{name:'Terminology'})).toBeVisible()
  await expect(page.locator('strong')).toHaveText('Concepts')
  await page.getByRole('button',{name:'transcript'}).click()
  expect((await page.evaluate(() => window.openedRef)).name).toBe('run.txt')
})

test('plain text, JSON, YAML and XML render as code with pretty formatting where supported', async ({page}) => {
  const json = '{"name":"Example","enabled":true,"items":[1,2]}'
  await mount(page,'payload.json','text/plain',json)
  await expect(page.locator('pre code.language-json')).toHaveText(JSON.stringify(JSON.parse(json),null,2))

  await mount(page,'settings.yml','text/plain','user:\n  name: Ada\n  active: true\nitems:\n- one\n- two\n')
  await expect(page.locator('pre code.language-yaml')).toContainText('  - one')

  await mount(page,'feed.xml','application/octet-stream','<root><item id="1">one</item><item id="2">two</item></root>')
  await expect(page.locator('pre code.language-xml')).toContainText('<root>\n  <item id="1">one</item>')

  await mount(page,'notes.txt','text/plain','Line one\nLine two')
  await expect(page.locator('pre code.language-text')).toHaveText('Line one\nLine two')
})

test('published graph JSON drives the trusted renderer', async ({page}) => {
  const ref = {kind:'Concept',namespace:'terms',apiVersion:'skos.chthonios.org/v1',name:'entry'}
  const payload = { view: { ref, title:'Vocabulary view' }, statements:[{s:ref,p:'notes',o:'An example',ns:'acme',n:'entry-note'}] }
  await mount(page,'graph.html','text/html','<script id="data" type="application/json">'+JSON.stringify(payload)+'</script><script>window.sourceRan=true</script>')
  await expect(page.getByRole('heading',{name:'Vocabulary view'})).toBeVisible()
  await expect(page.getByText('1 of 1 published Statements')).toBeVisible()
  await expect(page.locator('canvas').first()).toBeVisible()
  expect(await page.evaluate(() => window.sourceRan)).toBeUndefined()
})

test('comparison records retain old and new evidence, review state and original JSON', async ({page}) => {
  const json = '{"reviewState":"pending","changes":[{"oldEvidence":"Prior wording","newEvidence":"Amended wording"}],"outstandingIssues":["Confirm source scope"]}'
  await mount(page,'comparison-one.json','application/json',json)
  await expect(page.getByRole('heading',{name:'Comparison record'})).toBeVisible()
  for (const value of ['pending','Prior wording','Amended wording','Confirm source scope']) await expect(page.getByText(value,{exact:true})).toBeVisible()
  await page.getByText('Original document',{exact:true}).click()
  await expect(page.locator('pre code.language-json')).toHaveText(JSON.stringify(JSON.parse(json),null,2))
})

test('inspector follows relationship pages, retained revisions, and graph history', async ({page}) => {
  await page.route('**/document-component.html', route => route.fulfill({contentType:'text/html',body:harness}))
  await page.goto('/document-component.html')
  await page.evaluate(async () => {
    const {createApp,h,ref} = await import('vue')
    const {default: Inspector} = await import('/js/vue/Inspector.js')
    const core = 'iac.chthonios.org/v1', ctx = 'context.chthonios.org/v1'
    const end = (name,kind='Entity',apiVersion='prov.chthonios.org/v1') => ({namespace:'acme',name,kind,apiVersion})
    const envelope = ({name,namespace,kind,apiVersion},spec,annotations={}) => ({apiVersion,kind,metadata:{name,namespace,annotations},spec})
    const graph = end('project'), claim = end('claim','Statement',ctx)
    const document = end('session.txt','Document',core)
    const evidence = end('quotation','Evidence','eval.chthonios.org/v1')
    const spec = {subject:graph,predicate:'asserts',object:{value:'Recorded value',language:'en'},context:graph}
    const recorded = envelope(claim,spec,{'context.chthonios.org/claim':'C-1','context.chthonios.org/evidence':'Exact source passage.'})
    const endPage = items => ({items,next:null,count:items.length})
    const reader = {
      detail:async (ref, signal) => {
        if (ref.name === 'claim') return recorded
        if (ref.name === 'quotation') return envelope(evidence, {eval:{quote:'Additional passage',locator:'Clause 9'}})
        if (ref.name === 'slow') return new Promise(resolve => {
          window.slowRead = signal
          window.finishSlowRead = () => resolve(envelope(ref,{rdfs:{label:'Previous profile data'}}))
        })
        return envelope(ref,{})
      },
      relations:async (ref,side,opts) => side === 'object' ?
        endPage([envelope(end('support','Statement',ctx),{subject:evidence,predicate:'supports',object:ref})]) : opts.offset ?
        endPage([envelope(end('more','Statement',ctx),{subject:ref,predicate:'reviewedBy',object:'Ontologist'})]) :
        {items:[envelope(end('status','Statement',ctx),{subject:ref,predicate:'status',object:'accepted'})],next:1,count:2},
      revisions:async () => endPage([envelope(claim,{marker:'Historical assertion'},{'iac.chthonios.org/revision':'old-8'})]),
      children:async () => endPage([envelope(document,{})]),
      catalog:async () => { window.catalogReads++; return endPage([]) },
      kind:async () => endPage([envelope(end('g-subtopic'),{dcterms:{title:'Topic one',isPartOf:graph}})]),
      activity:async () => endPage([envelope(end('evt','Event',core),{
        reason:'ReviewCompleted',time:100000,note:'Two claims reviewed.',context:{session:'s3',execution:{model:'Local fixture'}}})]),
      transcript:async () => document,
      similar:async () => endPage([]), baselines:async () => endPage([])
    }
    const resource = ref(claim), selected = ref('overview')
    window.catalogReads = 0
    window.openResource = (r,t) => { resource.value = r; selected.value = t }
    window.fixtureGraph = graph
    createApp({render: () => h(Inspector,{resource:resource.value,reader,graphScope:graph,initialTab:selected.value,
      onTab:t=>{selected.value=t},onOpen:r=>{window.selectedRef=r},onGraph:r=>{window.selectedGraph=r}})}).mount('#root')
  })
  await expect(page.getByText('Exact source passage.')).toBeVisible()
  await expect(page.getByText('Recorded value')).toBeVisible()
  await expect(page.getByText('accepted',{exact:true})).toBeVisible()
  await page.getByRole('button',{name:'Load more Claim annotations and status'}).click()
  await expect(page.getByText('Ontologist',{exact:true})).toBeVisible()
  await page.getByText('Read evidence passage').click()
  await expect(page.getByText('Additional passage')).toBeVisible()
  await expect(page.getByText('Clause 9')).toBeVisible()
  await page.getByRole('button',{name:'Details',exact:true}).click()
  await page.getByText('Revision old-8',{exact:true}).click()
  await expect(page.getByText(/"marker": "Historical assertion"/)).toBeVisible()
  expect(await page.evaluate(() => window.catalogReads)).toBe(0)
  await page.getByText('Discover more child kinds').click()
  await expect.poll(() => page.evaluate(() => window.catalogReads)).toBe(1)
  await page.evaluate(() => window.openResource(window.fixtureGraph,'activity'))
  await expect(page.getByText('Two claims reviewed.')).toBeVisible()
  await expect(page.getByText('Local fixture')).toBeVisible()
  await page.getByRole('button',{name:'Open session transcript'}).click()
  expect(await page.evaluate(() => window.selectedRef.name)).toBe('session.txt')
  await page.evaluate(() => window.openResource({...window.fixtureGraph,name:'slow'},'overview'))
  await expect.poll(() => page.evaluate(() => !!window.slowRead)).toBe(true)
  await page.evaluate(() => window.openResource(window.fixtureGraph,'overview'))
  await expect.poll(() => page.evaluate(() => window.slowRead.aborted)).toBe(true)
  await page.evaluate(() => window.finishSlowRead())
  await expect(page.getByRole('heading',{name:'project'})).toBeVisible()
  await expect(page.getByText('Previous profile data')).toHaveCount(0)
  await page.getByRole('button',{name:'Topic one'}).click()
  expect(await page.evaluate(() => window.selectedGraph.name)).toBe('g-subtopic')
})

test('scheme overview combines declared top concepts and reverse membership across namespaces', async ({page}) => {
  await page.route('**/document-component.html', route => route.fulfill({contentType:'text/html',body:harness}))
  await page.goto('/document-component.html')
  await page.evaluate(async () => {
    const {createApp,h} = await import('vue')
    const {default: Inspector} = await import('/js/vue/Inspector.js')
    const scheme = {namespace:'books',kind:'ConceptScheme',name:'subjects',apiVersion:'skos.chthonios.org/v1'}
    const concept = (name) => ({namespace:'terms',kind:'Concept',name,apiVersion:'skos.chthonios.org/v1'})
    const reader = {
      detail:async () => ({apiVersion:scheme.apiVersion,kind:scheme.kind,metadata:{name:scheme.name,namespace:scheme.namespace},
        spec:{skos:{hasTopConcept:concept('Root')},dcterms:{title:'Subject index'}}}),
      kind:async (namespace,version,kind,{offset}) => {
        if (version !== 'skos.chthonios.org/v1' || kind !== 'Concept') throw Error('Unexpected kind scan')
        if (namespace) return {items:[],next:null}
        if (!offset) return {items:[],next:25}
        return {items:[{apiVersion:version,kind,metadata:{name:'Climate',namespace:'terms'},spec:{skos:{prefLabel:'Climate',inScheme:scheme}}}],next:null}
      },
      relations:async (_,side,{predicate}) => {
        if (predicate.apiVersion !== 'owl.chthonios.org/v1' || predicate.kind !== 'ObjectProperty') throw Error('Unexpected SKOS predicate')
        if (predicate.name === 'inScheme' && side === 'object') return {items:[{spec:{subject:concept('Ecology')}}],next:null}
        return {items:[],next:null}
      }
    }
    createApp({render:()=>h(Inspector,{reader,resource:scheme,onOpen:ref=>{window.selectedRef=ref}})}).mount('#root')
  })
  await expect(page.getByRole('heading',{name:'Subject index'})).toBeVisible()
  await expect(page.getByRole('heading',{name:'Top concepts'})).toBeVisible()
  await expect(page.getByRole('button',{name:'terms:Root'})).toBeVisible()
  await expect(page.getByRole('heading',{name:'Concepts in this scheme'})).toBeVisible()
  await page.getByRole('button',{name:'terms:Ecology'}).click()
  expect(await page.evaluate(()=>window.selectedRef.namespace)).toBe('terms')
  await page.getByRole('button',{name:'Load more Concepts in this scheme'}).click()
  await page.getByRole('button',{name:'terms:Climate'}).click()
  expect(await page.evaluate(()=>window.selectedRef.name)).toBe('Climate')
})
