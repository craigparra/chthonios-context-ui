# Chthonios Context UI

## Purpose

An ontologist should be able to open a corpus, follow a claim to its evidence, inspect the vocabulary that gives the claim meaning, and read what happened during the agent session that produced it. A graph consumer should be able to share a link to any of those views. The first release reads the configured IAC service. Agents continue to own ingestion, reconciliation, review decisions and publication.

## Deployment and application structure

The selected approach is a static Vue SPA that calls IAC directly. It can be served beside IAC or by a separate static host with access to a CORS-enabled IAC endpoint. A dedicated same-origin backend would centralize fan-out and gateway integration, at the cost of a second application to deploy. The reader workflows map to existing IAC operations.

Follow the current `alt-html/year-planner/site` structure with native ES modules, Vue 3, the alt-javascript Boot Vue starter, a CDI context of application services, deployment config, a reactive view model, and CSS design tokens. Register the endpoint client, challenge handler and reader services in the context. Keep calendar, account, synchronization and payment services out of this application. Retain Ink & Paper and Crisp & Clear with independent system, light and dark appearance preferences. Keep the navigation rail usable on a narrow screen and provide a keyboard-accessible list equivalent for the graph.

## Reader journeys

1. **Open a collection.** Start with namespaces from the service. Within a namespace, surface named corpus and topic graphs (the agent convention is a titled PROV Entity named `g-<topic>`), vocabulary schemes, documents, and a route to all Statements. Follow corpus/topic relations. A vocabulary namespace with uncontextualized Statements is browsable even when it has no corpus graphs. A Statement's explicit context also links to its graph regardless of naming convention.
2. **Explore a claim.** A graph and a searchable Statement list use the same scope and selection. Port the graph renderer's subject/object nodes, predicate edges, literal display and treatment of Statements about Statements into a live Cytoscape view. Select an edge to read the claim, then follow subject, predicate, object or graph. Show asserted values, languages, datatypes and full resource identities. Read the verbatim source quote and claim identifier from the context evidence and claim annotations. Display related evidence, quoted passages, locators and curation status when supplied. Show explanations for absent evidence or unresolved references. Open similar Statements when supported.
3. **Understand the vocabulary.** Browse SKOS ConceptSchemes, top concepts, broader/narrower and scheme membership, including reverse relationships. Use labels and descriptions with language fallback. Render class superclasses and property domains/ranges where supplied. Link typed resources to related Statements in both directions. Discover available kinds via ApiGroup, Aliases and CRDs. The advanced detail view includes child resources, retained revisions and the manifest.
4. **Read the source.** Open core Document bytes, with formatted Markdown, an isolated HTML preview (including a published interactive graph), plain text transcripts and a download for other formats. Resolve relative IAC document links against the source document's directory. A bibliographic Document or DocumentPart remains a graph resource and can lead to its source through its URI or linked core Document.
5. **Trace the agent's work.** On a graph, list workflow Events in occurrence order with outcome, notes, session ID and available actor/model metadata. Open the matching graph-owned transcript. Read the linked baseline manifest, claim quotes and comparison Documents for reconciliation, retaining source revision and outstanding issues. Compare old/new evidence when the record supplies it. A baseline acceptance link identifies the accepted manifest. Pending comparisons and competing heads retain their recorded state. Agent comparison records have no single enforced JSON shape, so provide the original document alongside any recognized fields.

## HTTP contracts

| Read | IAC contract |
| --- | --- |
| Discover and browse | `GET /namespaces/default/Namespace`, `/namespaces/{ns}/-/resources`, and versioned kind lists. Read `spec.items` and continuation metadata. Account for aggregate pages that report a source page size without a total as C7s does. |
| Identify a resource | Carry namespace, apiVersion, kind and name through selections, history and requests. Use `GET /namespaces/{ns}/{kind}/{name}?apiVersion=…`. Preserve colliding names across groups, including core and BIBO Documents and context and RDF Statements. |
| Read a graph | Use `/kinds/Statement` at `context.chthonios.org/v1` with the indexed `w=context = <full graph key>` filter. Namespace Statements use the namespaced kind list. A graph may contain Statements stored in other namespaces. |
| Inspect a term or Statement | Query `subject` and `object` indexes using the full reference key. Read curation status through Statements about the claim. Read children by parent key and retained history through `/-/revisions`. The optional read-only similar operation uses `POST …/similar` and resolves candidate references when present. |
| Read activity and files | Follow the agents' graph-parent Event filter, reporter and occurrence ordering. Resolve session Documents using the agents' graph/session identity. Fetch bytes at `/documents/{namespace}/{name}`. Follow graph membership and parent links to related artifacts. |

Load a bounded page first. Show the displayed count, apply filters to the intended scope, and offer further pages or neighborhood expansion. Handle partial results explicitly. Cancel superseded requests when switching graph or endpoint. A hash route carries scope, resource and view so refresh and Back preserve navigation on ordinary static hosting.

## Connection and document handling

Configure the full IAC base including its mount path. Use same-origin `/iac` as the deployment default and allow the local development config to target `http://localhost:8080/iac`. Try anonymously. For a 401 advertising Basic, collect credentials once for the challenged endpoint, retry the pending read and retain credentials only in memory. Support a response advertising Basic alongside Bearer. Show a 403 on the requested view and handle unsupported authentication schemes explicitly. A shared route carries a configured endpoint profile ID. Resolve that ID through deployment configuration on refresh, and show an unknown-profile message if it is unavailable. Keep this boundary replaceable for future Entra support. Scope credentials to the configured origin and mount, reject credential-bearing endpoint URLs and prevent authenticated redirects to external resources. Use HTTPS for remote credentials and allow loopback development.

Render Markdown and generic HTML as sanitized, inert content. Recognize the published graph format by validating the embedded JSON graph payload and use the SPA’s trusted graph renderer for interactivity. Never execute uploaded scripts. Strip embedded navigations, forms and external assets from previews. Route safe document links from the reader and provide a download of the original. Persist display preferences only. Clear protected view data on logout or endpoint switch.

## Delivery and acceptance

| Slice | Observable result |
| --- | --- |
| Connection and shell | Open an anonymous endpoint and a challenge-protected fixture. Test concurrent challenges, invalid credentials, cancellation and denied access. Switch appearance and reload. |
| Live exploration | From a namespace open a scheme or graph, follow a term through a Statement and back, page results, and restore the same location from a shared link. Verify cross-namespace and colliding kind identities. |
| Evidence and history | Follow a claim to evidence and a source, inspect raw details and revisions, read a graph's workflow history and transcript, and open Markdown and the published HTML graph. |
| Reconciliation and integration | Trace claims across baseline versions and pending comparisons. Exercise missing sources, partial coverage, denied files and an empty namespace. Verify keyboard and narrow-screen navigation, and check traffic for read-only behavior. |

Use fixtures for deterministic auth and workflow cases plus a read-only smoke test against the local IAC service. At design time the local endpoint answered anonymous namespace, context Statement, SKOS scheme, namespace aggregate and Markdown document reads. Protected deployments and corpus-specific workflow scenarios still require integration verification.

## Source checkouts

- Year Planner shell, application wiring and style tokens in `../../alt-html/year-planner/site` relative to the repository root.
- IAC HTTP usage and kind templates in `../chthonios-c7s/src/c7s`.
- Vocabulary model, pack documents and graph renderer in `../chthonios-context`.
- Indexed Statement queries, graph activity, baseline and reconciliation conventions in `../chthonios-context-agents/src/mcp` and `../chthonios-context-agents/skills`.
- Resource and Document controllers in `../chthonios/api-iac`, IAM token handling in `../chthonios/api-iam`, challenge mapping and browser CORS policy in `../chthonios/core-api`.
