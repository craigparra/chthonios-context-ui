import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { same } from '../../site/js/flow/json.js';

const flows = JSON.parse(await readFile(new URL('../fixtures/flows.json', import.meta.url)));
const version = 'flow.chthonios.org/v1';

// Serves the recorded replies. A test may answer a trace itself with onTrace.
async function open(page, flow, {onTrace, onOutline, start} = {}) {
  const [ns, name] = flow.split('/'), {outline, traces, verdict} = flows[flow];
  const seen = {traces:[], errors:[], methods:new Set()};
  page.on('pageerror', error => seen.errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error' && !message.text().includes('400')) seen.errors.push(message.text()); });
  await page.route('**/iac/**', async route => {
    const request = route.request(), url = new URL(request.url());
    seen.methods.add(request.method());
    if (url.pathname.endsWith('/outline')) return route.fulfill({json:onOutline?.() ?? outline});
    if (url.pathname.endsWith('/trace')) {
      const body = request.postDataJSON();
      seen.traces.push(body);
      const found = traces.find(t => sameRun(t.body, body));
      if (await onTrace?.(route, body, found)) return;
      return found ? route.fulfill({status:found.status, json:found.reply}) : route.fulfill({status:400, json:{error:'not recorded: ' + JSON.stringify(body)}});
    }
    if (url.pathname.endsWith(`/FlowCheck/${name}-check`)) return route.fulfill({json:{spec:{flow:{status:verdict}}}});
    if (url.pathname.endsWith(`/Flow/${name}`)) return route.fulfill({json:{apiVersion:version,kind:'Flow',metadata:{namespace:ns,name},spec:{flow:{}}}});
    return route.fulfill({json:{spec:{items:[]}}});
  });
  await page.goto(start ?? `/#profile=primary&section=play&ns=${ns}&flow=${name}`);
  return seen;
}
// Answers are the same whatever order they were given in.
const flat = answers => Object.entries(answers ?? {}).flatMap(([key, list]) => list.map(one => ({key, ...one})));
const sameRun = (a, b) => same(a.input, b.input) && flat(a.answers).length === flat(b.answers).length &&
  flat(a.answers).every(one => flat(b.answers).some(other => same(one, other)));

const you = page => page.getByRole('region', {name:'What you tell the flow'});
const it = page => page.getByRole('region', {name:'What the flow does'});
const field = (page, name) => you(page).getByLabel(name, {exact:true});
const run = page => you(page).getByRole('button', {name:'Run it'}).click();
const end = page => it(page).getByRole('button', {name:'Last step'}).click();
const outcome = page => it(page).getByRole('status');
const accept = async page => {
  await you(page).getByRole('button', {name:/^Fill in the example/}).first().click();
  await you(page).getByRole('button', {name:'Answer', exact:true}).click();
};
const loan = async page => {
  for (const [name, value] of Object.entries({age:34, defaults:0, income:'6200.00', expenses:'2400.00', commitments:'650.00', amount:'60000', repayment:'510.00'})) {
    await field(page, name).fill(String(value));
  }
};

test('from a stored flow to its player, where a wrong field sends nothing', async ({page}) => {
  const seen = await open(page, 'context-flows-loan/loan-approval',
    {start:`/#profile=primary&section=resources&ns=context-flows-loan&ref=${encodeURIComponent(version + '/context-flows-loan/Flow/loan-approval')}`});
  await page.getByRole('button', {name:'Play this flow'}).click();
  await expect(page.getByRole('heading', {level:1, name:'loan-approval'})).toBeVisible();
  await expect(page.getByText('sound', {exact:true})).toBeVisible();
  await loan(page);
  await field(page, 'age').fill('300');
  await field(page, 'amount').fill('lots');
  await run(page);
  await expect(you(page).getByText('Give 0 to 255')).toBeVisible();
  await expect(you(page).getByText('Give a decimal, such as 6200.00')).toBeVisible();
  await expect(field(page, 'age')).toHaveAttribute('aria-invalid', 'true');
  await expect(field(page, 'age')).toBeFocused();
  expect(seen.traces).toHaveLength(0);
  await page.goBack();
  await expect(page.getByRole('button', {name:'Play this flow'})).toBeVisible();
  expect(seen.errors).toEqual([]);
});

test('the loan at 60,000 goes to the credit officer, and stepping sends nothing', async ({page}) => {
  const seen = await open(page, 'context-flows-loan/loan-approval');
  await loan(page);
  await run(page);
  await expect(outcome(page)).toHaveText('Handed off to credit-officer', {timeout:10000});
  await expect(it(page).getByText('step 2 of 2')).toBeVisible();
  await it(page).getByRole('button', {name:'Back'}).click();
  await expect(it(page).getByRole('heading', {name:'assess'})).toBeVisible();
  await expect(it(page).getByText('✗ within-limit')).toHaveCount(1);
  const guards = it(page).getByRole('list', {name:'Guards'});
  await expect(guards.getByRole('listitem').filter({hasText:'within-limit'})).toContainText('did not hold');
  await expect(guards.getByRole('listitem').filter({hasText:'above-limit'})).toContainText('held');
  await page.locator('body').press('ArrowRight');
  await expect(it(page).getByRole('heading', {name:'credit-officer'})).toBeVisible();
  await page.locator('body').press('ArrowLeft');
  await expect(it(page).getByRole('heading', {name:'assess'})).toBeVisible();
  await it(page).getByRole('button', {name:/^Step 2/}).click();
  await expect(it(page).getByRole('heading', {name:'credit-officer'})).toBeVisible();
  expect(seen.traces).toHaveLength(1);
  expect(seen.traces[0].input.age).toBe(34);
  expect(seen.errors).toEqual([]);
});

for (const order of [[0, 0], [1, 0]]) test(`the corpus check asks twice at once, answered in the order ${order}`, async ({page}) => {
  const seen = await open(page, 'context-flows/corpus-check');
  await it(page).getByLabel('Speed').selectOption('Fast');
  await field(page, 'corpus').fill('handbook');
  await run(page);
  await expect(you(page).getByRole('heading', {name:'What does check-corpus say?'})).toBeVisible();
  // An example is only offered.
  await you(page).getByRole('button', {name:'Answer', exact:true}).click();
  expect(seen.traces).toHaveLength(1);
  await accept(page);
  await expect(outcome(page)).toHaveText('Paused: 2 answers are needed', {timeout:15000});
  await you(page).getByRole('group', {name:'Questions'}).getByRole('button').nth(order[0]).click();
  await accept(page);
  await expect(outcome(page)).toHaveText('Paused: one answer is needed', {timeout:15000});
  await accept(page);
  await expect(you(page).getByRole('heading', {name:'What does summarise-check say?'})).toBeVisible({timeout:15000});
  await accept(page);
  await expect(outcome(page)).toHaveText('Handed off to report', {timeout:15000});
  await expect(you(page).getByText('from an example')).toHaveCount(4);
  await expect(page.getByText('That answer changed an earlier step')).toHaveCount(0);
  expect(seen.errors).toEqual([]);
});

test('what Lean refuses is said, and what was typed is kept', async ({page}) => {
  const seen = await open(page, 'context-flows-label/label-file', {onTrace: async (route, body) => {
    if (!body.answers['hash.sha256']?.some(a => a.out === 'aGVsbG8=')) return false;
    await route.fulfill({status:400, json:{error:"it breaks the interface's contract: size(out) == 32"}});
    return true;
  }});
  await field(page, 'name').fill('a.txt');
  await field(page, 'data').fill('aGVsbG8=');
  await run(page);
  await expect(you(page).getByRole('heading', {name:'What does hash.sha256 give?'})).toBeVisible();
  const answer = you(page).getByLabel('Answer', {exact:true});
  await answer.fill('abc');
  await you(page).getByRole('button', {name:'Answer', exact:true}).click();
  await expect(you(page).getByText('Give Base64, with its padding')).toBeVisible();
  expect(seen.traces).toHaveLength(1);
  await answer.fill('aGVsbG8=');
  await you(page).getByRole('button', {name:'Answer', exact:true}).click();
  await expect(you(page).getByRole('alert')).toContainText("it breaks the interface's contract: size(out) == 32");
  await expect(answer).toHaveValue('aGVsbG8=');
  await expect(outcome(page)).toContainText('Paused');
  await answer.fill('LPJNul+wow4m6DsqxbninhsWHlwfp0JecwQzYpOLmCQ=');
  await you(page).getByRole('button', {name:'Answer', exact:true}).click();
  await expect(you(page).getByText('typed by you')).toBeVisible();
  expect(seen.errors).toEqual([]);
});

test('an answer is taken back, a reload brings the run back, and clearing forgets it', async ({page}) => {
  const seen = await open(page, 'context-flows/corpus-check');
  await field(page, 'corpus').fill('handbook');
  await run(page);
  await accept(page);
  await expect(outcome(page)).toHaveText('Paused: 2 answers are needed', {timeout:15000});
  await it(page).getByRole('button', {name:'Back'}).click();
  const step = await it(page).getByText(/^step \d+ of \d+$/).innerText();
  await page.reload();
  await expect(it(page).getByText(step)).toBeVisible();
  await expect(you(page).getByText('from an example')).toHaveCount(1);
  expect(seen.traces).toHaveLength(3);
  await you(page).getByRole('button', {name:/^Take back/}).click();
  await expect(you(page).getByRole('heading', {name:'What does check-corpus say?'})).toBeVisible();
  await you(page).getByRole('button', {name:'Clear'}).click();
  await expect(you(page).getByRole('button', {name:'Run it'})).toBeVisible();
  await page.reload();
  await expect(you(page).getByRole('button', {name:'Run it'})).toBeVisible();
  await expect(it(page).getByText(/^step/)).toHaveCount(0);
  expect(seen.errors).toEqual([]);
});

test('a flow that changes while it is played is never drawn as a mixture', async ({page}) => {
  let changed = false;
  const seen = await open(page, 'context-flows/corpus-check', {
    onOutline: () => ({...flows['context-flows/corpus-check'].outline, ...(changed && {graph:'new'})}),
    onTrace: async (route, body, found) => {
      if (!changed) return false;
      await route.fulfill({json:{...found.reply, graph:'new'}});
      return true;
    }});
  await field(page, 'corpus').fill('handbook');
  await run(page);
  await expect(you(page).getByRole('heading', {name:'What does check-corpus say?'})).toBeVisible();
  changed = true;
  await accept(page);
  await expect(page.getByText('This flow has changed since you ran it.')).toBeVisible();
  await expect(it(page).getByText('step 1 of 1')).toBeVisible();
  await page.getByRole('button', {name:'Start again'}).click();
  await expect(field(page, 'corpus')).toHaveValue('handbook');
  await run(page);
  await expect(you(page).getByRole('heading', {name:'What does check-corpus say?'})).toBeVisible();
  // A run saved before a change comes back as its input alone.
  changed = false;
  await page.reload();
  await expect(page.getByText('This flow has changed since you ran it.')).toBeVisible();
  await expect(field(page, 'corpus')).toHaveValue('handbook');
  await page.reload();
  await expect(field(page, 'corpus')).toHaveValue('handbook');
  expect(seen.errors).toEqual([]);
});

test('an answer that changes a step already shown goes back to it, and says so', async ({page}) => {
  const node = (name, kind, more) => ({name, kind, examples:[], in:{type:'integer'}, out:{oneOf:[{type:'object',required:['tag'],properties:{tag:{const:'Done'}}},{type:'object',required:['tag'],properties:{tag:{const:'More'}}}]}, ...more});
  const outline = {graph:'g', flow:'race', flows:[{name:'race',start:'a',nodes:[node('a','effect'),node('b','function',{ends:['Done']})],edges:[{name:'go',from:'a',to:'b',case:'Done'}],provided:[]}]};
  const visits = out => [{id:'0',flow:'race',node:'a',in:1,out:{tag:'Done'},edge:'go',to:'b'},{id:'1',flow:'race',node:'b',in:1,out:{tag:out}}];
  const reply = out => ({graph:'g', visits:visits(out), rest:{ended:'b',case:out}, at:'1',
    pending:out === 'More' ? [] : [{key:'race/a',flow:'race',node:'a',visits:['0'],in:2,answer:outline.flows[0].nodes[0].out,examples:[]}]});
  await open(page, 'context-flows-loan/loan-approval', {onOutline:() => outline,
    onTrace:async (route, body) => { await route.fulfill({json:reply(Object.keys(body.answers).length ? 'More' : 'Done')}); return true; }});
  await you(page).getByLabel('Input', {exact:true}).fill('1');
  await run(page);
  await expect(outcome(page)).toHaveText('Ended at b: Done. One answer could still change this', {timeout:10000});
  await you(page).getByRole('button', {name:'Done', exact:true}).click();
  await you(page).getByRole('button', {name:'Answer', exact:true}).click();
  await expect(page.getByText('That answer changed an earlier step, so you are back at it.')).toBeVisible();
  // The answer was to a question that no visit asks any more.
  await expect(you(page).getByText('not reached in this run')).toBeVisible();
});

test('two quick presses send one request, and a late reply after leaving is dropped', async ({page}) => {
  const gate = Promise.withResolvers();
  const seen = await open(page, 'context-flows/corpus-check', {onTrace: async () => { await gate.promise; return false; }});
  await field(page, 'corpus').fill('handbook');
  await you(page).getByRole('button', {name:'Run it'}).dblclick();
  await expect(you(page).getByRole('button', {name:'Running…'})).toBeDisabled();
  expect(seen.traces).toHaveLength(1);
  await page.goto('/#profile=primary&section=namespaces');
  gate.resolve();
  await expect(page.getByRole('heading', {level:1, name:'Namespaces'})).toBeVisible();
  await page.waitForTimeout(200);
  expect(await page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('chthonios.flow')))).toEqual([]);
  expect(seen.errors).toEqual([]);
});

test('a flow that cannot be outlined says why, and can be tried again', async ({page}) => {
  let broken = true;
  await open(page, 'context-flows-zones/zones');
  await page.route('**/outline**', route => broken ? route.fulfill({status:400, json:{error:'the flow zones has faults'}}) : route.fallback());
  await page.reload();
  await expect(page.getByRole('alert')).toContainText('the flow zones has faults');
  broken = false;
  await page.getByRole('button', {name:'Try again'}).click();
  await expect(field(page, 'zone')).toBeVisible();
});

test('a phone shows it all without scrolling sideways, and the menu opens from the button', async ({page}) => {
  await page.setViewportSize({width:380, height:780});
  const seen = await open(page, 'context-flows-loan/loan-approval');
  // The form comes first, and the graph is brought into view when it runs.
  await expect(field(page, 'age')).toBeInViewport();
  await loan(page);
  await run(page);
  await expect(outcome(page)).toHaveText('Handed off to credit-officer', {timeout:10000});
  await expect(outcome(page)).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(380);
  await page.setViewportSize({width:1280, height:820});
  await expect(page.getByRole('navigation', {name:'Library'})).toBeHidden();
  await page.getByRole('button', {name:'Toggle navigation'}).click();
  await expect(page.getByRole('navigation', {name:'Library'})).toBeVisible();
  await page.getByRole('link', {name:'Overview'}).click();
  await expect(page.getByRole('heading', {level:1, name:'context-flows-loan'})).toBeVisible();
  expect(seen.errors).toEqual([]);
});

// A made-up flow: an each over what goes in, whose runs each ask x, and a gather that goes on with what it has.
const done = {type:'object',required:['tag'],properties:{tag:{const:'Done'}}};
const spread = {graph:'g', flow:'race', flows:[
  {name:'race',start:'a',provided:[],nodes:[{name:'a',kind:'function',examples:[],in:{type:'string'},out:{oneOf:[done]}},{name:'g',kind:'function',examples:[],gathers:'go',ends:['None','Some','Every'],in:{},out:{}}],edges:[{name:'go',from:'a',to:'g',case:'Done',via:'one',each:'in'}]},
  {name:'one',start:'x',provided:[],nodes:[{name:'x',kind:'effect',examples:[],in:{type:'integer'},out:{oneOf:[done,{...done,properties:{tag:{const:'Failed'}}}]},ends:['Done','Failed']}],edges:[]}]};
function race(count, body) {
  const given = flat(body.answers), out = i => given.find(one => one.in === i)?.out, open = [];
  const visits = [{id:'0',flow:'race',node:'a',in:body.input,out:{tag:'Done'},edge:'go',to:'g'}];
  for (let i = 0; i < count; i++) {
    visits.push({id:`0#${i}/0`,parent:'0',element:i,flow:'one',node:'x',in:i,...(out(i) && {out:out(i)})});
    if (!out(i)) open.push({key:'one/x',flow:'one',node:'x',visits:[`0#${i}/0`],in:i,answer:spread.flows[1].nodes[0].out,examples:[]});
  }
  const tag = open.length === count ? 'None' : open.length ? 'Some' : 'Every';
  visits.push({id:'1',flow:'race',node:'g',in:null,out:{tag}});
  return {graph:'g', visits, rest:{ended:'g',case:tag}, at:'1', pending:open};
}
const openRace = (page, count, hold) => open(page, 'context-flows-loan/loan-approval', {onOutline:() => spread,
  onTrace:async (route, body) => { await hold?.(body); await route.fulfill({json:race(count, body)}).catch(() => {}); return true; }});
const fast = page => it(page).getByLabel('Speed').selectOption('Fast');
const give = async (page, tag = 'Done') => {
  await you(page).getByRole('button', {name:tag, exact:true}).click();
  await you(page).getByRole('button', {name:'Answer', exact:true}).click();
};

test('a run that ended with a question open says both, and an answer that changes its end says so', async ({page}) => {
  await openRace(page, 2);
  await fast(page);
  await you(page).getByLabel('Input', {exact:true}).fill('go');
  await run(page);
  await expect(outcome(page)).toHaveText('Ended at g: None. 2 answers could still change this', {timeout:10000});
  await give(page);
  await expect(page.getByText('That answer changed an earlier step, so you are back at it.')).toBeVisible();
  await expect(it(page).getByRole('heading', {name:'g', exact:true})).toBeVisible();
  await expect(outcome(page)).toHaveText('Ended at g: Some. One answer could still change this');
  await give(page);
  await expect(outcome(page)).toHaveText('Ended at g: Every');
});

test('many questions are a list to pick from, and the next one follows an answer', async ({page}) => {
  await openRace(page, 199);
  await fast(page);
  await you(page).getByLabel('Input', {exact:true}).fill('go');
  await run(page);
  const pick = you(page).getByLabel('Question', {exact:true});
  await expect(pick).toBeVisible({timeout:10000});
  await expect(you(page).getByRole('button', {name:'Answer', exact:true})).toBeInViewport();
  await pick.selectOption({index:120});
  await expect(you(page).locator('.asking .scalar')).toHaveText('120');
  await give(page);
  await expect(you(page).locator('.asking .scalar')).toHaveText('121', {timeout:10000});
});

for (const [name, act] of [
  ['Clear', async page => { await you(page).getByRole('button', {name:'Clear'}).click(); await you(page).getByLabel('Input', {exact:true}).fill('new'); }],
  ['Change it', async page => { await you(page).getByRole('button', {name:'Change it'}).click(); await you(page).getByLabel('Input', {exact:true}).fill('new'); }],
]) test(`${name} while an answer is on its way drops the reply`, async ({page}) => {
  const gate = Promise.withResolvers();
  await openRace(page, 2, body => flat(body.answers).length ? gate.promise : null);
  await fast(page);
  await you(page).getByLabel('Input', {exact:true}).fill('go');
  await run(page);
  await expect(you(page).getByRole('button', {name:'Answer', exact:true})).toBeVisible({timeout:10000});
  await give(page);
  // Nothing else can be typed into a question whose answer is on its way.
  await expect(you(page).getByRole('button', {name:'Failed', exact:true})).toBeDisabled();
  await act(page);
  gate.resolve();
  await page.waitForTimeout(300);
  await expect(you(page).getByLabel('Input', {exact:true})).toHaveValue('new');
  const saved = await page.evaluate(() => Object.entries(localStorage).filter(([k]) => k.startsWith('chthonios.flow')).map(([, v]) => JSON.parse(v)));
  expect(saved.map(one => one.answers)).toEqual(name === 'Clear' ? [] : [[]]);
  if (name === 'Change it') {
    await you(page).getByRole('button', {name:'Keep the run'}).click();
    await expect(you(page).getByRole('button', {name:'Done', exact:true})).toHaveAttribute('aria-pressed', 'true');
  }
});

test('a flow that changes before a run keeps what is typed, wrong or right', async ({page}) => {
  let changed = false;
  const flow = 'context-flows-loan/loan-approval';
  await open(page, flow, {onOutline: () => ({...flows[flow].outline, ...(changed && {graph:'new'})}),
    onTrace: async (route, body, found) => { if (!changed) return false; await route.fulfill({json:{...found.reply, graph:'new'}}); return true; }});
  await loan(page);
  changed = true;
  await run(page);
  await expect(page.getByText('This flow has changed since you ran it.')).toBeVisible();
  await field(page, 'age').fill('oops');
  await page.getByRole('button', {name:'Start again'}).click();
  await expect(page.getByText('This flow has changed since you ran it.')).toHaveCount(0);
  await expect(field(page, 'age')).toHaveValue('oops');
  await expect(field(page, 'amount')).toHaveValue('60000');
});

test('text keeps its lines', async ({page}) => {
  const seen = await open(page, 'context-flows-echo/echo-text', {onTrace: async (route, body, found) => {
    await route.fulfill({json:flows['context-flows-echo/echo-text'].traces[0].reply}); return true; }});
  await field(page, 'text').fill('one\ntwo\n\nfour');
  await run(page);
  await expect(it(page).getByText(/^step/)).toBeVisible();
  expect(seen.traces[0].input.text).toBe('one\ntwo\n\nfour');
});

test('a saved run that cannot be brought back is kept until it can', async ({page}) => {
  let down = false;
  const seen = await open(page, 'context-flows/corpus-check', {onTrace: async route => { if (down) await route.abort(); return down; }});
  seen.errors = [];
  await fast(page);
  await field(page, 'corpus').fill('handbook');
  await run(page);
  await accept(page);
  await expect(outcome(page)).toHaveText('Paused: 2 answers are needed', {timeout:15000});
  down = true;
  await page.reload();
  await expect(you(page).getByRole('alert')).toContainText("Your last run couldn't be brought back.");
  await expect(you(page).getByRole('button', {name:'Run it'})).toHaveCount(0);
  down = false;
  await you(page).getByRole('button', {name:'Try again'}).click();
  await expect(you(page).getByText('from an example')).toHaveCount(1);
  await expect(outcome(page)).toHaveText('Paused: 2 answers are needed');
});

test('an answer with nothing chosen is said and focused, and space in the step scrolls it', async ({page}) => {
  await open(page, 'context-flows/corpus-check');
  await field(page, 'corpus').fill('handbook');
  await run(page);
  await you(page).getByRole('button', {name:'Answer', exact:true}).click();
  const first = you(page).getByRole('button', {name:'Listed', exact:true});
  await expect(first).toBeFocused();
  await expect(first).toHaveAccessibleDescription(/Choose one/);
  // What is typed outlives a look at the input, in a run of one step too.
  await first.click();
  await you(page).getByLabel('check', {exact:true}).fill('mine');
  await you(page).getByRole('button', {name:'Change it'}).click();
  await you(page).getByRole('button', {name:'Keep the run'}).click();
  await expect(you(page).getByLabel('check', {exact:true})).toHaveValue('mine');
  await accept(page);
  await expect(outcome(page)).toHaveText('Paused: 2 answers are needed', {timeout:15000});
  await it(page).getByRole('group', {name:'This step'}).press('Space');
  await expect(it(page).getByText('step 4 of 4')).toBeVisible();
});
