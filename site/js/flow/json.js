// JSON that keeps every number as it was written. A flow's answers are matched by the value a node was given, so a digit
// that JavaScript rounds away would make an answer that fits nothing. A browser without JSON.rawJSON reads plain numbers.
const lossless = typeof JSON.rawJSON === 'function';

export const isRaw = value => lossless && JSON.isRawJSON(value);

export function parse(source) {
  if (!lossless) return JSON.parse(source);
  return JSON.parse(source, (_, value, context) =>
    typeof value === 'number' && context?.source !== undefined && String(value) !== context.source ?
      JSON.rawJSON(context.source) : value);
}

export const stringify = value => JSON.stringify(value);

// A number, a text or a truth value as a person reads it.
export const text = value => isRaw(value) ? value.rawJSON : String(value);

export function same(a, b) {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (isRaw(a) || isRaw(b)) return isRaw(a) && isRaw(b) && a.rawJSON === b.rawJSON;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const names = Object.keys(a);
  return names.length === Object.keys(b).length && names.every(name => Object.hasOwn(b, name) && same(a[name], b[name]));
}
