import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from 'vue';
import { draftOf, readDraft } from '../flow/form.js';
import { same, stringify } from '../flow/json.js';
import { findFlow, layout } from '../flow/layout.js';
import { firstChange, grouped, store, unused, withAnswer } from '../flow/run.js';
import { schedule } from '../flow/schedule.js';
import SchemaField from './FlowForm.js';
import FlowStage from './FlowStage.js';
import FlowStep from './FlowStep.js';
import FlowValue, { brief } from './FlowValue.js';

const PACE = 1500, MARKS = 60;
const CHANGED = 'This flow has changed since you ran it.';
const localStore = () => { try { return localStorage; } catch { return undefined; } };

// Watches a stored Flow run. Lean runs it: each answer asks the server for the whole trace again, and moving through the
// steps asks for nothing.
export default {
  components: { SchemaField, FlowStage, FlowStep, FlowValue },
  props: { reader: { type: Object, required: true }, namespace: { type: String, required: true }, name: { type: String, required: true }, back: String, home: String },
  setup(props) {
    const flow = {apiVersion: 'flow.chthonios.org/v1', kind: 'Flow', namespace: props.namespace, name: props.name};
    const kept = store(localStore(), props.reader.base, flow);
    const outline = shallowRef(null), trace = shallowRef(null), verdict = ref(null), failure = ref('');
    const input = shallowRef(undefined), answers = shallowRef([]), draft = ref(null);
    const beat = ref(-1), selected = ref(null), asked = ref(0), editing = ref(true), forward = ref(false);
    const playing = ref(false), speed = ref(1), busy = ref(false), changed = ref(false), notice = ref('');
    const fault = ref({at: '', message: '', refused: false}), root = ref(null), sideRoot = ref(null);
    const drafts = new Map();
    let controller = new AbortController(), timer;

    const plan = computed(() => trace.value && schedule(trace.value));
    const last = computed(() => (plan.value?.total ?? 0) - 1);
    const top = computed(() => outline.value && findFlow(outline.value, outline.value.flow));
    const start = computed(() => top.value?.nodes.find(node => node.name === top.value.start));
    const drawing = computed(() => outline.value && layout(outline.value, plan.value, {beat: beat.value, selected: selected.value}));
    const pending = computed(() => trace.value?.pending ?? []);
    const question = computed(() => !editing.value && plan.value && beat.value === last.value ? pending.value[asked.value] ?? pending.value[0] ?? null : null);
    const visits = computed(() => {
      if (!plan.value) return [];
      const now = plan.value.at(beat.value);
      if (beat.value !== last.value) return now;
      return [...now, ...trace.value.visits.filter(visit => plan.value.waiting.has(visit.id) && !now.includes(visit))];
    });
    const visit = computed(() => visits.value.find(one => one.id === selected.value) ?? visits.value[0] ?? null);
    const marks = computed(() => !plan.value || plan.value.total > MARKS ? [] : Array.from({length: plan.value.total}, (_, step) => {
      const at = plan.value.at(step);
      return {step, names: at.map(one => one.node).slice(0, 6).join(', '), asks: at.some(one => plan.value.waiting.has(one.id))};
    }));
    const outcome = computed(() => {
      if (!plan.value || editing.value || beat.value < last.value) return '';
      const count = pending.value.length, {rest} = trace.value;
      if (count) return `Paused: ${count === 1 ? 'one answer is' : count + ' answers are'} needed`;
      if (rest.handedOff) return `Handed off to ${rest.handedOff}`;
      if (rest.ended) return `Ended at ${rest.ended}: ${rest.case}`;
      if (rest.waiting) return `${rest.waiting} waits for what was handed off`;
      if (rest.noEdge) return `Stopped at ${rest.noEdge}: no single edge fits`;
      if (rest.broken) return `Stopped at ${rest.broken}: a promise was broken`;
      return rest.outOfFuel ? 'Stopped: the run was too long' : 'At rest';
    });

    // Each question keeps what is typed for it while a person looks at another.
    const form = computed(() => {
      const one = question.value;
      if (!one) return null;
      const key = stringify([one.key, one.in]), schema = one.answer ?? {};
      if (!drafts.has(key)) drafts.set(key, reactive({schema, draft: draftOf(schema, one.given), example: null}));
      return drafts.get(key);
    });
    const askedSchema = computed(() => {
      const one = question.value, inside = one && findFlow(outline.value, one.flow);
      return one?.interface ? inside?.provided?.find(given => given.name === one.interface)?.in : inside?.nodes.find(node => node.name === one?.node)?.in;
    });
    const said = computed(() => answers.value.map(answer => ({answer, name: answer.key.split('/').slice(answer.key.includes('/') ? 1 : 0).join('/'),
      text: brief(answer.out), unused: Boolean(trace.value) && unused(answer, trace.value)})));

    function stop() { clearTimeout(timer); playing.value = false; }
    function choose() {
      const waiting = beat.value === last.value ? pending.value[asked.value]?.visits[0] : null, now = plan.value.at(beat.value);
      if (waiting) { selected.value = waiting; return; }
      if (now.some(one => one.id === selected.value)) return;
      // Stay in the lane that is being followed.
      const lane = selected.value?.replace(/\/\d+$/, '/');
      selected.value = (now.find(one => lane && one.id.startsWith(lane)) ?? now[0])?.id ?? null;
    }
    function move(step, onward = false) { forward.value = onward; beat.value = Math.max(0, Math.min(step, last.value)); choose(); }
    function goTo(step) { if (!plan.value) return; stop(); move(step, step === beat.value + 1); }
    function play() {
      if (!plan.value) return;
      if (beat.value >= last.value) beat.value = -1;
      playing.value = true;
      const tick = () => {
        move(beat.value + 1, true);
        if (beat.value < last.value) timer = setTimeout(tick, PACE / speed.value);
        else playing.value = false;
      };
      clearTimeout(timer);
      tick();
    }
    const toggle = () => { if (playing.value) stop(); else play(); };
    function select(id) {
      const waiting = pending.value.findIndex(one => one.visits.includes(id));
      if (waiting >= 0) asked.value = waiting;
      selected.value = id;
      const step = plan.value.beatOf(id);
      if (step !== beat.value && !(waiting >= 0 && beat.value === last.value)) { stop(); forward.value = false; beat.value = step; }
    }
    function ask(index) { asked.value = index; selected.value = pending.value[index].visits[0]; clearFault(); }
    const clearFault = () => { fault.value = {at: '', message: '', refused: false}; };

    // Traces a run and shows it. Nothing of the run on screen changes unless the server takes it.
    async function run(at, nextInput, nextAnswers, {step} = {}) {
      if (busy.value) return false;
      const {signal} = controller;
      busy.value = true; clearFault();
      try {
        const reply = await props.reader.trace(flow, nextInput, grouped(nextAnswers), signal);
        if (signal.aborted) return false;
        if (reply.graph !== outline.value.graph) { stop(); changed.value = true; return false; }
        const before = at === 'input' ? null : trace.value, change = firstChange(before, reply);
        stop();
        input.value = nextInput; answers.value = nextAnswers; trace.value = reply;
        editing.value = false; asked.value = 0; selected.value = null; notice.value = '';
        if (step != null) { move(step); return true; }
        if (before && change?.redrawn) notice.value = 'That answer changed an earlier step, so you are back at it.';
        beat.value = change ? plan.value.beatOf(change.id) - 1 : last.value - 1;
        if (before && change?.redrawn) move(beat.value + 1);
        else play();
        return true;
      } catch (error) {
        if (!signal.aborted) fault.value = {at, message: error.message, refused: error.status === 400};
        return false;
      } finally {
        if (!signal.aborted) busy.value = false;
      }
    }

    // Leaving a field may show or hide its message, which would move a button from under the pointer as it is pressed.
    const steady = event => { if (event.target.closest('button')) event.preventDefault(); };
    const focusWrong = async () => { await nextTick(); sideRoot.value?.querySelector('[aria-invalid=true]')?.focus(); };
    async function begin() {
      const {ok, value} = readDraft(start.value.in, draft.value);
      if (!ok) return focusWrong();
      if (await run('input', value, [])) { drafts.clear(); root.value?.focus({preventScroll: true}); }
    }
    async function answer() {
      const one = question.value, {schema, draft: typed, example} = form.value, {ok, value} = readDraft(schema, typed);
      if (!ok) return focusWrong();
      const from = example && same(value, readDraft(schema, draftOf(schema, example)).value) ? 'example' : 'person';
      if (await run('answer', input.value, withAnswer(answers.value, one, value, from))) {
        drafts.delete(stringify([one.key, one.in]));
        root.value?.focus({preventScroll: true});
      }
    }
    const takeBack = gone => run('answers', input.value, answers.value.filter(one => one !== gone));
    function offer(example) { form.value.draft = draftOf(form.value.schema, example); form.value.example = example; clearFault(); }
    function fill(event) {
      const example = start.value.examples[event.target.value];
      if (example) draft.value = draftOf(start.value.in, example.in);
      event.target.value = '';
    }
    function edit() { stop(); clearFault(); draft.value = draftOf(start.value.in, input.value); editing.value = true; }
    function keep() { clearFault(); editing.value = false; }
    function reset(held) {
      stop(); clearFault(); drafts.clear();
      trace.value = null; answers.value = []; input.value = held; beat.value = -1; selected.value = null; editing.value = true;
      draft.value = draftOf(start.value.in, held);
    }
    function clear() { kept.clear(); notice.value = ''; reset(undefined); }

    async function load(held) {
      controller.abort();
      controller = new AbortController();
      const {signal} = controller;
      stop(); busy.value = false; failure.value = ''; changed.value = false; notice.value = '';
      outline.value = null; trace.value = null;
      try {
        const drawn = await props.reader.outline(flow, signal);
        if (signal.aborted) return;
        outline.value = drawn;
        props.reader.verdict(flow, signal).then(found => { if (!signal.aborted) verdict.value = found; }, () => {});
        const saved = kept.load();
        if (held !== undefined || !saved) { kept.clear(); return reset(held); }
        reset(saved.input);
        if (saved.graph !== drawn.graph) { kept.clear(); notice.value = CHANGED + ' What you gave it is filled in.'; return; }
        await run('input', saved.input, saved.answers, {step: saved.beat});
      } catch (error) {
        if (!signal.aborted) failure.value = error.message;
      }
    }
    // A run made on the old flow is started again on the new one, with the same input.
    const again = () => load(editing.value ? input.value ?? null : input.value);

    watch([trace, beat], () => {
      if (trace.value && beat.value >= 0) kept.save({graph: trace.value.graph, input: input.value, answers: answers.value, beat: beat.value});
    });
    function keys(event) {
      if (event.metaKey || event.ctrlKey || event.altKey || !plan.value || document.querySelector('dialog[open]')) return;
      const tag = event.target.tagName;
      if (['INPUT', 'SELECT', 'TEXTAREA'].includes(tag)) return;
      if (event.key === 'ArrowRight') goTo(beat.value + 1);
      else if (event.key === 'ArrowLeft') goTo(beat.value - 1);
      else if (event.key === ' ' && !['BUTTON', 'A', 'SUMMARY'].includes(tag)) toggle();
      else return;
      event.preventDefault();
    }
    onMounted(() => { addEventListener('keydown', keys); load(); });
    onBeforeUnmount(() => { stop(); controller.abort(); removeEventListener('keydown', keys); });

    return { outline, trace, plan, verdict, failure, input, draft, beat, last, selected, editing, forward, playing, speed, busy, changed, notice, fault, CHANGED,
      root, sideRoot, start, drawing, pending, question, visits, visit, marks, outcome, form, askedSchema, said, brief,
      goTo, toggle, select, ask, steady, begin, answer, takeBack, offer, fill, edit, keep, clear, again, load };
  },
  template: `
    <div class="player">
      <header class="player-head">
        <div class="breadcrumb"><a :href="home">{{ namespace }}</a><i aria-hidden="true" class="ph ph-caret-right"></i><a :href="back">{{ name }}</a><i aria-hidden="true" class="ph ph-caret-right"></i><span>Play</span></div>
        <h1>{{ name }}</h1><span v-if="verdict" class="verdict" :class="{doubt:verdict!=='sound'}">{{ verdict }}</span>
      </header>
      <p v-if="changed" class="player-note" role="status"><span>{{ CHANGED }}</span> <button type="button" class="quiet" @click="again">Start again</button></p>
      <p v-else-if="notice" class="player-note" role="status">{{ notice }}</p>
      <div v-if="failure" class="state" role="alert"><p>This flow can't be played. {{ failure }}</p><button type="button" class="quiet" @click="load()">Try again</button></div>
      <p v-else-if="!outline" class="state" role="status">Reading the flow…</p>
      <div v-else class="player-work">
        <section ref="sideRoot" class="player-side" aria-label="What you tell the flow">
          <form v-if="editing" class="card" novalidate @mousedown="steady" @submit.prevent="begin">
            <p class="eyebrow">You give</p><h2>What goes in</h2>
            <select v-if="start.examples.length" class="examples" aria-label="Fill in from an example" @change="fill"><option value="">Fill in from an example…</option><option v-for="(example,i) in start.examples" :key="i" :value="i">{{ i+1 }}: gives {{ brief(example.out,46) }}</option></select>
            <SchemaField v-if="draft" :schema="start.in" :draft="draft" label="Input" top></SchemaField>
            <div class="card-actions"><button class="primary" :disabled="busy">{{ busy ? 'Running…' : 'Run it' }}</button><button v-if="trace" type="button" class="link" @click="keep">Keep the run</button></div>
            <p v-if="fault.at==='input'" class="fault" role="alert">{{ fault.message }}</p>
          </form>
          <div v-else class="card">
            <div class="card-top"><p class="eyebrow">You gave</p><span><button type="button" class="link" @click="edit">Change it</button> <button type="button" class="link" @click="clear">Clear</button></span></div>
            <FlowValue :value="input" :schema="start.in"></FlowValue>
          </div>
          <form v-if="question && form" class="card asking" novalidate @mousedown="steady" @submit.prevent="answer">
            <p class="eyebrow">{{ pending.length>1 ? 'The flow asks '+pending.length+' things, in any order' : 'The flow asks' }}</p>
            <div v-if="pending.length>1" class="choices" role="group" aria-label="Questions"><button v-for="(one,i) in pending" :key="i" type="button" :aria-pressed="one===question" @click="ask(i)">{{ one.interface || one.node }}<small v-if="one.visits[0].includes('#')"> {{ brief(one.in,18) }}</small></button></div>
            <h2>{{ question.interface ? 'What does '+question.interface+' give?' : 'What does '+question.node+' say?' }}</h2>
            <div class="nested"><FlowValue :value="question.in" :schema="askedSchema"></FlowValue></div>
            <p v-if="question.for" class="faint">{{ question.for.join(', ') }} has an answer that can't be judged without this.</p>
            <p v-if="question.given!==undefined" class="faint">You answered this. It waits for a call.</p>
            <button v-for="(example,i) in question.examples || []" :key="i" type="button" class="example" @click="offer(example)">Fill in the example: <b>{{ brief(example) }}</b></button>
            <SchemaField :schema="form.schema" :draft="form.draft" label="Answer" top></SchemaField>
            <div class="card-actions"><button class="primary" :disabled="busy">{{ busy ? 'Running…' : 'Answer' }}</button></div>
            <p v-if="fault.at==='answer'" class="fault" role="alert">{{ fault.message }}<template v-if="fault.refused && said.length"> If an earlier answer is what's wrong, take that one back.</template></p>
          </form>
          <div v-if="said.length && !editing" class="card">
            <p class="eyebrow">You answered</p>
            <ul class="said"><li v-for="(one,i) in said" :key="i"><b>{{ one.name }}</b><button type="button" class="link" :disabled="busy" @click="takeBack(one.answer)">Take back<span class="sr"> the answer for {{ one.name }}</span></button>
              <span>{{ one.text }}</span><small>{{ one.answer.from==='example' ? 'from an example' : 'typed by you' }}</small><small v-if="one.unused" class="gone">not reached in this run</small></li></ul>
            <p v-if="fault.at==='answers'" class="fault" role="alert">{{ fault.message }}</p>
          </div>
        </section>
        <section ref="root" tabindex="-1" class="player-main" aria-label="What the flow does">
          <FlowStage :drawing="drawing" :beat="beat" :forward="forward" :selected="selected" :name="name" @select="select">
            <p class="outcome" :class="{waiting:pending.length, quietly:!outcome}" role="status">{{ outcome }}</p>
          </FlowStage>
          <div class="transport">
            <button type="button" aria-label="First step" title="First step" :disabled="!plan || beat<=0" @click="goTo(0)"><i aria-hidden="true" class="ph ph-skip-back"></i></button>
            <button type="button" aria-label="Back" title="Back (left arrow)" :disabled="!plan || beat<=0" @click="goTo(beat-1)"><i aria-hidden="true" class="ph ph-caret-left"></i></button>
            <button type="button" class="play" :aria-label="playing ? 'Pause' : 'Play'" :title="playing ? 'Pause (space)' : 'Play (space)'" :disabled="!plan" @click="toggle"><i aria-hidden="true" class="ph" :class="playing ? 'ph-pause' : 'ph-play'"></i></button>
            <button type="button" aria-label="Forward" title="Forward (right arrow)" :disabled="!plan || beat>=last" @click="goTo(beat+1)"><i aria-hidden="true" class="ph ph-caret-right"></i></button>
            <button type="button" aria-label="Last step" title="Last step" :disabled="!plan || beat>=last" @click="goTo(last)"><i aria-hidden="true" class="ph ph-skip-forward"></i></button>
            <div v-if="marks.length" class="track"><button v-for="mark in marks" :key="mark.step" type="button" :class="{past:mark.step<beat, now:mark.step===beat, asks:mark.asks}" :aria-current="mark.step===beat ? 'step' : null" :aria-label="'Step '+(mark.step+1)+': '+mark.names" :title="mark.names" @click="goTo(mark.step)"></button></div>
            <input v-else-if="plan" type="range" class="track" aria-label="Step" min="0" :max="last" :value="beat" @input="goTo(Number($event.target.value))">
            <span v-else class="track"></span>
            <span v-if="plan" class="count">step {{ beat+1 }} of {{ last+1 }}</span>
            <select v-model.number="speed" aria-label="Speed"><option :value="0.5">Slow</option><option :value="1">Normal</option><option :value="2.5">Fast</option></select>
          </div>
          <div class="step" tabindex="0" role="group" aria-label="This step">
            <FlowStep v-if="visit" :outline="outline" :trace="trace" :plan="plan" :beat="beat" :visits="visits" :visit="visit" @select="select"></FlowStep>
            <p v-else class="faint">Fill in what goes in, and run it. Each step shows here: what the node was given, what it gave, and why the flow went where it did.</p>
          </div>
        </section>
      </div>
    </div>`,
};
