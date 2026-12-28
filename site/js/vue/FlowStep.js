import { computed } from 'vue';
import { findFlow } from '../flow/layout.js';
import FlowValue from './FlowValue.js';

// What a visit was given, what it gave, and why the run went where it did. A guard is shown as it was written: working out
// its parts would be evaluating it.
export default {
  components: { FlowValue },
  props: { outline: { type: Object, required: true }, trace: { type: Object, required: true }, plan: { type: Object, required: true },
    beat: { type: Number, required: true }, visits: { type: Array, required: true }, visit: { type: Object, required: true } },
  emits: ['select'],
  setup(props) {
    const flow = computed(() => findFlow(props.outline, props.visit.flow));
    const node = computed(() => flow.value.nodes.find(one => one.name === props.visit.node));
    const pending = computed(() => props.trace.pending.find(one => one.visits.includes(props.visit.id)));
    const running = computed(() => Boolean(node.value.runs) && props.plan.children(props.visit.id).length > 0 &&
      props.beat < props.plan.endOf(props.visit.id));
    const nothing = computed(() => {
      if (running.value) return `It is running ${node.value.runs}. Go forward to see inside.`;
      if (props.visit.out !== undefined) return '';
      if (node.value.kind === 'handoff') return 'Nothing. It leaves the flow here.';
      if (!pending.value) return 'Nothing yet.';
      return pending.value.interface ? `Nothing yet. It called ${pending.value.interface}.` : 'Nothing yet. It needs your answer.';
    });
    const guards = computed(() => running.value ? [] : (props.visit.guards ?? []).map(({edge, holds}) => ({
      edge, holds, text: flow.value.edges.find(one => one.name === edge)?.guard,
      mark: holds === null ? '?' : holds ? '✓' : '✗', said: holds === null ? 'needs an answer' : holds ? 'held' : 'did not hold'})));
    const next = computed(() => {
      const {visit} = props, {rest} = props.trace, tag = visit.out?.tag, out = [];
      if (running.value) return out;
      if (visit.bound) out.push(visit.bound.otherwise ? 'No tries were left, so it went the other way.' :
        `${visit.bound.left} ${visit.bound.left === 1 ? 'try was' : 'tries were'} left.`);
      if (visit.to) out.push(`Went to ${visit.to}.`);
      else if (node.value.kind === 'handoff') out.push('Someone else takes it from here.');
      else if (node.value.gathers && tag === 'Wait') out.push('It waits until the places it gathers are filled.');
      else if (node.value.ends?.includes(tag)) out.push(visit.parent != null ? `This ends this run of ${visit.flow}.` : 'This ends the run.');
      else if (rest.noEdge && props.trace.at === visit.id) out.push(rest.matching?.length ? `More than one edge fits: ${rest.matching.join(', ')}.` : 'No edge fits, so the run stops here.');
      else if (rest.broken && props.trace.at === visit.id) out.push(rest.why);
      return out;
    });
    const nameOf = visit => visit.node + (visit.element != null ? ' ' + (visit.element + 1) : '');
    return { node, nothing, guards, next, nameOf };
  },
  template: `
    <div class="step-top"><h2>{{ visit.node }}</h2>
      <span v-if="visit.parent!=null" class="faint">in {{ visit.flow }}<template v-if="visit.element!=null">, number {{ visit.element+1 }}</template></span>
      <div v-if="visits.length>1" class="choices" role="group" aria-label="Playing at once"><button v-for="one in visits.slice(0,12)" :key="one.id" type="button" :aria-pressed="one.id===visit.id" @click="$emit('select',one.id)">{{ nameOf(one) }}</button>
        <select v-if="visits.length>12" aria-label="Follow another" :value="visit.id" @change="$emit('select',$event.target.value)"><option v-for="one in visits" :key="one.id" :value="one.id">{{ nameOf(one) }}</option></select></div>
    </div>
    <div class="step-columns">
      <section><h3 class="eyebrow">Was given</h3><FlowValue :key="visit.id" :value="visit.in" :schema="node.in"></FlowValue></section>
      <section><h3 class="eyebrow">Gave</h3><p v-if="nothing" class="faint">{{ nothing }}</p><FlowValue v-else :key="visit.id" :value="visit.out" :schema="node.out"></FlowValue></section>
      <section><h3 class="eyebrow">And then</h3>
        <ul v-if="guards.length" class="guards" aria-label="Guards"><li v-for="guard in guards" :key="guard.edge" :class="{held:guard.holds, failed:guard.holds===false}">
          <b aria-hidden="true">{{ guard.mark }}</b><div><b>{{ guard.edge }}</b><span class="sr"> {{ guard.said }}</span><code v-if="guard.text">{{ guard.text }}</code><small v-else class="faint"> always</small></div></li></ul>
        <p v-for="line in next" :key="line">{{ line }}</p><p v-if="!guards.length && !next.length" class="faint">—</p></section>
    </div>`,
};
