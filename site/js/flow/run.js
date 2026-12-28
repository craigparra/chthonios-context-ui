// A run is an input and the answers so far. Each new answer traces the flow again from its start.
import { parse, same, stringify } from './json.js';

const question = (one, other) => one.key === other.key && same(one.in, other.in);

export const withAnswer = (answers, pending, out, from) =>
  [...answers.filter(answer => !question(answer, pending)), {key: pending.key, in: pending.in, out, from}];

// The answers as the trace verb takes them.
export function grouped(answers) {
  const keys = [...new Set(answers.map(answer => answer.key))];
  return Object.fromEntries(keys.map(key => [key, answers.filter(answer => answer.key === key).map(({in: asked, out}) => ({in: asked, out}))]));
}

// The first visit that a new trace changes, and the first of those that had already been done, which a person may have
// watched. A visit that waited, for an answer or for more places to gather, was never done.
export function firstChange(before, after) {
  const old = new Map((before?.visits ?? []).map(visit => [visit.id, visit]));
  const waited = new Set((before?.pending ?? []).flatMap(pending => pending.visits));
  const differ = after.visits.filter(visit => !same(visit, old.get(visit.id)));
  const done = visit => visit?.out !== undefined && visit.out?.tag !== 'Wait' && !waited.has(visit.id);
  if (differ.length) return {id: differ[0].id, redrawn: differ.find(visit => done(old.get(visit.id)))?.id ?? null};
  if (after.visits.length >= old.size) return null;
  const {id} = after.visits.at(-1);
  return {id, redrawn: id};
}

// An answer to a node that no visit asks any more. A trace doesn't say which visit an answered interface was called by.
export function unused(answer, trace) {
  if (!answer.key.includes('/')) return false;
  return !trace.visits.some(visit => question(answer, {key: visit.flow + '/' + visit.node, in: visit.in}));
}

function whole(run) {
  return typeof run?.graph === 'string' && run.input !== undefined && Number.isInteger(run.beat) && Array.isArray(run.answers) &&
    run.answers.every(a => typeof a?.key === 'string' && a.in !== undefined && a.out !== undefined && ['person', 'example'].includes(a.from));
}

// Keeps one run for each flow of each server. Storage is optional.
export function store(storage, base, ref) {
  const key = 'chthonios.flow.run:' + stringify([base, ref.namespace, ref.name]);
  const attempt = action => { try { return action(); } catch { return null; } };
  return {
    load: () => attempt(() => { const run = parse(storage.getItem(key)); return whole(run) ? run : null; }),
    save: ({graph, input, answers, beat}) => { attempt(() => storage.setItem(key, stringify({graph, input, answers, beat}))); },
    clear: () => { attempt(() => storage.removeItem(key)); },
  };
}
