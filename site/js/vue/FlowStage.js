import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { cameraFor, pathOf } from '../flow/layout.js';

const NS = 'http://www.w3.org/2000/svg';
const MOVE = 420, FLIGHT = 520;
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const kinds = {function: 'computes', effect: 'asks outside', relation: 'asks outside', handoff: 'hands off', flow: 'runs a flow'};

function svg(tag, attributes = {}, ...children) {
  const element = document.createElementNS(NS, tag);
  for (const [name, value] of Object.entries(attributes)) if (value != null && value !== false) element.setAttribute(name, value);
  element.append(...children.filter(Boolean));
  return element;
}
const words = (x, y, content, attributes) => svg('text', {x, y, ...attributes}, document.createTextNode(content));
const middle = (item, y, content, attributes) => words(item.w / 2, y, content, {'text-anchor': 'middle', ...attributes});
const fitted = (name, width) => name.length * 7.6 > width - 20 ? name.slice(0, Math.floor((width - 28) / 7.6)) + '…' : name;

function saying(item, calling) {
  const {node, last} = item;
  if (item.via) return item.state === 'seen' ? `ran ${item.count} ${item.count === 1 ? 'time' : 'times'}` : 'a flow, for each';
  if (!last) return kinds[node.kind] ?? node.kind;
  const tag = last.out?.tag;
  const said = item.waiting ? (calling?.has(last.id) ? 'waits for a reply' : 'needs an answer') : node.kind === 'handoff' ? 'handed off' : !last.out ? 'running' :
    node.gathers && tag === 'Wait' ? 'waiting' : (tag ?? 'done') + (!last.edge && node.ends?.includes(tag) ? ' ■ ended' : '');
  return item.visits.length > 1 ? `${said} · visit ${item.visits.length}` : said;
}

// Draws a layout, moves from the last one to it, and lets a person drag it about and pick a visit.
export default {
  props: { drawing: { type: Object, required: true }, beat: { type: Number, required: true }, forward: Boolean, selected: String, name: String, calling: Set },
  emits: ['select'],
  setup(props, { emit }) {
    const stage = ref(null), scene = ref(null), whole = ref(false);
    let places = new Map(), camera = {x: 0, y: 0, k: 1}, pan = {x: 0, y: 0}, frame = 0, grab = null, dragged = false, observer;

    const point = () => scene.value?.setAttribute('transform', `translate(${camera.x + pan.x},${camera.y + pan.y}) scale(${camera.k})`);

    function show(moved) {
      if (!scene.value) return;
      const {drawing} = props, {width, height} = stage.value.getBoundingClientRect();
      const old = places, from = {...camera}, to = cameraFor(drawing, {width, height}, {whole: whole.value});
      const still = calm.matches || !old.size, started = performance.now();
      if (moved) pan = {x: 0, y: 0};
      cancelAnimationFrame(frame);
      const draw = now => {
        const part = still ? 1 : Math.min(1, Math.max(0, now - started) / MOVE), eased = 1 - (1 - part) ** 3;
        const mix = (a, b) => a + (b - a) * eased;
        places = new Map(drawing.items.map(item => {
          const was = old.get(item.id), host = !was && item.host ? old.get(item.host) : null;
          if (was) return [item.id, {x: mix(was.x, item.x), y: mix(was.y, item.y), w: mix(was.w, item.w), h: mix(was.h, item.h)}];
          // What is inside a flow that opens comes out from its middle.
          if (host) return [item.id, {x: mix(host.x + (host.w - item.w) / 2, item.x), y: mix(host.y + (host.h - item.h) / 2, item.y), w: item.w, h: item.h}];
          return [item.id, {x: item.x, y: item.y, w: item.w, h: item.h}];
        }));
        camera = {x: mix(from.x, to.x), y: mix(from.y, to.y), k: mix(from.k, to.k)};
        paint(drawing, id => old.size && !old.has(id) ? Math.max(0, (eased - .75) / .25) : 1, still ? 1 : Math.max(0, (eased - .75) / .25));
        if (part < 1) frame = requestAnimationFrame(draw);
        else if (moved && props.forward && !calm.matches) fly(drawing.links.filter(link => link.hot));
      };
      draw(started);
    }

    function paint(drawing, shown, late) {
      const parts = [], add = (...made) => parts.push(...made.filter(Boolean));
      for (const box of drawing.frames) {
        const at = places.get(box.id);
        add(svg('g', {class: 'frame', opacity: shown(box.id)}, svg('rect', {x: at.x, y: at.y, width: at.w, height: at.h, rx: 12}),
          words(at.x + 14, at.y + 20, box.each ? `${box.title}, once for each` : `inside ${box.title}`),
          box.more > 0 && words(at.x + 14, at.y + at.h - 9, `and ${box.more} more`)));
        if (box.each) for (const [i, lane] of box.lanes.entries()) add(
          i > 0 && svg('line', {class: 'lane', x1: box.x + 12, x2: box.x + box.w - 12, y1: lane.y - 10, y2: lane.y - 10, opacity: late}),
          svg('g', {class: 'frame', opacity: late}, words(box.x + 9, lane.y + 18, String(lane.number))));
      }
      for (const link of drawing.links) {
        const look = (link.hot ? ' hot' : link.taken ? ' taken' : '') + (link.refused ? ' refused' : '');
        const opacity = Math.min(shown(link.from), shown(link.to));
        const path = svg('path', {class: 'edge' + look, d: pathOf(link, places), 'data-link': link.id, opacity,
          'marker-end': `url(#flow-${link.hot ? 'hot' : link.taken ? 'taken' : 'edge'})`});
        const long = !link.back && link.bends.length > 0, spot = path.getPointAtLength(path.getTotalLength() * (long ? .12 : .5));
        add(path, words(spot.x + (long ? 22 : 0), spot.y - 7 + link.bow * .16, (link.refused ? '✗ ' : '') + link.label, {class: 'edge-label' + look, opacity}));
      }
      for (const item of drawing.items) if (!item.bend) {
        const at = places.get(item.id), kind = item.via ? 'flow' : item.node.kind, round = kind === 'handoff' ? 25 : 9;
        const box = {width: item.w, height: item.h, rx: round}, name = item.via?.via ?? item.node.name;
        const drawn = svg('g', {class: `node ${kind} ${item.state}` + (item.waiting ? ' waiting' : '') + (item.last && !item.via && item.last.id === props.selected ? ' selected' : ''),
          transform: `translate(${at.x},${at.y})`, opacity: shown(item.id) < 1 ? shown(item.id) : null, 'data-node': name},
        svg('title', {}, document.createTextNode(name)), item.state === 'now' && svg('rect', {class: 'halo', ...box}), svg('rect', {class: 'box', ...box}),
        kind === 'handoff' && svg('rect', {class: 'inside', x: 4, y: 4, width: item.w - 8, height: item.h - 8, rx: 21}),
        kind === 'flow' && svg('path', {class: 'stack', d: `M${item.w - 22},10 h12 v9 h-12 z M${item.w - 18},7 h12 v9`}),
        middle(item, 21, fitted(name, item.w)), middle(item, 38, saying(item, props.calling), {class: 'saying'}));
        if (item.last) drawn.addEventListener('click', () => { if (!dragged) emit('select', item.last.id); });
        add(drawn);
      }
      scene.value.replaceChildren(...parts);
      point();
    }

    // The value on its way along each edge that was just taken.
    function fly(links) {
      const tokens = links.map(link => {
        const path = [...scene.value.querySelectorAll('path.edge')].find(one => one.dataset.link === link.id);
        const token = svg('g', {class: 'token'}, svg('circle', {r: 6}), link.token && link.token !== 'all' && words(0, -11, link.token, {'text-anchor': 'middle'}));
        scene.value.append(token);
        return {path, token, length: path.getTotalLength()};
      });
      const started = performance.now();
      const step = now => {
        const part = Math.min(1, Math.max(0, now - started) / FLIGHT), eased = part < .5 ? 2 * part * part : 1 - (2 - 2 * part) ** 2 / 2;
        for (const {path, token, length} of tokens) {
          const {x, y} = path.getPointAtLength(length * eased);
          token.setAttribute('transform', `translate(${x},${y})`);
          if (part === 1) token.remove();
        }
        if (part < 1) frame = requestAnimationFrame(step);
      };
      if (tokens.length) step(started);
    }

    function press(event) {
      dragged = false;
      grab = {x: event.clientX - pan.x, y: event.clientY - pan.y, fromX: event.clientX, fromY: event.clientY};
    }
    function drag(event) {
      if (!grab) return;
      if (Math.hypot(event.clientX - grab.fromX, event.clientY - grab.fromY) > 5) dragged = true;
      if (dragged) { pan = {x: event.clientX - grab.x, y: event.clientY - grab.y}; point(); }
    }
    const drop = () => { grab = null; };

    let beat = props.beat;
    watch(() => [props.drawing, props.calling], () => { const moved = props.beat !== beat; beat = props.beat; show(moved); }, {flush: 'post'});
    watch(whole, () => { pan = {x: 0, y: 0}; show(false); });
    onMounted(() => {
      addEventListener('pointermove', drag); addEventListener('pointerup', drop); addEventListener('pointercancel', drop);
      let size = '';
      observer = new ResizeObserver(([entry]) => {
        const now = entry.contentRect.width + 'x' + entry.contentRect.height;
        if (now !== size) { size = now; show(false); }
      });
      observer.observe(stage.value);
    });
    onBeforeUnmount(() => {
      cancelAnimationFrame(frame); observer?.disconnect();
      removeEventListener('pointermove', drag); removeEventListener('pointerup', drop); removeEventListener('pointercancel', drop);
    });
    return { stage, scene, whole, press };
  },
  template: `
    <div class="stage" ref="stage" @pointerdown="press">
      <svg role="img" :aria-label="'The graph of '+name">
        <defs><marker v-for="look in ['edge','taken','hot']" :key="look" :id="'flow-'+look" :class="'point '+look" viewBox="0 0 10 10" refX="6" refY="5" markerWidth="9" markerHeight="9" markerUnits="userSpaceOnUse" orient="auto"><path d="M0 0L10 5L0 10z"/></marker></defs>
        <g ref="scene"></g>
      </svg>
      <button type="button" class="quiet view" @pointerdown.stop @click="whole=!whole">{{ whole ? 'Follow the run' : 'Whole flow' }}</button>
      <slot></slot>
    </div>`,
};
