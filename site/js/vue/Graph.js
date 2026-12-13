import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import cytoscape from 'cytoscape';
import { buildGraph, graphKey } from '../service/graph.js';
import { termText } from '../service/resources.js';

function graphStyle(container) {
  const css = getComputedStyle(container);
  const color = (token, fallback) => css.getPropertyValue(token).trim() || fallback;
  const ink = color('--ink', '#252723');
  const muted = color('--muted', '#5d615e');
  const accent = color('--accent', '#a13e20');
  const teal = color('--teal', '#24736f');
  const surface = color('--surface', '#fffdfa');
  const border = color('--border', '#c4c8bf');
  return [
    { selector: 'node', style: {
      width: 24, height: 24, 'background-color': teal, 'border-width': 2,
      'border-color': surface, label: 'data(label)', color: ink, 'font-size': 12,
      'text-valign': 'bottom', 'text-margin-y': 4, 'text-wrap': 'ellipsis',
      'text-max-width': 165, 'text-outline-width': 2, 'text-outline-color': surface
    } },
    { selector: 'node.concept', style: { shape: 'hexagon' } },
    { selector: 'node.class', style: { shape: 'round-rectangle' } },
    { selector: 'node.property', style: { shape: 'diamond' } },
    { selector: 'node.statement', style: { shape: 'tag', 'background-color': accent } },
    { selector: 'node.literal', style: {
      shape: 'round-rectangle', width: 92, height: 24, 'background-color': surface,
      'border-width': 1, 'border-color': border, 'text-valign': 'center', 'text-margin-y': 0,
      'text-max-width': 83, 'font-size': 11, 'text-outline-width': 0
    } },
    { selector: 'edge', style: {
      width: 1.5, 'line-color': muted, 'target-arrow-shape': 'triangle', 'target-arrow-color': muted,
      'curve-style': 'bezier', label: 'data(label)', color: ink, 'font-size': 10,
      'text-rotation': 'autorotate', 'text-background-color': surface,
      'text-background-padding': 2, 'text-background-opacity': 0.95, 'text-events': 'yes'
    } },
    { selector: 'edge.free', style: { 'line-style': 'dashed' } },
    { selector: '.current', style: { color: accent, 'font-weight': 'bold', 'z-index': 5 } },
    { selector: 'node.current', style: { 'border-width': 3, 'border-color': accent } },
    { selector: 'edge.current', style: { width: 3, 'line-color': accent, 'target-arrow-color': accent } }
  ];
}

export default {
  name: 'ContextGraph',
  props: {
    statements: { type: Array, required: true },
    selected: { type: Object, default: null },
    fullGraph: { type: Boolean, default: false },
    initialFilter: { type: String, default: '' }
  },
  emits: ['open'],
  setup(props, { emit }) {
    const container = ref(null);
    const showLiterals = ref(true);
    const filter = ref(props.initialFilter);
    const indexOpen = ref(false);
    const filteredStatements = computed(() => {
      const query = filter.value.trim().toLowerCase();
      if (!query) return props.statements;
      return props.statements.filter(statement => [
        statement.metadata?.name, termText(statement.spec?.subject), termText(statement.spec?.predicate),
        termText(statement.spec?.object), termText(statement.spec?.context)
      ].filter(Boolean).join(' ').toLowerCase().includes(query));
    });
    const model = computed(() => buildGraph(filteredStatements.value, showLiterals.value));
    const selectedKey = computed(() => props.selected && graphKey(props.selected));
    const selectedClaim = computed(() => model.value.claims.get(selectedKey.value));
    const about = computed(() => model.value.related.get(selectedKey.value) || []);
    const resourceEntries = computed(() => Array.from(model.value.targets)
      .filter(([id]) => id.startsWith('node:')));
    let cy;
    let resizeObserver;
    let themeObserver;
    let appearance;

    function fit() {
      if (cy?.elements().length) cy.fit(cy.elements(), 32);
    }

    function updateSelection() {
      if (!cy) return;
      const key = selectedKey.value;
      cy.batch(() => {
        cy.elements().removeClass('current');
        if (!key) return;
        for (const [id, target] of model.value.targets) {
          if (graphKey(target) === key) cy.getElementById(id).addClass('current');
        }
        // Keep the described edge in focus when a curation assertion is open.
        const owner = selectedClaim.value?.owner;
        if (owner) cy.getElementById('claim:' + owner).addClass('current');
      });
    }

    function draw() {
      if (!cy) return;
      const { elements } = model.value;
      cy.batch(() => {
        cy.elements().remove();
        cy.add(elements);
      });
      if (elements.length) {
        // Published vocabulary snapshots can contain thousands of terms.
        // Bound the work of the pairwise force layout on these larger graphs.
        const layout = cy.nodes().length > 250 ? { name: 'grid', spacingFactor: 1.35 } : {
          name: 'cose', idealEdgeLength: 115, componentSpacing: 65, numIter: 400
        };
        cy.layout({ ...layout, animate: false, padding: 32, fit: true, nodeDimensionsIncludeLabels: true }).run();
      }
      updateSelection();
    }

    function restyle() {
      if (cy) cy.style(graphStyle(container.value));
    }

    onMounted(() => {
      cy = cytoscape({
        container: container.value, style: graphStyle(container.value),
        boxSelectionEnabled: false, autounselectify: true, minZoom: 0.025, maxZoom: 4
      });
      cy.on('tap', 'node,edge', event => {
        const target = model.value.targets.get(event.target.id());
        if (target) emit('open', target);
      });
      draw();
      resizeObserver = new ResizeObserver(() => { cy.resize(); fit(); });
      resizeObserver.observe(container.value);
      themeObserver = new MutationObserver(restyle);
      for (let parent = container.value.parentElement; parent; parent = parent.parentElement) {
        themeObserver.observe(parent, { attributes: true });
      }
      appearance = window.matchMedia('(prefers-color-scheme: dark)');
      appearance.addEventListener('change', restyle);
    });

    watch(model, draw, { flush: 'post' });
    watch(() => props.initialFilter, value => { filter.value = value; });
    watch(selectedKey, updateSelection);
    onBeforeUnmount(() => {
      resizeObserver?.disconnect();
      themeObserver?.disconnect();
      appearance?.removeEventListener('change', restyle);
      cy?.destroy();
      cy = null;
    });

    return {
      container, model, selectedKey, about, selectedClaim, resourceEntries,
      showLiterals, filter, filteredStatements, indexOpen, fit, termText, graphKey
    };
  },
  template: `
    <section class="context-graph" aria-label="Statement graph" style="min-width:0">
      <div class="graph-controls" style="display:flex;align-items:center;gap:1rem;flex-wrap:wrap">
        <label class="graph-filter">Filter {{ fullGraph ? 'full graph' : 'loaded Statements' }}
          <input type="search" v-model="filter" placeholder="Find by name, subject, predicate or object" aria-label="Filter graph Statements">
        </label>
        <span class="graph-filter-count" aria-live="polite">{{filteredStatements.length}} of {{statements.length}} Statements</span>
        <label><input type="checkbox" v-model="showLiterals"> Show literals</label>
        <button type="button" @click="fit" :disabled="!model.elements.length">Fit graph</button>
      </div>
      <div ref="container" class="graph-canvas" aria-hidden="true"
           :style="{height: model.elements.length ? 'clamp(16rem, 52vh, 34rem)' : '1px', width:'100%'}"></div>
      <p v-if="!model.elements.length" class="graph-empty">{{filter ? 'No Statements match this filter.' : 'No visible graph elements.'}}</p>
      <div v-if="about.length">
        <strong>Statements about {{ selectedClaim?.ref.name }}</strong>
        <ul>
          <li v-for="row in about" :key="row.key">
            <button type="button" @click="$emit('open', row.ref)">{{ row.label }} → {{ termText(row.object) }}</button>
          </li>
        </ul>
      </div>
      <details class="graph-index" @toggle="indexOpen = $event.target.open">
        <summary>Graph index</summary>
        <div v-if="indexOpen" style="max-height:20rem;overflow:auto;overflow-wrap:anywhere">
          <h3 v-if="resourceEntries.length">Resources</h3>
          <ul v-if="resourceEntries.length">
            <li v-for="[id, target] in resourceEntries" :key="id">
              <button type="button" :aria-current="selectedKey === graphKey(target) || undefined"
                      @click="$emit('open', target)">{{ termText(target) }} · {{ target.kind }} · {{ target.apiVersion }}</button>
            </li>
          </ul>
          <h3 v-if="model.claims.size">Statements</h3>
          <ul v-if="model.claims.size">
            <li v-for="row in model.claims.values()" :key="row.key">
              <button type="button" :aria-current="selectedKey === row.key || undefined"
                      @click="$emit('open', row.ref)">{{ termText(row.ref) }} · {{ row.label }}</button>
            </li>
          </ul>
        </div>
      </details>
    </section>`
};
