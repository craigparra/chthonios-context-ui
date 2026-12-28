import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { same } from '../../site/js/flow/json.js';

const {outline, traces} = JSON.parse(await readFile(new URL('../fixtures/flows.json', import.meta.url)))['context-flows/corpus-check'];
const flat = answers => Object.entries(answers ?? {}).flatMap(([key, list]) => list.map(one => ({key, ...one})));
const sameRun = (a, b) => same(a.input, b.input) && flat(a.answers).length === flat(b.answers).length &&
  flat(a.answers).every(one => flat(b.answers).some(other => same(one, other)));
const answersOf = traces.flatMap(t => flat(t.body.answers));
const goodFor = (node, asked) => answersOf.find(one => one.key.endsWith('/' + node) && same(one.in, asked)).out;

// A server whose Producers are now and later. onAsk answers a call, and stored holds the later replies.
async function open(page, {onAsk, onTrace, producers = ['now', 'later']} = {}) {
  const seen = {asked: [], stored: new Map(), looked: 0, errors: []};
  page.on('pageerror', error => seen.errors.push(error.message));
  await page.route('**/iac/**', async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname;
    if (path.endsWith('/outline')) return route.fulfill({json: outline});
    if (path.endsWith('/trace')) {
      const body = request.postDataJSON(), found = traces.find(t => sameRun(t.body, body));
      if (await onTrace?.(route, body)) return;
      return found ? route.fulfill({status: found.status, json: found.reply}) : route.fulfill({status: 400, json: {error: "that isn't what the node gives"}});
    }
    if (path.endsWith('/Producer')) return route.fulfill({json: {metadata: {}, spec: {items: producers.map(name => ({metadata: {name, labels: name === 'later' ? {'flow.chthonios.org/reply': 'later'} : {}}}))}}});
    if (path.includes('/Producer/')) {
      const body = request.postDataJSON(), node = body.headers['x-chth-flow-node'];
      seen.asked.push({verb: path.split('/').at(-1), producer: path.split('/').at(-2), node, id: body.headers['x-chth-flow-call'], headers: body.headers, body: body.body});
      if (await onAsk?.(route, seen.asked.at(-1), seen)) return;
      return route.fulfill({json: path.endsWith('/send') ? {} : goodFor(node, body.body)});
    }
    if (path.endsWith('/FlowAnswer')) {
      seen.looked++;
      const name = url.searchParams.get('w').split(' = ')[1], flow = seen.stored.get(name);
      return route.fulfill({json: {metadata: {}, spec: {items: flow ? [{metadata: {name}, spec: {flow}}] : []}}});
    }
    return route.fulfill({json: {spec: {items: []}}});
  });
  await page.goto('/#profile=primary&section=play&ns=context-flows&flow=corpus-check');
  await you(page).getByLabel('corpus', {exact: true}).fill('handbook');
  await you(page).getByRole('button', {name: 'Run it'}).click();
  await end(page);
  return seen;
}
const you = page => page.getByRole('region', {name: 'What you tell the flow'});
const it = page => page.getByRole('region', {name: 'What the flow does'});
const end = async page => { const last = it(page).getByRole('button', {name: 'Last step'}); if (await last.isEnabled()) await last.click(); };
const pick = (page, name) => you(page).getByRole('combobox', {name: /^Who can answer/}).selectOption(name);
const asks = page => you(page).getByRole('button', {name: 'Ask it'}).click();
const state = page => you(page).getByRole('group', {name: 'Ask a service'}).getByRole('status');
const question = (page, name) => expect(you(page).getByRole('heading', {name: `What does ${name} say?`})).toBeVisible();
const saved = page => page.evaluate(() => JSON.parse(Object.entries(localStorage).find(([key]) => key.startsWith('chthonios.flow.run:'))?.[1] ?? 'null'));

test('a person asks a service, and its reply is the answer', async ({page}) => {
  const seen = await open(page);
  await question(page, 'check-corpus');
  await pick(page, 'now');
  await expect(you(page)).toContainText('This sends the question above to now, which may act on it.');
  await page.waitForTimeout(300);
  expect(seen.asked).toEqual([]);
  await asks(page);
  await expect(you(page)).toContainText('from now call-');
  await end(page);
  await it(page).getByRole('button', {name: 'First step'}).click();
  await end(page);
  expect(seen.asked).toHaveLength(1);
  expect(seen.asked[0]).toMatchObject({verb: 'request', producer: 'now', body: {corpus: 'handbook'},
    headers: {'x-chth-flow-namespace': 'context-flows', 'x-chth-flow-flow': 'corpus-check', 'x-chth-flow-node': 'check-corpus'}});
  expect(seen.asked[0].id).toMatch(/^call-[0-9a-f]{32}$/);
  await page.reload();
  await expect(you(page)).toContainText('from now call-');
  expect(seen.asked).toHaveLength(1);
  expect(seen.errors).toEqual([]);
});

test('a service that fails, or replies with what does not fit, leaves the question open with the reason', async ({page}) => {
  let answer = route => route.fulfill({status: 500, json: {error: 'the service answered 503'}});
  await open(page, {onAsk: async route => { await answer(route); return true; }});
  await pick(page, 'now'); await asks(page);
  await expect(state(page)).toContainText('now gave no answer: the service answered 503');
  for (const [body, says] of [['', 'The reply was empty.'], ['no "way"\nhome', 'The reply is not JSON: no "way" home'], ['{"tag":"Odd"}', "its reply was refused. that isn't what the node gives"]]) {
    answer = route => route.fulfill({body});
    await you(page).getByRole('button', {name: 'Send again'}).click();
    await expect(state(page)).toContainText(says);
    await question(page, 'check-corpus');
  }
  answer = route => route.abort();
  await you(page).getByRole('button', {name: 'Send again'}).click();
  await expect(state(page)).toContainText('reply unknown. It may have acted.');
});

test('a call is saved before it is sent, and after a reload only a person sends it again', async ({page}) => {
  let first;
  const seen = await open(page, {onAsk: async () => { first ??= await saved(page); return true; }});
  await pick(page, 'now'); await asks(page);
  await expect(state(page)).toContainText('Asking now…');
  await expect.poll(() => first?.calls?.[0]?.state).toBe('sent');
  await page.reload();
  await expect(state(page)).toContainText('Sent to now, reply unknown. It may have acted.');
  await page.waitForTimeout(400);
  expect(seen.asked).toHaveLength(1);
  await expect(you(page).getByRole('button', {name: 'Send again'})).toBeEnabled();
});

test('a later reply is looked for by its name, also after a reload', async ({page}) => {
  const seen = await open(page);
  await pick(page, 'later'); await asks(page);
  await expect(state(page)).toContainText('Sent to later. The reply comes later.');
  await expect(it(page)).toContainText('waits for a reply');
  await expect.poll(() => seen.looked).toBeGreaterThan(0);
  await page.reload();
  await expect(state(page)).toContainText('Sent to later. The reply comes later.');
  seen.stored.set(seen.asked[0].id, {asked: 'check-corpus', reply: JSON.stringify(goodFor('check-corpus', {corpus: 'handbook'}))});
  await expect(you(page)).toContainText('from later call-');
  expect(seen.asked).toHaveLength(1);
  expect(seen.asked[0].verb).toBe('send');
  const looked = seen.looked;
  await page.waitForTimeout(2500);
  expect(seen.looked).toBe(looked);
  expect(seen.errors).toEqual([]);
});

test('a later error is shown, and the question stays open', async ({page}) => {
  const seen = await open(page, {onAsk: async (route, asked, all) => { all.stored.set(asked.id, {asked: asked.node, error: 'The service answered 503.'}); }});
  await pick(page, 'later'); await asks(page);
  await expect(state(page)).toContainText('later gave no answer: The service answered 503.');
  expect(seen.asked).toHaveLength(1);
});

test('a later call that may not have left says so, and is looked for', async ({page}) => {
  const seen = await open(page, {onAsk: async route => { await route.abort(); return true; }});
  await pick(page, 'later'); await asks(page);
  await expect(state(page)).toContainText("It isn't known whether later got this: Could not reach");
  await expect.poll(() => seen.looked).toBeGreaterThan(0);
  await expect(state(page)).toContainText("It isn't known whether later got this");
});

test('a half-typed answer to the question that was asked is kept when the reply comes', async ({page}) => {
  const seen = await open(page);
  await pick(page, 'later'); await asks(page);
  await expect(state(page)).toContainText('The reply comes later');
  await you(page).getByRole('button', {name: 'Failed', exact: true}).click();
  const field = you(page).getByLabel('reason', {exact: true});
  await field.pressSequentially('I had ');
  seen.stored.set(seen.asked[0].id, {asked: 'check-corpus', reply: JSON.stringify(goodFor('check-corpus', {corpus: 'handbook'}))});
  await expect(state(page)).toContainText('later has replied.');
  await field.pressSequentially('enough');
  await expect(field).toHaveValue('I had enough');
  await expect(field).toBeFocused();
  await you(page).getByRole('button', {name: 'Use its reply'}).click();
  await expect(you(page)).toContainText('from later call-');
});

test('a call is kept when the flow has changed since', async ({page}) => {
  const seen = await open(page, {onAsk: async () => true});
  await pick(page, 'now'); await asks(page);
  await expect(state(page)).toContainText('Asking now…');
  await page.route('**/outline**', route => route.fulfill({json: {...outline, graph: 'other'}}));
  await page.reload();
  await expect(you(page)).toContainText('You asked');
  await expect(you(page)).toContainText('Sent to now, reply unknown. It may have acted.');
  expect(seen.asked).toHaveLength(1);
});

test('focus stays with a person who asks and forgets by keyboard', async ({page}) => {
  await open(page, {onAsk: async route => { await route.fulfill({status: 500, json: {error: 'down'}}); return true; }});
  await pick(page, 'now');
  await you(page).getByRole('button', {name: 'Ask it'}).press('Enter');
  await expect(state(page)).toContainText('gave no answer');
  await expect(you(page).getByRole('button', {name: 'Send again'})).toBeFocused();
  await you(page).getByRole('button', {name: 'Forget it'}).press('Enter');
  await expect(you(page).getByRole('combobox', {name: /^Who can answer/})).toBeFocused();
});

test('one click sends one call, however often it is clicked while it is out', async ({page}) => {
  const seen = await open(page, {onAsk: async () => true});
  await pick(page, 'now');
  await you(page).getByRole('button', {name: 'Ask it'}).dblclick();
  await you(page).getByRole('button', {name: 'Asking…'}).click({force: true});
  await page.waitForTimeout(300);
  expect(seen.asked).toHaveLength(1);
});

test('a browser that keeps nothing says so before a call is lost', async ({page}) => {
  await page.addInitScript(() => { Storage.prototype.setItem = () => { throw new Error('full'); }; });
  await open(page, {onAsk: async () => true});
  await pick(page, 'now'); await asks(page);
  await expect(you(page)).toContainText("This browser can't keep the call, so a reload loses it.");
});

// The two questions of the handbook, both open at once.
async function both(page, options) {
  const seen = await open(page, options);
  await pick(page, 'now'); await asks(page);
  await expect(you(page)).toContainText('from now call-');
  await end(page);
  return seen;
}
const choice = (page, name) => you(page).getByRole('group', {name: 'Questions'}).getByRole('button', {name});

test('a reply that comes while a person types another answer takes nothing from them', async ({page}) => {
  const seen = await both(page);
  await choice(page, /check-claim/).click();
  await pick(page, 'later'); await asks(page);
  await choice(page, /check-unit/).click();
  await expect(you(page)).toContainText('You asked');
  await you(page).getByRole('button', {name: 'Failed', exact: true}).first().click();
  const field = you(page).getByLabel('reason', {exact: true});
  await field.pressSequentially('it is ');
  const call = seen.asked.at(-1);
  seen.stored.set(call.id, {asked: 'check-claim', reply: JSON.stringify(goodFor('check-claim', call.body))});
  await field.pressSequentially('taking a good while', {delay: 180});
  await expect(you(page)).toContainText('from later call-');
  await expect(field).toHaveValue('it is taking a good while');
  await expect(field).toBeFocused();
  await question(page, 'check-unit');
});

test('two replies that come together both count', async ({page}) => {
  const seen = await both(page);
  for (const name of [/check-claim/, /check-unit/]) { await choice(page, name).click(); await pick(page, 'later'); await asks(page); await expect(state(page)).toContainText('The reply comes later'); }
  for (const call of seen.asked.slice(1)) seen.stored.set(call.id, {asked: call.node, reply: JSON.stringify(goodFor(call.node, call.body))});
  await expect(you(page).getByText(/from later/)).toHaveCount(2, {timeout: 20000});
  expect(seen.errors).toEqual([]);
});

for (const [how, status] of [['refused', 400], ['not reached', 503]]) {
  test(`two replies that are ${how} say why, and are not tried again and again`, async ({page}) => {
    let bad = false, tried = 0;
    const seen = await both(page, {onTrace: async route => { if (!bad) return false; tried++; await route.fulfill({status, json: {error: 'not that'}}); return true; }});
    for (const name of [/check-claim/, /check-unit/]) { await choice(page, name).click(); await pick(page, 'later'); await asks(page); await expect(state(page)).toContainText('The reply comes later'); }
    bad = true;
    for (const call of seen.asked.slice(1)) seen.stored.set(call.id, {asked: call.node, reply: '1'});
    const says = status === 400 ? 'its reply was refused. not that' : "the run couldn't take it";
    await expect(state(page)).toContainText(says);
    await expect(you(page).getByRole('list').filter({hasText: 'check-claim'})).toContainText(says);
    await page.waitForTimeout(800);
    expect(tried).toBe(2);
  });
}

test("another question's reply leaves the message on a refused answer", async ({page}) => {
  let refuse = true;
  const seen = await both(page, {onTrace: async (route, body) => { if (!refuse || !JSON.stringify(body).includes('typed')) return false; await route.fulfill({status: 400, json: {error: 'not typed so'}}); return true; }});
  await choice(page, /check-claim/).click(); await pick(page, 'later'); await asks(page);
  await expect(state(page)).toContainText('The reply comes later');
  await choice(page, /check-unit/).click();
  await you(page).getByRole('button', {name: 'Failed', exact: true}).first().click();
  await you(page).getByLabel('reason', {exact: true}).fill('typed');
  await you(page).getByRole('button', {name: 'Answer', exact: true}).click();
  await expect(you(page)).toContainText('not typed so');
  const call = seen.asked.at(-1);
  seen.stored.set(call.id, {asked: 'check-claim', reply: JSON.stringify(goodFor('check-claim', call.body))});
  await expect(you(page)).toContainText('from later call-');
  await expect(you(page)).toContainText('not typed so');
});

test('a typed answer wins over a later reply', async ({page}) => {
  const seen = await open(page);
  await pick(page, 'later'); await asks(page);
  await expect(state(page)).toContainText('The reply comes later');
  await you(page).getByRole('button', {name: /^Fill in the example/}).first().click();
  await you(page).getByRole('button', {name: 'Answer', exact: true}).click();
  await expect(you(page)).toContainText('from an example');
  seen.stored.set(seen.asked[0].id, {asked: 'check-corpus', reply: '{"tag":"Failed","value":{"reason":"late"}}'});
  await expect(you(page)).toContainText('later has replied.', {timeout: 8000});
  await expect(you(page)).toContainText('not asked in this run');
  await expect(you(page)).toContainText('from an example');
});

test('a cleared run stays cleared when its reply comes', async ({page}) => {
  let release;
  await open(page, {onAsk: async (route, asked) => { await new Promise(done => { release = done; }); await route.fulfill({json: goodFor(asked.node, asked.body)}).catch(() => {}); return true; }});
  await pick(page, 'now'); await asks(page);
  await expect.poll(() => Boolean(release)).toBe(true);
  await you(page).getByRole('button', {name: 'Clear'}).click();
  release();
  await page.waitForTimeout(500);
  await expect(you(page).getByRole('button', {name: 'Run it'})).toBeVisible();
  expect(await saved(page)).toBeNull();
});

test('a reply that comes while the input is edited waits until the person is back', async ({page}) => {
  let release;
  await open(page, {onAsk: async (route, asked) => { await new Promise(done => { release = done; }); await route.fulfill({json: goodFor(asked.node, asked.body)}); return true; }});
  await pick(page, 'now'); await asks(page);
  await expect.poll(() => Boolean(release)).toBe(true);
  await you(page).getByRole('button', {name: 'Change it'}).click();
  await you(page).getByLabel('corpus', {exact: true}).fill('hand');
  release();
  await page.waitForTimeout(500);
  await expect(you(page).getByLabel('corpus', {exact: true})).toHaveValue('hand');
  await you(page).getByRole('button', {name: 'Keep the run'}).click();
  await expect(you(page)).toContainText('from now call-');
});

test('a reply taken back is not taken again', async ({page}) => {
  const seen = await open(page);
  await pick(page, 'now'); await asks(page);
  await expect(you(page)).toContainText('from now call-');
  await you(page).getByRole('button', {name: /^Take back/}).click();
  await question(page, 'check-corpus');
  await page.waitForTimeout(400);
  await expect(you(page)).not.toContainText('from now call-');
  await expect(you(page).getByRole('combobox', {name: /^Who can answer/})).toHaveValue('now');
  expect(seen.asked).toHaveLength(1);
});

test('a flow without Producers is played as before', async ({page}) => {
  await open(page, {producers: []});
  await question(page, 'check-corpus');
  await expect(you(page).getByRole('group', {name: 'Ask a service'})).toHaveCount(0);
});
