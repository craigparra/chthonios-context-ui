import { shallowRef, watch } from 'vue';
import { refKey, label, termText } from '../service/resources.js';
import { routeHref } from './navigation.js';

const sections = [
  ['graphs', 'Named graphs', 'graph'],
  ['schemes', 'Concept schemes', 'tree-structure'],
  ['documents', 'Documents', 'files'],
  ['statements', 'Statements', 'arrows-left-right'],
];

export default {
  props: ['reader', 'namespace', 'profile'],
  setup(props) {
    const groups = shallowRef([]);
    watch(() => [props.namespace, props.profile], (_, __, cleanup) => {
      const controller = new AbortController();
      cleanup(() => controller.abort());
      groups.value = sections.map(([section,title,icon]) => ({section,title,icon,pending:true,items:[]}));
      for (const group of groups.value) {
        const read = group.section === 'graphs' ?
          props.reader.corpora(props.namespace, controller.signal).then(found =>
            ({items:found.slice(0,3).map(corpus => corpus.resource), count:found.length})) :
          props.reader.collection(props.namespace, group.section, {limit:3,signal:controller.signal});
        read
          .then(page => update({...page,pending:false}))
          .catch(error => update({error:error.message,pending:false}));
        function update(fields) {
          if (!controller.signal.aborted) groups.value = groups.value.map(old => old.section === group.section ? {...old,...fields} : old);
        }
      }
    }, {immediate:true});
    const collectionHref = section => routeHref({profile:props.profile, ns:props.namespace, section});
    function itemHref(item, section) {
      const base = {profile:props.profile,ns:props.namespace};
      if (section === 'graphs') return routeHref({...base,section:'statements',graph:refKey(item),view:'graph'});
      return routeHref({...base,section,ref:refKey(item)});
    }
    function itemLabel(item, section) {
      if (section !== 'statements') return label(item);
      return [item.spec.subject,item.spec.predicate,item.spec.object].map(termText).join(' · ');
    }
    return {groups,collectionHref,itemHref,itemLabel,refKey};
  },
  template: `
    <div class="overview-grid">
      <section class="overview-card" v-for="group in groups" :key="group.section">
        <header><i aria-hidden="true" class="ph" :class="'ph-'+group.icon"></i><h2><a :href="collectionHref(group.section)">{{group.title}}</a></h2>
          <span v-if="group.count!=null" class="card-count">{{group.count}}</span></header>
        <p v-if="group.pending" role="status">Loading…</p>
        <p v-else-if="group.error" role="alert">{{group.error}}</p>
        <template v-else>
          <ul v-if="group.items.length"><li v-for="item in group.items" :key="refKey(item)"><a :href="itemHref(item,group.section)">{{itemLabel(item,group.section)}}</a></li></ul>
          <p v-else>No entries in this namespace.</p>
          <small v-if="group.partial">Some document kinds are unavailable.</small>
        </template>
        <a class="view-all" :href="collectionHref(group.section)">Browse {{group.title.toLowerCase()}} <i aria-hidden="true" class="ph ph-arrow-right"></i></a>
      </section>
    </div>`,
};
