// Calls to a real service for a node that the flow can't compute. A call goes only when a person asks for it, and is
// saved before it is sent. Its reply is an answer like any other, and the server judges it.
import { parse, same, stringify } from './json.js';

export const STATES = ['sent', 'waiting', 'replied', 'failed', 'unknown'];
const LONG = 120;
const question = (one, other) => one.key === other.key && same(one.in, other.in);
const oneLine = value => { const line = value.replace(/\s+/g, ' ').trim(); return line.length > LONG ? line.slice(0, LONG) + '…' : line; };

function newId() {
  return 'call-' + Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
}

// auto: its reply answers the question as soon as it comes.
export function newCall(pending, producer) {
  return {id: newId(), key: pending.key, in: pending.in, flow: pending.flow, node: pending.interface ?? pending.node,
    producer: producer.name, later: producer.later, state: 'sent', auto: true};
}

export function message(call, namespace) {
  return {headers: {'x-chth-flow-call': call.id, 'x-chth-flow-namespace': namespace, 'x-chth-flow-flow': call.flow, 'x-chth-flow-node': call.node,
    'Content-Type': 'application/json'}, body: call.in};
}

export const callFor = (calls, pending) => calls.find(call => question(call, pending));
export const dropped = (calls, pending) => calls.filter(call => !question(call, pending));

export function replied(call, body) {
  const {why, doubt, ...rest} = call;
  if (!body.trim()) return {...rest, state: 'failed', why: 'The reply was empty.'};
  try { return {...rest, state: 'replied', out: parse(body)}; }
  catch { return {...rest, state: 'failed', why: 'The reply is not JSON: ' + oneLine(body)}; }
}

// A call that couldn't be finished. Without an answer from the server itself, the service may still have acted.
export function unsettled(call, error) {
  if (![0, 502, 504].includes(error.status)) return {...call, state: 'failed', why: error.message};
  return call.later ? {...call, state: 'waiting', doubt: error.message} : {...call, state: 'unknown'};
}

export const reloaded = calls => calls.map(call => call.state === 'sent' ? {...call, state: call.later ? 'waiting' : 'unknown'} : call);

// The first call whose reply can answer an open question by itself. taken says that a person is answering one.
export const ready = (calls, pending, taken = () => false) =>
  calls.find(call => call.state === 'replied' && call.auto && pending.some(one => question(call, one) && !taken(one)));

export function said({producer, state, why, doubt}) {
  switch (state) {
    case 'sent': return `Asking ${producer}…`;
    case 'waiting':
      if (doubt) return `It isn't known whether ${producer} got this: ${doubt} Its reply is looked for.`;
      return why ? `Sent to ${producer}, but its reply can't be looked for: ${why}` : `Sent to ${producer}. The reply comes later.`;
    case 'unknown': return `Sent to ${producer}, reply unknown. It may have acted.`;
    case 'failed': return `${producer} gave no answer: ${why}`;
    default: return why ? `${producer} has replied, but the run couldn't take it: ${why}` : `${producer} has replied.`;
  }
}

export function wholeCall(call) {
  return ['id', 'key', 'flow', 'node', 'producer'].every(name => typeof call?.[name] === 'string') && call.in !== undefined &&
    STATES.includes(call.state) && (call.state !== 'replied' || call.out !== undefined);
}

// The Producer a person chose for each node. It stays in the browser: the flow doesn't change. Storage is optional.
export function wiring(storage, base, ref) {
  const key = 'chthonios.flow.wiring:' + stringify([base, ref.namespace, ref.name]);
  let chosen = new Map();
  try {
    chosen = new Map(JSON.parse(storage.getItem(key)).filter(([name, producer]) => typeof name === 'string' && typeof producer === 'string'));
  } catch { /* Nothing was kept. */ }
  return {
    get: name => chosen.get(name) ?? null,
    set(name, producer) {
      if (producer) chosen.set(name, producer); else chosen.delete(name);
      try { storage.setItem(key, JSON.stringify([...chosen])); } catch { /* It lasts until the page is closed. */ }
    },
  };
}
