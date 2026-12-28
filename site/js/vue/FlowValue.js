import { computed, ref } from 'vue';
import { caseOf, fieldNames, innerOf, shape } from '../flow/form.js';
import { isRaw, text } from '../flow/json.js';

const PAGE = 50;
const single = value => value === null || value === undefined || typeof value !== 'object' || isRaw(value);

// A value in a few words.
export function brief(value, most = 70) {
  const say = v => v === null || v === undefined ? '' : single(v) ? text(v) : Array.isArray(v) ? v.length + (v.length === 1 ? ' item' : ' items') :
    typeof v.tag === 'string' ? (v.tag + ' ' + say(v.value)).trim() : Object.values(v).map(say).filter(Boolean).join(', ');
  const said = say(value).replace(/\s+/g, ' ');
  return said.length > most ? said.slice(0, most - 1) + '…' : said;
}

// A value to read, with a record's fields in the order they were declared.
export default {
  name: 'FlowValue',
  props: { value: { default: undefined }, schema: { type: Object, default: null } },
  setup(props) {
    const all = ref(false);
    const schema = computed(() => props.schema && shape(props.schema) === 'optional' ? innerOf(props.schema) : props.schema);
    const tagged = computed(() => schema.value?.oneOf && typeof props.value?.tag === 'string');
    const carried = computed(() => tagged.value ? caseOf(schema.value, props.value.tag)?.properties.value : null);
    const names = computed(() => {
      if (single(props.value) || Array.isArray(props.value)) return [];
      const order = schema.value?.properties ? fieldNames(schema.value) : [], own = Object.keys(props.value);
      return [...order.filter(name => own.includes(name)), ...own.filter(name => !order.includes(name))];
    });
    const rows = computed(() => { const list = Array.isArray(props.value) ? props.value : names.value; return all.value ? list : list.slice(0, PAGE); });
    const count = computed(() => Array.isArray(props.value) ? props.value.length : names.value.length);
    const word = computed(() => typeof props.value === 'string' && props.value.trim() === '' ? JSON.stringify(props.value) :
      typeof props.value === 'boolean' ? (props.value ? 'yes' : 'no') : text(props.value));
    const within = name => (schema.value?.properties && Object.hasOwn(schema.value.properties, name) ? schema.value.properties[name] : schema.value?.additionalProperties) ?? null;
    return { all, schema, tagged, carried, names, rows, count, word, within, single, array: computed(() => Array.isArray(props.value)) };
  },
  template: `
    <span v-if="value===null || value===undefined" class="faint">nothing</span>
    <span v-else-if="single(value)" class="scalar">{{ word }}</span>
    <div v-else-if="tagged"><span class="tag">{{ value.tag }}</span><FlowValue v-if="value.value!==undefined" :value="value.value" :schema="carried"></FlowValue></div>
    <span v-else-if="!count" class="faint">{{ array ? 'an empty list' : 'no fields' }}</span>
    <div v-else>
      <ol v-if="array"><li v-for="(item,i) in rows" :key="i"><FlowValue :value="item" :schema="schema?.items"></FlowValue></li></ol>
      <dl v-else><template v-for="name in rows" :key="name"><dt>{{ name }}</dt><dd><FlowValue :value="value[name]" :schema="within(name)"></FlowValue></dd></template></dl>
      <button v-if="count>rows.length" type="button" class="link" @click="all=true">Show all {{ count }}</button>
    </div>`,
};
