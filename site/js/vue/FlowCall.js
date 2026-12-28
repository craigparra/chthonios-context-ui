import { computed, nextTick, ref } from 'vue';
import { said } from '../flow/calls.js';

// Asking a service one question: who to ask, and how the call stands.
export default {
  props: { producers: { type: Array, required: true }, chosen: String, call: Object, busy: Boolean, unkept: Boolean, name: { type: String, required: true } },
  emits: ['choose', 'send', 'use', 'drop'],
  setup(props, { emit }) {
    const producer = computed(() => props.producers.find(one => one.name === props.chosen) ?? null);
    const going = computed(() => ['sent', 'waiting'].includes(props.call?.state));
    const label = computed(() => props.call?.state === 'sent' ? 'Asking…' : props.call ? 'Send again' : 'Ask it');
    // A button that was disabled while it is pressed would lose the focus, so it is only marked.
    const held = computed(() => props.busy || props.call?.state === 'sent'), picker = ref(null);
    const send = () => { if (!held.value) emit('send', producer.value); };
    async function drop() { emit('drop'); await nextTick(); picker.value?.focus(); }
    return { producer, going, label, said, held, picker, send, drop };
  },
  template: `
    <div class="service" role="group" aria-label="Ask a service">
      <div v-if="producers.length" class="service-row">
        <select ref="picker" :value="producer ? chosen : ''" :aria-label="'Who can answer '+name" @change="$emit('choose', $event.target.value)"><option value="">Ask a service…</option><option v-for="one in producers" :key="one.name" :value="one.name">{{ one.name }}{{ one.later ? ' (replies later)' : '' }}</option></select>
        <button v-if="producer" type="button" class="quiet" :aria-disabled="held" @click="send">{{ label }}</button>
      </div>
      <p v-if="producer && !call" class="faint">This sends the question above to {{ producer.name }}, which may act on it.</p>
      <p v-if="call" class="call-state" :class="{going, wrong:call.state==='failed'}" role="status">{{ said(call) }}
        <button v-if="call.state==='replied'" type="button" class="link" :disabled="busy" @click="$emit('use')">Use its reply</button>
        <button v-if="call.state!=='sent'" type="button" class="link" @click="drop">Forget it</button></p>
      <p v-if="call && unkept" class="faint">This browser can't keep the call, so a reload loses it.</p>
    </div>`,
};
