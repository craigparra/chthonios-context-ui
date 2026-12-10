# Context Reader Implementation Plan

**Goal** — Ship a static read-only workspace for following graph claims, vocabulary, evidence and session history.

**Architecture** — Boot Vue mounts an HTML-first SPA. CDI wires a scoped HTTP client and resource reader. Vue components navigate by full resource identity, backed by bounded IAC requests.

**Tech stack** — Vue 3, alt-javascript Boot Vue/CDI, Cytoscape, Markdown parsing and HTML sanitization.

**Spec** — [Approved design](../specs/2026-12-11-context-ui-design.md)

## Global constraints

Use configured endpoint profiles, anonymous-first reads, in-memory Basic credentials, trusted graph rendering and display-only persistence. Preserve the two Year Planner themes. Keep navigation linkable on static hosts.

## Review focus

Verify late responses after a profile change, concurrent Basic challenges, identically named resources from different API groups, cross-namespace graph membership, and untrusted active document content.

## 1. Endpoint connection

- [x] In site/js/service/Client.js implement the client and challenge broker. Export Client and Auth, with client.configure(base, auth), client.get(path, params, signal), client.bytes(path, signal) and client.similar(path, params, signal). Return JSON for resource reads and a Response for bytes.
- [x] Prove anonymous, challenge, cancel, rejected credentials, denied access, scoped paths and credential reset with Node tests.

## 2. Graph and vocabulary reads

- [x] Implement site/js/service/Reader.js and resource presentation in site/js/service/resources.js. Use apiVersion on kind, detail and relation requests. Implement namespace, graph, catalog, resource, revisions, children, activity and document queries with explicit continuation.
- [x] Exercise aggregate pagination, indexed relations, similar candidates, event ordering and full resource keys against fixtures.

## 3. Evidence, documents and history

- [x] Implement site/js/vue/Inspector.js and its document viewer. Show typed fields, linked evidence, status, parentage, revisions and the original manifest. Follow source links through the client and preserve scope. Pair graph Events with transcripts and render baseline and comparison Documents.
- [x] Check the published graph envelope, safe Markdown/HTML rendering, and retained bytes with deterministic examples.

## 4. Graph navigation and application shell

- [x] Implement site/js/vue/Graph.js for Cytoscape nodes, predicates, literals and statement metadata. Use the same selection handlers as the keyboard-accessible list.
- [x] Implement site/index.html, site/js/main.js, config and theme styles. Wire profile-aware hash routes, paging, graph/list navigation, preferences, login and logout. Serve native modules and locally installed browser distributions as a static site.
- [x] Verify direct routes, Back, graph selection, challenge recovery and responsive layouts in Chromium. Run read-only smoke checks against local IAC. Document startup and deployment.

## Verification

The completed build passed 30 Node tests and 11 Chromium tests. Read-only browser checks against the local IAC service followed a scheme to its member, opened a BIBO Article, followed a workflow Event to its session transcript, and rendered Markdown and a published graph. Basic challenges and reconciliation histories were tested with deterministic fixtures.
