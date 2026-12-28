// A form from the JSON Schema of a flow's type. A draft holds what a person has typed; reading it gives the value, or marks
// each field that is wrong. The rules here are Lean's own readers' and are never stricter: a good value must be typeable.
import { isRaw, parse, same, stringify, text } from './json.js';

const isNull = schema => schema.type === 'null';
const integerOf = schema => schema.type === 'integer' ? schema : schema.anyOf?.find(s => s.type === 'integer');
const numberOf = schema => schema.type === 'number' ? schema : schema.anyOf?.find(s => s.type === 'number');
const wordsOf = schema => schema.anyOf?.find(s => s.enum)?.enum ?? [];

export const innerOf = schema => schema.anyOf.find(s => !isNull(s));
export const caseOf = (schema, tag) => schema?.oneOf?.find(c => c.properties.tag.const === tag);
export const fieldNames = schema => schema['x-order'] ?? Object.keys(schema.properties);

export function shape(schema) {
  if (schema.anyOf?.some(isNull)) return 'optional';
  if (schema.oneOf) return 'union';
  if (schema.type === 'object' && schema.properties) return 'record';
  if (schema.type === 'object' && schema.additionalProperties) return 'map';
  if (schema.type === 'array') return 'list';
  if (schema.type === 'boolean') return 'bool';
  return schema.type || schema.anyOf || schema.enum ? 'scalar' : 'json';
}

export function hint(schema) {
  const kind = shape(schema);
  if (kind === 'optional') return [hint(innerOf(schema)), 'optional'].filter(Boolean).join(', ');
  if (kind === 'list') return schema.uniqueItems ? 'set' : 'list';
  if (kind === 'json') return 'JSON';
  if (kind !== 'scalar') return kind === 'map' ? 'map' : '';
  const integer = integerOf(schema);
  if (integer) return integer.maximum == null ? 'whole number' : `${text(integer.minimum)} to ${text(integer.maximum)}`;
  if (numberOf(schema)) return 'number';
  return {'date-time': 'instant', uri: 'URI', uuid: 'UUID'}[schema.format] ?? schema.format ?? schema.contentEncoding ?? '';
}

let rows = 0;

// A saved value may be of a type the flow no longer has. What doesn't fit is left empty.
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value) && !isRaw(value) ? value : null;
const own = (value, name) => plain(value) && Object.hasOwn(value, name) ? value[name] : undefined;
const typedText = value => value == null || (typeof value === 'object' && !isRaw(value)) ? '' : text(value);

export function draftOf(schema, value) {
  const draft = {error: ''};
  switch (shape(schema)) {
    case 'optional':
      return Object.assign(draft, {on: value != null, inner: draftOf(innerOf(schema), value ?? undefined)});
    case 'union': {
      Object.assign(draft, {tag: '', inner: null, choose(tag, held) {
        const carried = caseOf(schema, tag).properties.value;
        this.tag = tag;
        this.error = '';
        this.inner = carried ? draftOf(carried, held) : null;
      }});
      const only = schema.oneOf.length === 1 ? schema.oneOf[0].properties.tag.const : '';
      const tag = caseOf(schema, plain(value)?.tag) ? value.tag : only;
      if (tag) draft.choose(tag, plain(value)?.value);
      return draft;
    }
    case 'record':
      return Object.assign(draft, {fields: Object.fromEntries(fieldNames(schema).map(name =>
        [name, draftOf(schema.properties[name], own(value, name))]))});
    case 'list': case 'map': {
      const inner = schema.items ?? schema.additionalProperties;
      const row = (held, key = '') => ({id: ++rows, key, inner: draftOf(inner, held)});
      const held = schema.items ? (Array.isArray(value) ? value : []).map(item => row(item)) : Object.entries(plain(value) ?? {}).map(([key, item]) => row(item, key));
      return Object.assign(draft, {rows: held, add() { this.rows.push(row()); },
        remove(gone) { this.rows = this.rows.filter(one => one.id !== gone.id); }});
    }
    case 'json': return Object.assign(draft, {text: value === undefined ? '' : stringify(value)});
    default: return Object.assign(draft, {text: typedText(value)});
  }
}

const wrong = message => { throw new TypeError(message); };

const realDate = typed => {
  const [, year, month, day] = /^(\d{4})-(\d\d)-(\d\d)$/.exec(typed)?.map(Number) ?? [];
  if (!year || !month || month > 12 || !day) return false;
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  return day <= [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
};
const realTime = typed => /^([01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d{1,9})?$/.test(typed);

const formats = {
  decimal: [typed => /^-?(0|[1-9]\d*)(\.\d+)?$/.test(typed) && !/^-[0.]+$/.test(typed), 'a decimal, such as 6200.00'],
  date: [realDate, 'a date, such as 2026-12-28'],
  time: [realTime, 'a time with its seconds, such as 13:05:00'],
  'date-time': [typed => typed[10] === 'T' && realDate(typed.slice(0, 10)) &&
    realTime(typed.slice(11).replace(/(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$/, '')) && /(Z|[+-]\d\d:\d\d)$/.test(typed),
  'an instant, such as 2026-12-28T13:05:00Z'],
  duration: [typed => /^-?PT(?=\d)(\d+H)?(\d+M)?(\d+(\.\d{1,9})?S)?$/.test(typed), 'a duration, such as PT1H30M'],
  uuid: [typed => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(typed), 'a UUID'],
  uri: [typed => /^[a-z][a-z0-9+.-]*:[^\u0000-\u0020\u007f]*$/i.test(typed), 'a URI, such as https://example.org'],
};
const base64 = /^([A-Za-z0-9+/]{4})*([A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

const LARGEST = 2n ** 53n;

function readScalar(schema, given) {
  const typed = given.trim(), integer = integerOf(schema);
  if (integer) {
    if (!/^-?\d+$/.test(typed)) wrong('Give a whole number');
    const whole = BigInt(typed);
    if (integer.maximum != null && (whole < BigInt(text(integer.minimum)) || whole > BigInt(text(integer.maximum)))) wrong('Give ' + hint(schema));
    // Lean reads a number up to 2^53 either way, and text beyond it.
    return whole >= -LARGEST && whole <= LARGEST ? Number(whole) : String(whole);
  }
  if (numberOf(schema)) {
    if (wordsOf(schema).includes(typed)) return typed;
    if (!/^-?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(typed) || !Number.isFinite(Number(typed))) wrong('Give a number');
    return Object.is(Number(typed), -0) ? '-0.0' : Number(typed);
  }
  if (schema.contentEncoding === 'base64') return base64.test(typed) ? typed : wrong('Give Base64, with its padding');
  const format = formats[schema.format];
  if (format) return format[0](typed) ? typed : wrong('Give ' + format[1]);
  return given;
}

function read(schema, draft) {
  switch (shape(schema)) {
    case 'optional': return draft.on ? inside(innerOf(schema), draft.inner) : null;
    case 'union': {
      if (!draft.tag) wrong('Choose one');
      const carried = caseOf(schema, draft.tag).properties.value;
      return carried ? {tag: draft.tag, value: inside(carried, draft.inner)} : {tag: draft.tag};
    }
    case 'record': {
      const names = fieldNames(schema);
      const values = together(names.map(name => () => inside(schema.properties[name], draft.fields[name])));
      // An optional field with nothing in it is left out.
      return Object.fromEntries(names.map((name, i) => [name, values[i]])
        .filter(([name, value]) => value !== null || shape(schema.properties[name]) !== 'optional'));
    }
    case 'list': case 'map': {
      const inner = schema.items ?? schema.additionalProperties;
      const values = together(draft.rows.map(row => () => inside(inner, row.inner)));
      if (schema.uniqueItems && values.some((value, i) => values.slice(0, i).some(other => same(value, other)))) wrong('Give each one once');
      if (schema.items) return values;
      const keys = draft.rows.map(row => row.key);
      if (new Set(keys).size < keys.length) wrong('Give each key once');
      return Object.fromEntries(keys.map((key, i) => [key, values[i]]));
    }
    case 'bool': return ['true', 'false'].includes(draft.text) ? draft.text === 'true' : wrong('Choose one');
    case 'json': try { return parse(draft.text); } catch { return wrong('This must be JSON'); }
    default: return readScalar(schema, draft.text);
  }
}

class Inner extends Error {}

function inside(schema, draft) {
  draft.error = '';
  try { return read(schema, draft); } catch (error) {
    if (error instanceof Inner) throw error;
    draft.error = error.message;
    throw new Inner();
  }
}

// What is in a draft whether or not it is right, to put into another form.
export function typedSoFar(schema, draft) {
  switch (shape(schema)) {
    case 'optional': return draft.on ? typedSoFar(innerOf(schema), draft.inner) : undefined;
    case 'union': return draft.tag ? {tag: draft.tag, ...(draft.inner && {value: typedSoFar(caseOf(schema, draft.tag).properties.value, draft.inner)})} : undefined;
    case 'record': return Object.fromEntries(fieldNames(schema).map(name => [name, typedSoFar(schema.properties[name], draft.fields[name])]));
    case 'list': return draft.rows.map(row => typedSoFar(schema.items, row.inner));
    case 'map': return Object.fromEntries(draft.rows.map(row => [row.key, typedSoFar(schema.additionalProperties, row.inner)]));
    case 'json': try { return parse(draft.text); } catch { return draft.text || undefined; }
    default: return draft.text === '' ? undefined : draft.text;
  }
}

// Reads every one, so that each that is wrong is marked.
function together(readers) {
  let failed;
  const values = readers.map(reader => { try { return reader(); } catch (error) { failed ??= error; } });
  if (failed) throw failed;
  return values;
}

export function readDraft(schema, draft) {
  try { return {ok: true, value: inside(schema, draft)}; } catch (error) {
    if (error instanceof Inner) return {ok: false};
    throw error;
  }
}
