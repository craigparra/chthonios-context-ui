import { CONTEXT, isRef, refOf, termText } from './resources.js';

// Node, edge and literal identifiers occupy separate spaces. The tuple encoding
// also keeps names containing punctuation from changing the resource boundary.
export function graphKey(resource) {
  const ref = refOf(resource);
  return ref && JSON.stringify([ref.namespace, ref.apiVersion, ref.kind, ref.name]);
}

const statusProperty = graphKey({
  namespace: 'context', apiVersion: 'owl.chthonios.org/v1', kind: 'ObjectProperty', name: 'status'
});

function compact(text, limit = 55) {
  const line = String(text).replace(/\s+/g, ' ').trim();
  return line.length > limit ? line.slice(0, limit - 1) + '…' : line;
}

function role(ref) {
  if (ref.kind === 'Statement' && ref.apiVersion === CONTEXT) return 'statement';
  if (ref.kind.endsWith('Property')) return 'property';
  if (['Class', 'Datatype', 'ConceptScheme', 'Ontology'].includes(ref.kind)) return 'class';
  return ref.kind === 'Concept' ? 'concept' : 'resource';
}

export function buildGraph(statements, showLiterals = true) {
  const claims = new Map();
  const nodes = new Map();
  const edges = [];
  const targets = new Map();
  const related = new Map();

  for (const resource of statements) {
    const ref = refOf(resource);
    if (ref?.apiVersion !== CONTEXT || ref.kind !== 'Statement' || !resource.spec) continue;
    const key = graphKey(ref);
    if (claims.has(key)) continue;
    const { subject, predicate, object } = resource.spec;
    const label = termText(predicate);
    claims.set(key, { key, ref, label, subject, object, predicate });
  }

  // A status or provenance assertion describes a particular claim. Preserve its
  // own selectable identity, including when it is itself the subject of a claim.
  for (const claim of claims.values()) {
    if (!isRef(claim.subject)) continue;
    const owner = graphKey(claim.subject);
    if (!claims.has(owner)) continue;
    claim.owner = owner;
    if (!related.has(owner)) related.set(owner, []);
    related.get(owner).push(claim);
  }

  function endpoint(value, claim, side) {
    if (isRef(value)) {
      const ref = refOf(value);
      const id = 'node:' + graphKey(ref);
      if (!nodes.has(id)) {
        nodes.set(id, { group: 'nodes', classes: role(ref), data: { id, label: compact(termText(ref)) } });
        targets.set(id, ref);
      }
      return id;
    }
    if (!showLiterals || value === undefined) return null;
    const id = side + ':' + claim.key;
    nodes.set(id, { group: 'nodes', classes: 'literal', data: { id, label: compact(termText(value)) } });
    targets.set(id, claim.ref);
    return id;
  }

  for (const claim of claims.values()) {
    if (claim.owner) continue;
    const source = endpoint(claim.subject, claim, 'subject');
    const target = endpoint(claim.object, claim, 'object');
    if (!source || !target) continue;
    const about = related.get(claim.key) || [];
    const statuses = about.filter(row => isRef(row.predicate) && graphKey(row.predicate) === statusProperty)
      .map(row => termText(row.object));
    const label = [compact(claim.label), ...new Set(statuses.map(text => compact(text, 32)))].join(' · ');
    const classes = isRef(claim.predicate) ? 'assertion' : 'free';
    const id = 'claim:' + claim.key;
    edges.push({ group: 'edges', classes, data: { id, source, target, label } });
    targets.set(id, claim.ref);
  }

  return { elements: [...nodes.values(), ...edges], targets, claims, related };
}
