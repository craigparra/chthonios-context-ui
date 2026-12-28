import { computed } from 'vue';
import { said } from '../flow/calls.js';

// Asking a service one question: who to ask, and how the call stands.
export default {
  props: { producers: { type: Array, required: true }, chosen: String, call: Object, busy: Boolean, name: { type: String, required: true } },
  emits: ['choose', 'send', 'use', 'drop'],
  setup(props) {
    const producer = computed(() => props.producers.find(one => one.name === props.chosen) ?? null);
    const going = computed(() => ['sent', 'waiting'].includes(props.call?.state));
    const label = computed(() => props.call?.state === 'sent' ? 'Asking…' : props.call ? 'Send again' : 'Ask it');
    return { producer, going, label, said };
  },
  template: `
    <div class="service" role="group" aria-label="Ask a service">
      <div v-if="producers.length" class="service-row">
        <select :value="producer ? chosen : ''" :aria-label="'Who can answer '+name" @change="$emit('choose', $event.target.value)"><option value="">Ask a service…</option><option v-for="one in producers" :key="one.name" :value="one.name">{{ one.name }}{{ one.later ? ' (replies later)' : '' }}</option></select>
        <button v-if="producer" type="button" class="quiet" :disabled="busy || call?.state==='sent'" @click="$emit('send', producer)">{{ label }}</button>
      </div>
      <p v-if="producer && !call" class="faint">This sends the question above to {{ producer.name }}, which may act on it.</p>
      <p v-if="call" class="call-state" :class="{going, wrong:call.state==='failed'}" role="status">{{ said(call) }}
        <button v-if="call.state==='replied'" type="button" class="link" :disabled="busy" @click="$emit('use')">Use its reply</button>
        <button v-if="call.state!=='sent'" type="button" class="link" @click="$emit('drop')">Forget it</button></p>
    </div>`,
};
