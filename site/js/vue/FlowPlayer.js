import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from 'vue';
import { callFor, ready, said as saidOf, wiring } from '../flow/calls.js';
import { draftOf, readDraft, typedSoFar } from '../flow/form.js';
import { same, stringify } from '../flow/json.js';
import { findFlow, layout } from '../flow/layout.js';
import { firstChange, grouped, store, unused, withAnswer } from '../flow/run.js';
import { schedule } from '../flow/schedule.js';
import { useCalls } from './flowCalls.js';
import FlowCall from './FlowCall.js';
import SchemaField from './FlowForm.js';
import FlowStage from './FlowStage.js';
import FlowStep from './FlowStep.js';
import FlowValue, { brief } from './FlowValue.js';

const PACE = 1500, MARKS = 60, PILLS = 8;
const CHANGED = 'This flow has changed since you ran it.';
const localStore = () => { try { return localStorage; } catch { return undefined; } };

// Watches a stored Flow run. Lean runs it: each answer asks the server for the whole trace again, and moving through the
// steps asks for nothing.
export default {
  components: { FlowCall, SchemaField, FlowStage, FlowStep, FlowValue },
  props: { reader: { type: Object, required: true }, namespace: { type: String, required: true }, name: { type: String, required: true }, back: String, home: String },
  setup(props) {
    const flow = {apiVersion: 'flow.chthonios.org/v1', kind: 'Flow', namespace: props.namespace, name: props.name};
    const kept = store(localStore(), props.reader.base, flow);
    const wired = wiring(localStore(), props.reader.base, flow), wires = reactive({});
    const outline = shallowRef(null), trace = shallowRef(null), verdict = ref(null), failure = ref('');
    const input = shallowRef(undefined), answers = shallowRef([]), draft = ref(null);
    const beat = ref(-1), selected = ref(null), asked = ref(0), editing = ref(true), forward = ref(false);
    const playing = ref(false), speed = ref(1), busy = ref(false), quiet = ref(false), changed = ref(false), notice = ref('');
    const fault = ref({at: '', message: '', refused: false}), unrestored = shallowRef(null), root = ref(null), sideRoot = ref(null);
    const drafts = new Map();
    let controller = new AbortController(), request = null, timer;
    // Whether the run is kept.
    const save = () => Boolean(trace.value) && beat.value >= 0 && kept.save({graph: trace.value.graph, input: input.value, answers: answers.value, beat: beat.value, calls: calls.value});
    const { calls, producers, unkept, send, forget, settle, overtake, restore: restoreCalls, findProducers } = useCalls(props.reader, props.namespace, save);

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
    // A gather may go on without every answer, so a run can be over with a question still open.
    const paused = computed(() => pending.value.length > 0 && Boolean(trace.value.rest.unanswered || trace.value.rest.waiting));
    const outcome = computed(() => {
      if (!plan.value || editing.value || beat.value < last.value) return '';
      const count = pending.value.length;
      if (paused.value) return `Paused: ${count === 1 ? 'one answer is' : count + ' answers are'} needed`;
      const open = count ? `. ${count === 1 ? 'One answer' : count + ' answers'} could still change this` : '';
      return resting(trace.value.rest) + open;
    });
    function resting(rest) {
      if (rest.handedOff) return `Handed off to ${rest.handedOff}`;
      if (rest.ended) return `Ended at ${rest.ended}: ${rest.case}`;
      if (rest.waiting) return `${rest.waiting} waits for what was handed off`;
      if (rest.noEdge) return `Stopped at ${rest.noEdge}: no single edge fits`;
      if (rest.broken) return `Stopped at ${rest.broken}: a promise was broken`;
      return rest.outOfFuel ? 'Stopped: the run was too long' : 'At rest';
    }

    // Each question keeps what is typed for it while a person looks at another.
    const form = computed(() => {
      const one = question.value;
      if (!one) return null;
      const key = stringify([one.key, one.in]), schema = one.answer ?? {};
      if (!drafts.has(key)) {
        const draft = draftOf(schema, one.given);
        drafts.set(key, reactive({schema, draft, example: null, blank: stringify(typedSoFar(schema, draft))}));
      }
      return drafts.get(key);
    });
    // A person has begun an answer to this question.
    function begun(one) {
      const held = drafts.get(stringify([one.key, one.in]));
      return Boolean(held) && stringify(typedSoFar(held.schema, held.draft)) !== held.blank;
    }
    const call = computed(() => question.value && callFor(calls.value, question.value) || null);
    // The Producer chosen for a node, now or before.
    const chosen = computed(() => question.value ? wires[question.value.key] ?? wired.get(question.value.key) ?? '' : '');
    function wire(name) { wires[question.value.key] = name; wired.set(question.value.key, name); }
    const elsewhere = computed(() => calls.value.filter(one => one !== call.value).map(one => ({call: one, name: one.node, text: brief(one.in, 40), says: saidOf(one),
      open: Boolean(callFor(pending.value, one))})));
    const calling = computed(() => new Set(calls.value.filter(one => ['sent', 'waiting'].includes(one.state)).flatMap(one => callFor(pending.value, one)?.visits ?? [])));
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
    // Drops the reply to a request that is on its way.
    function cancel() { request?.abort(); request = null; busy.value = quiet.value = false; }
    const clearFault = () => { fault.value = {at: '', message: '', refused: false}; };

    // Traces a run and shows it. Nothing of the run on screen changes unless the server takes it.
    // stay keeps the question on screen, when a reply to another one came while a person was at it. failed takes the
    // reason in place of the form.
    async function run(at, nextInput, nextAnswers, {step, answered, stay, failed} = {}) {
      if (busy.value) return false;
      request = new AbortController();
      const {signal} = request;
      busy.value = true; quiet.value = Boolean(stay);
      if (!failed) clearFault();
      try {
        const reply = await props.reader.trace(flow, nextInput, grouped(nextAnswers), signal);
        if (signal.aborted) return false;
        if (reply.graph !== outline.value.graph) { stop(); changed.value = true; return false; }
        const before = at === 'input' ? null : trace.value, change = firstChange(before, reply);
        // After an answer comes the question that followed it, when it is still open.
        const queue = stay ? [stay] : answered ? [...pending.value.slice(asked.value + 1), ...pending.value.slice(0, asked.value)] : [];
        const next = queue.map(one => reply.pending.findIndex(other => other.key === one.key && same(other.in, one.in))).find(index => index >= 0);
        stop();
        if (at === 'input') drafts.clear();
        else if (answered) drafts.delete(answered);
        input.value = nextInput; answers.value = nextAnswers; trace.value = reply; unrestored.value = null;
        editing.value = false; asked.value = next ?? 0; selected.value = null; notice.value = '';
        if (step != null) { move(step); return true; }
        if (stay) {
          if (change?.redrawn) notice.value = 'A reply changed an earlier step.';
          move(last.value);
          return true;
        }
        if (before && change?.redrawn) notice.value = 'That answer changed an earlier step, so you are back at it.';
        if (before && change?.redrawn) {
          move(plan.value.beatOf(change.redrawn));
          selected.value = change.redrawn;
          return true;
        }
        beat.value = change ? plan.value.beatOf(change.id) - 1 : last.value - 1;
        play();
        return true;
      } catch (error) {
        const {message} = error, refused = error.status === 400;
        if (signal.aborted) return false;
        if (failed) failed(message, refused); else fault.value = {at, message, refused};
        return false;
      } finally {
        if (!signal.aborted) busy.value = quiet.value = false;
      }
    }

    // Leaving a field may show or hide its message, which would move a button from under the pointer as it is pressed.
    const steady = event => { if (event.target.closest('button')) event.preventDefault(); };
    async function focusWrong() {
      await nextTick();
      sideRoot.value?.querySelector('.field-error')?.closest('.field').querySelector('input, select, textarea, button')?.focus();
    }
    // A form can't be typed into while its request is on its way. When it is refused, a person is put back where they were.
    async function submit(...made) {
      const focus = document.activeElement;
      if (await run(...made)) { root.value?.focus(); return; }
      await nextTick();
      if (focus?.isConnected && document.activeElement === document.body) focus.focus();
    }
    async function begin() {
      const {ok, value} = readDraft(start.value.in, draft.value);
      if (!ok) return focusWrong();
      await submit('input', value, []);
    }
    async function answer() {
      const one = question.value, {schema, draft: typed, example} = form.value, {ok, value} = readDraft(schema, typed);
      if (!ok) return focusWrong();
      const from = example && same(value, readDraft(schema, draftOf(schema, example)).value) ? 'example' : 'person';
      overtake(one);
      await submit('answer', input.value, withAnswer(answers.value, one, value, from), {answered: stringify([one.key, one.in])});
    }
    // Answers a question with a call's reply. The server judges it as it does a typed answer.
    async function take(reply) {
      const one = callFor(pending.value, reply), shown = question.value;
      if (!one) return;
      const {why, ...clean} = reply;
      settle(reply.id, () => ({...clean, auto: false}));
      const stay = shown && shown !== one ? shown : null;
      const next = withAnswer(answers.value, one, reply.out, 'call', {producer: reply.producer, call: reply.id}), focus = document.activeElement;
      let told = false;
      const failed = (message, refused) => {
        told = true;
        settle(reply.id, () => refused ? {...clean, state: 'failed', why: 'its reply was refused. ' + message} : {...clean, auto: false, why: message});
      };
      if (await run('call', input.value, next, {answered: stringify([one.key, one.in]), stay, failed})) {
        if (!stay) clearFault();
        calls.value = calls.value.filter(other => other.id !== reply.id);
        save();
        if (!stay && focus && !focus.isConnected) root.value?.focus();
        return;
      }
      // The run was dropped or never began, so the reply still waits for its turn.
      if (!told) settle(reply.id, () => reply);
    }
    // Replies are taken one at a time, and only while a person is where the flow waits.
    const next = computed(() => !busy.value && !playing.value && !editing.value && !changed.value && !unrestored.value && plan.value && beat.value === last.value ?
      ready(calls.value, pending.value, begun) : undefined);
    watch(next, reply => { if (reply) take(reply); });

    const takeBack = gone => run('answers', input.value, answers.value.filter(one => one !== gone));
    function offer(example) { form.value.draft = draftOf(form.value.schema, example); form.value.example = example; clearFault(); }
    function fill(event) {
      const example = start.value.examples[event.target.value];
      if (example) draft.value = draftOf(start.value.in, example.in);
      event.target.value = '';
    }
    function edit() { cancel(); stop(); clearFault(); draft.value = draftOf(start.value.in, input.value); editing.value = true; }
    function keep() { clearFault(); editing.value = false; }
    function reset(held) {
      cancel(); stop(); unrestored.value = null; clearFault(); drafts.clear();
      trace.value = null; answers.value = []; input.value = held; beat.value = -1; selected.value = null; editing.value = true;
      draft.value = draftOf(start.value.in, held);
    }
    function clear() { kept.clear(); notice.value = ''; restoreCalls(); reset(undefined); }

    async function load(held) {
      controller.abort(); cancel();
      controller = new AbortController();
      const {signal} = controller;
      const before = start.value?.in;
      stop(); failure.value = ''; changed.value = false; notice.value = '';
      outline.value = null; trace.value = null; restoreCalls();
      try {
        const drawn = await props.reader.outline(flow, signal);
        if (signal.aborted) return;
        outline.value = drawn;
        findProducers(signal);
        props.reader.verdict(flow, signal).then(found => { if (!signal.aborted) verdict.value = found; }, () => {});
        // The saved run stays until another takes its place, so nothing is lost by a reload in between.
        if (held) {
          restoreCalls(held.calls);
          const typed = held.draft ? typedSoFar(before, held.draft) : held.input;
          reset(held.input);
          draft.value = draftOf(start.value.in, typed);
          return;
        }
        const saved = kept.load();
        reset(saved?.input);
        if (!saved) return;
        // A call may have acted, whatever has become of the flow.
        if (saved.graph !== drawn.graph) { restoreCalls(saved.calls); notice.value = CHANGED + ' What you gave it is filled in.'; return; }
        await restore(saved);
      } catch (error) {
        if (!signal.aborted) failure.value = error.message;
      }
    }
    async function restore(saved) {
      unrestored.value = saved;
      if (await run('restore', saved.input, saved.answers, {step: saved.beat})) { restoreCalls(saved.calls); save(); }
    }
    function abandon() { const {input: held} = unrestored.value; kept.clear(); reset(held); }
    // A run made on the old flow is started again on the new one, with the same input or what was being typed.
    const again = () => load({input: input.value, draft: editing.value ? draft.value : null, calls: calls.value});

    watch([trace, beat], save);
    function keys(event) {
      if (event.metaKey || event.ctrlKey || event.altKey || !plan.value || document.querySelector('dialog[open]')) return;
      const tag = event.target.tagName;
      if (['INPUT', 'SELECT', 'TEXTAREA'].includes(tag)) return;
      if (event.key === 'ArrowRight') goTo(beat.value + 1);
      else if (event.key === 'ArrowLeft') goTo(beat.value - 1);
      else if (event.key === ' ' && !['BUTTON', 'A', 'SUMMARY'].includes(tag) && !event.target.closest('.step')) toggle();
      else return;
      event.preventDefault();
    }
    onMounted(() => { addEventListener('keydown', keys); load(); });
    onBeforeUnmount(() => { stop(); cancel(); controller.abort(); removeEventListener('keydown', keys); });

    return { outline, trace, plan, verdict, failure, input, draft, beat, last, selected, editing, forward, playing, speed, busy, changed, notice, fault, CHANGED,
      root, sideRoot, start, drawing, pending, question, visits, visit, marks, outcome, form, askedSchema, said, brief,
      goTo, toggle, select, ask, steady, begin, answer, takeBack, offer, fill, edit, keep, clear, again, load, restore, abandon, unrestored, paused, PILLS,
      calls, producers, unkept, call, chosen, wire, send, forget, take, elsewhere, calling, quiet };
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
          <div v-if="unrestored" class="card">
            <p v-if="busy" role="status">Bringing back your last run…</p>
            <div v-else role="alert"><p>Your last run couldn't be brought back.</p><p class="fault">{{ fault.message }}</p></div>
            <div class="card-actions"><button type="button" class="primary" :disabled="busy" @click="restore(unrestored)">Try again</button><button type="button" class="link" @click="abandon">Start afresh</button></div>
          </div>
          <form v-else-if="editing" class="card" novalidate @mousedown="steady" @submit.prevent="begin"><fieldset :disabled="busy">
            <p class="eyebrow">You give</p><h2>What goes in</h2>
            <select v-if="start.examples.length" class="examples" aria-label="Fill in from an example" @change="fill"><option value="">Fill in from an example…</option><option v-for="(example,i) in start.examples" :key="i" :value="i">{{ i+1 }}: gives {{ brief(example.out,46) }}</option></select>
            <SchemaField v-if="draft" :schema="start.in" :draft="draft" label="Input" top></SchemaField>
            <div class="card-actions"><button class="primary" :disabled="busy">{{ busy ? 'Running…' : 'Run it' }}</button><button v-if="trace" type="button" class="link" @click="keep">Keep the run</button></div>
            <p v-if="fault.at==='input'" class="fault" role="alert">{{ fault.message }}</p>
          </fieldset></form>
          <div v-else class="card">
            <div class="card-top"><p class="eyebrow">You gave</p><span><button type="button" class="link" @click="edit">Change it</button> <button type="button" class="link" @click="clear">Clear</button></span></div>
            <FlowValue :value="input" :schema="start.in"></FlowValue>
          </div>
          <form v-if="question && form" class="card asking" novalidate @mousedown="steady" @submit.prevent="answer"><fieldset :disabled="busy && !quiet">
            <p class="eyebrow">{{ pending.length>1 ? 'The flow asks '+pending.length+' things, in any order' : 'The flow asks' }}</p>
            <select v-if="pending.length>PILLS" class="pick" aria-label="Question" :value="pending.indexOf(question)" @change="ask(Number($event.target.value))"><option v-for="(one,i) in pending" :key="i" :value="i">{{ one.interface || one.node }}: {{ brief(one.in,40) }}</option></select>
            <div v-else-if="pending.length>1" class="choices" role="group" aria-label="Questions"><button v-for="(one,i) in pending" :key="i" type="button" :aria-pressed="one===question" @click="ask(i)">{{ one.interface || one.node }}<small v-if="one.visits[0].includes('#')"> {{ brief(one.in,18) }}</small></button></div>
            <h2>{{ question.interface ? 'What does '+question.interface+' give?' : 'What does '+question.node+' say?' }}</h2>
            <div class="nested"><FlowValue :value="question.in" :schema="askedSchema"></FlowValue></div>
            <p v-if="question.for" class="faint">{{ question.for.join(', ') }} has an answer that can't be judged without this.</p>
            <p v-if="question.given!==undefined" class="faint">You answered this. It waits for a call.</p>
            <button v-for="(example,i) in question.examples || []" :key="i" type="button" class="example" @click="offer(example)">Fill in the example: <b>{{ brief(example) }}</b></button>
            <FlowCall v-if="producers.length || call" :producers="producers" :chosen="chosen" :call="call" :busy="busy" :unkept="unkept" :name="question.interface || question.node" @choose="wire" @send="send(question, $event)" @use="take(call)" @drop="forget(call)"></FlowCall>
            <SchemaField :schema="form.schema" :draft="form.draft" label="Answer" top></SchemaField>
            <div class="card-actions"><button class="primary" :disabled="busy">{{ busy ? 'Running…' : 'Answer' }}</button></div>
            <p v-if="fault.at==='answer'" class="fault" role="alert">{{ fault.message }}<template v-if="fault.refused && said.length"> If an earlier answer is what's wrong, take that one back.</template></p>
          </fieldset></form>
          <div v-if="elsewhere.length && !unrestored" class="card">
            <p class="eyebrow">You asked</p>
            <ul class="said" aria-live="polite"><li v-for="one in elsewhere" :key="one.call.id"><b>{{ one.name }}</b><button type="button" class="link" @click="forget(one.call)">Forget it<span class="sr">: the call for {{ one.name }}</span></button>
              <span>{{ one.text }}</span><small class="line">{{ one.says }}</small><small v-if="trace && !one.open" class="gone">not asked in this run</small></li></ul>
          </div>
          <div v-if="said.length && !editing" class="card">
            <p class="eyebrow">You answered</p>
            <ul class="said"><li v-for="(one,i) in said" :key="i"><b>{{ one.name }}</b><button type="button" class="link" :disabled="busy" @click="takeBack(one.answer)">Take back<span class="sr"> the answer for {{ one.name }}</span></button>
              <span>{{ one.text }}</span><small :class="{line:one.answer.call}">{{ one.answer.from==='call' ? 'from '+one.answer.producer : one.answer.from==='example' ? 'from an example' : 'typed by you' }} <code v-if="one.answer.call" :title="one.answer.call">{{ one.answer.call.slice(0,13) }}</code></small><small v-if="one.unused" class="gone">not reached in this run</small></li></ul>
            <p v-if="fault.at==='answers'" class="fault" role="alert">{{ fault.message }}</p>
          </div>
        </section>
        <section ref="root" tabindex="-1" class="player-main" aria-label="What the flow does">
          <FlowStage :drawing="drawing" :beat="beat" :forward="forward" :selected="selected" :name="name" :calling="calling" @select="select">
            <p class="outcome" :class="{waiting:paused, quietly:!outcome}" role="status">{{ outcome }}</p>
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
