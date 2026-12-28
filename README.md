# Chthonios Context UI

A read-only graph reader for the Chthonios IAC API. Start with **Discover** to find a corpus by topic, or choose **Namespaces** for the full directory. Open a namespace to see its named graphs, concept schemes, source documents and Statements. Select a claim in either the list or graph to inspect its terms, evidence and curation status. Open **Session activity** on a named graph to read workflow outcomes and their saved transcripts.

## Run locally

Use Node.js 22 or newer.

```sh
npm ci
npm start
```

Open [Context reader](http://127.0.0.1:4173/). The local profile connects to `http://localhost:8080/iac`. Use the endpoint selector in the header to switch configured profiles. Set `PORT` to run the development server on another port.

## Deploy

Run `npm ci && npm run build` and serve the contents of `site/` from any static host. The build stages the pinned browser libraries, fonts, icons and license files in `site/vendor/`. No Node service or CDN access is needed by the deployed app.

Edit [the profile configuration](site/js/config/config.js) to set deployment names, IAC mount URLs and the default selection. The primary profile uses same-origin `/iac`. Keep profile IDs stable because shared links refer to them. For cross-origin deployment the endpoint and gateway must allow the SPA origin, permit the Authorization header, and expose WWW-Authenticate to the browser. Use HTTPS when sending remote Basic credentials.

When a read has no answer after 3 seconds, the reader says that the server is waking. On a canary, it also says that everything written there is lost.

The first request is anonymous. A Basic challenge opens a sign-in dialog and resumes the read. Credentials stay in memory until sign-out, profile change or reload. A forbidden resource shows its access error in the current view. Entra sign-in is outside the first release.

## Discovering a corpus

Discover reads the selected server’s `context/DISCOVER.md` on entry and on **Refresh**. People and agents use this map to choose a corpus. The ingest workflow updates it when it indexes a corpus. The context loader maintains the separate vocabulary reference in `context/index.md`.

Filter the map by topic or namespace. **Read index** opens the linked document in the inspector. Select a namespace name to explore its graphs, claims and sources. Other sections of the map appear as rendered Markdown, including links to documents on the same endpoint. If the server has no map yet, **Namespaces** remains available.

## Reading a graph

- Opening a corpus shows every claim in it. When its graph has topic graphs, linked by `dcterms:isPartOf`, choose a topic above the claims to narrow them. Each claim in the list names its topic.
- When a namespace holds one corpus, **Named graphs** opens it directly.
- The namespace overview links to graph, scheme, document and Statement collections. Use the graph/list switch to change how a page of Statements is drawn. Select **Next page** to explore beyond the displayed results.
- Select a scheme to explore its concepts, or follow a typed reference across namespaces. **Relationships** shows incoming and outgoing Statements. **Details** contains the manifest, retained revisions and children.
- In **Documents**, the document type selector includes bibliographic sources such as BIBO Articles, Reports and Specifications. Core Documents open as Markdown, HTML, text or downloadable files. The reader renders published graph data with its own viewer. Source scripts stay inert.
- **Reconciliation** shows the graph’s linked baselines and comparison records. Follow document references to their source revisions and claims. Ingestion, rescoring and review decisions remain in the agent workflow.
- Copy the address bar to share the current profile, scope, page, selection and inspector tab. Press `/` to focus collection search and Escape to dismiss the inspector or dialog.

## Verify

```sh
npm test
npx playwright install chromium
npm run test:browser
```

The tests use local fixtures and mocked IAC responses. They cover authentication, resource identity, graph mapping, documents, history and browser navigation. The browser suite runs against the static development server. The [design](docs/superpowers/specs/2026-12-11-context-ui-design.md) documents how the reader maps those views to Chthonios resources.

## License

[MIT](LICENSE)
