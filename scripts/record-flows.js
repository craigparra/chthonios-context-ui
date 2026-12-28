// Records what a Chthonios server says of the example flows, for the tests: node scripts/record-flows.js [IAC base URL]
// It only reads: outline and trace change nothing. Run it again when either verb's reply changes.
import { writeFile } from 'node:fs/promises';

const base = process.argv[2] || 'http://127.0.0.1:18080/iac';
const version = '?apiVersion=flow.chthonios.org/v1';

async function ask(flow, verb, body) {
  const [namespace, name] = flow.split('/');
  const response = await fetch(`${base}/namespaces/${namespace}/Flow/${name}/${verb}${version}`,
    {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
  if (![200, 400].includes(response.status)) throw new Error(`${flow} ${verb}: HTTP ${response.status}`);
  return {status: response.status, reply: await response.json()};
}

const loan = amount => ({age: 34, defaults: 0, income: '6200.00', expenses: '2400.00', commitments: '650.00', amount, repayment: '510.00'});
const label = {name: 'a.txt', data: 'aGVsbG8='};
const flows = {
  'context-flows-loan/loan-approval': [{input: loan('40000')}, {input: loan('60000')}],
  'context-flows/corpus-check': [{input: {corpus: 'handbook'}}],
  'context-flows-echo/echo-text': [{input: {text: 'the quick brown fox'}}],
  'context-flows-label/label-file': [{input: label}, ...['abc', 'aGVsbG8=', 'LPJNul+wow4m6DsqxbninhsWHlwfp0JecwQzYpOLmCQ='].map(out => ({input: label, answers: {'hash.sha256': [{in: {data: label.data}, out}]}}))],
  'context-flows-order/order-total': [{input: {id: '123e4567-e89b-12d3-a456-426614174000', placed: '2026-12-23T13:05:00Z', terms: 30,
    lines: [{sku: 'tea', price: '12.50', quantity: 2}, {sku: 'jam', price: '3.10', quantity: 1}]}}],
  'context-flows-zones/zones': [{input: {day: '2026-12-23', time: '13:05:00', zone: 'Europe/London'}}],
};

const recorded = {};
for (const [flow, bodies] of Object.entries(flows)) {
  const [namespace, name] = flow.split('/');
  const check = await fetch(`${base}/namespaces/${namespace}/FlowCheck/${name}-check${version}`).then(r => r.ok ? r.json() : null);
  const traces = [], seen = new Set();
  const queue = bodies.map(body => ({input: body.input, answers: body.answers ?? {}}));
  while (queue.length) {
    const body = queue.shift(), key = JSON.stringify(Object.entries(body.answers).map(([k, v]) => [k, v.map(x => JSON.stringify(x)).sort()]).sort());
    if (seen.has(JSON.stringify(body.input) + key)) continue;
    seen.add(JSON.stringify(body.input) + key);
    const {status, reply} = await ask(flow, 'trace', body);
    traces.push({body, status, reply});
    // Every order in which a person can accept the examples it offers.
    for (const p of reply.pending ?? []) if (p.examples?.length) {
      queue.push({input: body.input, answers: {...body.answers, [p.key]: [...(body.answers[p.key] ?? []), {in: p.in, out: p.examples[0]}]}});
    }
  }
  recorded[flow] = {verdict: check?.spec?.flow?.status ?? null, outline: (await ask(flow, 'outline', {})).reply, traces};
  console.log(flow, recorded[flow].verdict, traces.length + ' traces', traces.map(t => t.status === 200 ? (t.reply.pending.length || JSON.stringify(t.reply.rest).slice(0, 60)) : t.reply.error));
}
await writeFile(new URL('../tests/fixtures/flows.json', import.meta.url), JSON.stringify(recorded));
