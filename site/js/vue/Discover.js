import { computed, ref } from 'vue';
import { discoveryMap } from '../service/discovery.js';
import { refKey } from '../service/resources.js';
import { routeHref } from './navigation.js';
import { Preview } from './DocumentView.js';

const CorpusList = {
  props: ['block', 'namespaceHref', 'documentHref', 'selected'],
  setup(props) {
    const search = ref('');
    const results = computed(() => {
      const query = search.value.trim().toLowerCase();
      return props.block.rows.filter(row => [row.title, row.covers, row.index.namespace, row.parent]
        .some(value => value.toLowerCase().includes(query)));
    });
    return { search, results, refKey };
  },
  template: `
    <section>
      <header class="corpus-heading">
        <h2>{{ block.heading }} <span aria-live="polite">{{ results.length }}</span></h2>
        <label class="search" v-if="block.rows.length">
          <i class="ph ph-magnifying-glass" aria-hidden="true"></i>
          <input type="search" aria-label="Filter corpora" v-model="search" placeholder="Filter by topic or namespace…">
        </label>
      </header>
      <p class="state" v-if="!block.rows.length">No corpora are listed yet.</p>
      <p class="state" v-else-if="!results.length" role="status">No matching corpora. <button class="quiet" @click="search=''">Clear filter</button></p>
      <article class="corpus" v-for="row in results" :key="refKey(row.index)">
        <h3><a :href="documentHref(row.index)" :aria-current="selected===refKey(row.index) ? 'true' : null">{{ row.title }}</a></h3>
        <p v-if="row.covers">{{ row.covers }}</p>
        <footer>
          <a class="read-index" :href="documentHref(row.index)" :aria-label="'Read index for '+row.title"><i aria-hidden="true" class="ph ph-book-open-text"></i>Read index</a>
          <div class="corpus-path">
            <i aria-hidden="true" class="ph ph-squares-four"></i>
            <template v-if="row.parent"><a :href="namespaceHref(row.parent)">{{ row.parent }}</a><i aria-hidden="true" class="ph ph-caret-right"></i></template>
            <a :href="namespaceHref(row.index.namespace)">{{ row.index.namespace }}</a>
          </div>
        </footer>
      </article>
    </section>`
};

export default {
  components: { CorpusList, Preview },
  props: ['discovery', 'profile', 'selected'],
  emits: ['open'],
  setup(props) {
    const namespaceHref = ns => routeHref({profile:props.profile, ns, section:ns ? 'overview' : 'namespaces'});
    const documentHref = resource => routeHref({profile:props.profile, section:'discover', ref:refKey(resource)});
    return { namespaceHref, documentHref, discoveryMap };
  },
  template: `
    <div class="discover">
      <div class="discover-content">
        <div class="discover-empty" v-if="!discovery?.blocks.length">
          <h2>{{ !discovery ? 'No discovery map yet' : 'The discovery map is empty' }}</h2>
          <p>The ingest workflow creates the map when it indexes the first corpus. You can still explore the namespaces on this server.</p>
        </div>
        <template v-for="(block, i) in discovery?.blocks" :key="i">
          <CorpusList v-if="block.rows" :block="block" :namespaceHref="namespaceHref" :documentHref="documentHref" :selected="selected" />
          <Preview v-else :html="block.html" :embedded="true" :sourceURL="discovery.sourceURL" :endpoint="discovery.endpoint" @open="$emit('open',$event)" />
        </template>
      </div>
      <aside class="discover-guide" aria-label="About discovery">
        <h2><i aria-hidden="true" class="ph ph-map-trifold"></i>How discovery works</h2>
        <p>People and agents start with the same map, <a v-if="discovery" :href="documentHref(discoveryMap)">context/DISCOVER.md</a><code v-else>context/DISCOVER.md</code>. The ingest workflow updates it as knowledge changes.</p>
        <p>The context loader maintains the vocabulary index, <code>context/index.md</code>. It explains how to use the loaded ontology packs.</p>
        <a class="directory-link" :href="namespaceHref()"><i aria-hidden="true" class="ph ph-squares-four"></i>Browse all namespaces<i aria-hidden="true" class="ph ph-arrow-right"></i></a>
      </aside>
    </div>`
};
