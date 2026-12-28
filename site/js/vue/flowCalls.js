import { computed, onBeforeUnmount, ref, shallowRef } from 'vue';
import { callFor, dropped, message, newCall, reloaded, replied, unsettled } from '../flow/calls.js';

const LOOK = 2000;

// The calls of one player. keep saves the run, says whether it could, and is called before anything is sent.
export function useCalls(reader, namespace, keep) {
  const calls = shallowRef([]), producers = shallowRef([]), unkept = ref(false);
  let controller = new AbortController(), timer = null, looking = false, gone = false;

  const waiting = computed(() => calls.value.filter(call => call.state === 'waiting'));
  const held = id => calls.value.find(call => call.id === id);
  // Changes a call that is still here. One that was forgotten or sent again stays gone.
  function settle(id, change) {
    if (!held(id)) return;
    calls.value = calls.value.map(call => call.id === id ? change(call) : call);
    keep();
  }

  async function send(pending, producer) {
    const {signal} = controller, call = newCall(pending, producer);
    calls.value = [...dropped(calls.value, pending), call];
    unkept.value = !keep();
    try {
      const text = await reader.ask(namespace, producer, message(call, namespace), signal);
      if (signal.aborted) return;
      settle(call.id, one => producer.later ? {...one, state: 'waiting'} : replied(one, text));
    } catch (error) {
      if (signal.aborted) return;
      settle(call.id, one => unsettled(one, error));
    }
    watchFor();
  }

  async function look() {
    if (looking) return;
    looking = true;
    const {signal} = controller;
    await Promise.all(waiting.value.map(async call => {
      try {
        const found = await reader.reply(namespace, call.id, signal);
        if (signal.aborted) return;
        if (found) settle(call.id, ({doubt, ...one}) => typeof found.reply === 'string' ? replied(one, found.reply) : {...one, state: 'failed', why: found.error || 'The reply was empty.'});
        else if (held(call.id)?.why) settle(call.id, ({why, ...one}) => one);
      } catch (error) {
        if (!signal.aborted && held(call.id)?.why !== error.message) settle(call.id, one => ({...one, why: error.message}));
      }
    }));
    looking = false;
    if (!gone) watchFor();
  }
  function watchFor() {
    clearTimeout(timer);
    timer = waiting.value.length ? setTimeout(look, LOOK) : null;
  }

  function forget(call) { calls.value = calls.value.filter(one => one !== call); keep(); }
  // A person's own answer wins over a reply that comes later.
  function overtake(pending) {
    const call = callFor(calls.value, pending);
    if (call) calls.value = calls.value.map(one => one === call ? {...one, auto: false} : one);
  }
  // Takes up the calls of a saved run, or none. Nothing is sent.
  function restore(saved = []) {
    controller.abort(); controller = new AbortController();
    calls.value = reloaded(saved);
    if (waiting.value.length) { clearTimeout(timer); timer = setTimeout(look, 0); }
  }
  async function findProducers(signal) {
    const found = await reader.producers(namespace, signal).catch(() => []);
    if (!signal.aborted) producers.value = found;
  }
  onBeforeUnmount(() => { gone = true; clearTimeout(timer); controller.abort(); });
  return { calls, producers, unkept, send, forget, settle, overtake, restore, findProducers };
}
