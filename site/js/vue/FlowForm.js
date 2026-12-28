import { computed, useId } from 'vue';
import { caseOf, fieldNames, hint, innerOf, readDraft, shape } from '../flow/form.js';

// Text may hold lines, so it can't be typed into one.
const multiline = schema => shape(schema) === 'json' || (schema.type === 'string' && !schema.format && !schema.contentEncoding);
const small = schema => ['scalar', 'bool'].includes(shape(schema)) && hint(schema) !== '' && !schema.contentEncoding && schema.format !== 'uri' && schema.format !== 'uuid';

// One field of a form, and those inside it. What a person types is kept in the draft.
export default {
  name: 'SchemaField',
  props: { schema: { type: Object, required: true }, draft: { type: Object, required: true }, label: { type: String, required: true }, top: Boolean },
  setup(props) {
    const id = useId(), kind = computed(() => shape(props.schema));
    const about = computed(() => [hint(props.schema) && id + '-hint', props.draft.error && id + '-error'].filter(Boolean).join(' ') || null);
    // Say what is wrong when a person leaves a field, but not before anything is in it.
    const check = () => { if (props.draft.text !== '') readDraft(props.schema, props.draft); };
    const inner = computed(() => kind.value === 'optional' ? innerOf(props.schema) : kind.value === 'union' ?
      caseOf(props.schema, props.draft.tag)?.properties.value : props.schema.items ?? props.schema.additionalProperties);
    const cases = computed(() => props.schema.oneOf?.map(c => c.properties.tag.const));
    const names = computed(() => kind.value === 'record' ? fieldNames(props.schema) : []);
    const paired = computed(() => names.value.filter(name => small(props.schema.properties[name])).length > 2);
    return { id, kind, about, check, inner, cases, names, paired, small, hint, multiline };
  },
  template: `
    <div class="field" :role="['scalar','bool','json'].includes(kind) ? null : 'group'" :aria-label="['scalar','bool','json'].includes(kind) ? null : label">
      <div v-if="!top || !['record','union'].includes(kind)" class="field-label">
        <label v-if="['scalar','bool','json'].includes(kind)" :for="id">{{ label }}</label><span v-else>{{ label }}</span>
        <small v-if="hint(schema)" :id="id+'-hint'">{{ hint(schema) }}</small>
      </div>
      <select v-if="kind==='bool'" :id="id" v-model="draft.text" :aria-invalid="draft.error ? 'true' : null" :aria-describedby="about">
        <option value="">Choose…</option><option value="true">yes</option><option value="false">no</option>
      </select>
      <textarea v-else-if="multiline(schema)" :id="id" v-model="draft.text" :rows="kind==='json' ? 3 : 1" :class="{code:kind==='json'}" spellcheck="false" :aria-invalid="draft.error ? 'true' : null" :aria-describedby="about" @blur="check"></textarea>
      <input v-else-if="kind==='scalar'" :id="id" v-model="draft.text" autocomplete="off" spellcheck="false" :aria-invalid="draft.error ? 'true' : null" :aria-describedby="about" @blur="check">
      <template v-else-if="kind==='optional'">
        <SchemaField v-if="draft.on" :schema="inner" :draft="draft.inner" :label="label" top></SchemaField>
        <button type="button" class="link" @click="draft.on=!draft.on">{{ draft.on ? 'Leave it out' : 'Give one' }}<span class="sr"> for {{ label }}</span></button>
      </template>
      <template v-else-if="kind==='union'">
        <div class="cases"><button v-for="tag in cases" :key="tag" type="button" :aria-pressed="tag===draft.tag" :aria-describedby="about" @click="tag===draft.tag || draft.choose(tag)">{{ tag }}</button></div>
        <div v-if="draft.inner" class="nested"><SchemaField :key="draft.tag" :schema="inner" :draft="draft.inner" :label="draft.tag" top></SchemaField></div>
      </template>
      <div v-else-if="kind==='record'" :class="{paired, nested:!top}">
        <SchemaField v-for="name in names" :key="name" :class="{wide:!small(schema.properties[name])}" :schema="schema.properties[name]" :draft="draft.fields[name]" :label="name"></SchemaField>
      </div>
      <template v-else>
        <div v-for="(row,i) in draft.rows" :key="row.id" class="row-item">
          <div><textarea v-if="kind==='map'" v-model="row.key" rows="1" class="key" placeholder="key" :aria-label="'Key '+(i+1)+' of '+label"></textarea>
            <SchemaField :schema="inner" :draft="row.inner" :label="label+' '+(i+1)" class="bare"></SchemaField></div>
          <button type="button" class="icon-btn" :aria-label="'Remove '+label+' '+(i+1)" @click="draft.remove(row)"><i aria-hidden="true" class="ph ph-x"></i></button>
        </div>
        <button type="button" class="link" @click="draft.add()">Add one<span class="sr"> to {{ label }}</span></button>
      </template>
      <p v-if="draft.error" :id="id+'-error'" class="field-error">{{ draft.error }}</p>
    </div>`,
};
