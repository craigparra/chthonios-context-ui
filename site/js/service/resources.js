export const CORE = 'iac.chthonios.org/v1';
export const CONTEXT = 'context.chthonios.org/v1';

export function isRef(value) {
  return ['namespace', 'apiVersion', 'kind', 'name']
    .every(field => typeof value?.[field] === 'string' && value[field].length > 0);
}

export function refOf(resource) {
  if (isRef(resource)) {
    const {namespace, apiVersion, kind, name} = resource;
    return {namespace, apiVersion, kind, name};
  }
  const {apiVersion, kind, metadata} = resource ?? {};
  const ref = {apiVersion, kind, namespace: metadata?.namespace || 'default', name: metadata?.name};
  return isRef(ref) ? ref : null;
}

export function refKey(resource) {
  const ref = refOf(resource);
  return ref ? [ref.apiVersion, ref.namespace, ref.kind, ref.name].join('/') : '';
}

export function parseKey(key) {
  if (typeof key !== 'string') return null;
  const parts = key.split('/');
  if (parts.length !== 5 || parts.some(part => !part)) return null;
  const [group, version, namespace, kind, name] = parts;
  return {apiVersion: group + '/' + version, namespace, kind, name};
}

export function termText(term) {
  if (isRef(term)) return term.namespace + ':' + term.name;
  if (term == null) return '';
  if (typeof term !== 'object') return String(term);
  if (!Object.hasOwn(term, 'value') || (term.value !== null && typeof term.value === 'object') ||
      (term.language && typeof term.language !== 'string') ||
      (term.datatype && typeof term.datatype !== 'string' && !isRef(term.datatype)) ||
      Object.keys(term).some(field => !['value', 'language', 'datatype'].includes(field))) return JSON.stringify(term);
  const value = String(term.value);
  if (term.language) return JSON.stringify(value) + '@' + term.language;
  if (term.datatype) return JSON.stringify(value) + '^^' + (isRef(term.datatype) ? refKey(term.datatype) : term.datatype);
  return value;
}

function bestText(values, language) {
  for (const value of values) {
    const texts = [value].flat().filter(item => typeof item === 'string' || typeof item?.value === 'string');
    const lang = item => typeof item.language === 'string' ? item.language.toLowerCase() : '';
    const preferred = language.toLowerCase();
    const chosen = texts.find(item => lang(item) === preferred) ??
      texts.find(item => lang(item).split('-')[0] === preferred.split('-')[0]) ??
      texts.find(item => !lang(item)) ?? texts[0];
    if (chosen) return typeof chosen === 'string' ? chosen : chosen.value;
  }
  return '';
}

export function label(resource, language = 'en') {
  const s = resource?.spec ?? {};
  return bestText([s.skos?.prefLabel, s.dcterms?.title, s.rdfs?.label, s.foaf?.name, s.vcard?.fn], language) ||
    resource?.metadata?.annotations?.['rdf.chthonios.org/curie'] || refOf(resource)?.name || '';
}

export function description(resource, language = 'en') {
  const s = resource?.spec ?? {};
  return bestText([s.skos?.definition, s.dcterms?.description, s.rdfs?.comment, s.skos?.scopeNote], language);
}
