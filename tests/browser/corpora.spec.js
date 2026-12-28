import { test, expect } from '@playwright/test';

const PROV = 'prov.chthonios.org/v1', CONTEXT = 'context.chthonios.org/v1';
const ref = name => ({apiVersion:PROV, kind:'Entity', namespace:'book', name});
const graph = (name, title, parent) => ({apiVersion:PROV, kind:'Entity', metadata:{namespace:'book', name},
  spec:{dcterms:{title, ...(parent && {isPartOf:ref(parent)})}}});
const claim = (name, context) => ({apiVersion:CONTEXT, kind:'Statement', metadata:{namespace:'book', name},
  spec:{subject:name, predicate:'says', object:'something', context:ref(context)}});
const list = items => ({metadata:{count:items.length, size:items.length, continue:false}, spec:{items}});
const book = graph('g-book', 'The book');
const everyClaim = [claim('whole', 'g-book'), claim('king', 'g-kings'), claim('quote', 'g-quoted')];

async function serve(page, graphs, denied = false, parts = [], claims = everyClaim) {
  await page.route('**/iac/**', route => {
    const url = new URL(route.request().url()), path = url.pathname;
    if (path.endsWith('/namespaces/book/Entity')) return denied ? route.fulfill({status:403}) : route.fulfill({json:list(graphs)});
    if (path.endsWith('/namespaces/book/DocumentPart')) return route.fulfill({json:list(parts)});
    if (path.includes('/Entity/')) return route.fulfill({json:graphs.find(item => path.endsWith('/' + item.metadata.name))});
    if (path.endsWith('/kinds/Statement')) {
      const keys = url.searchParams.getAll('w').find(value => value.startsWith('context')).replace(/^context (=|in) /, '').replace(/[()]/g, '').split(',');
      return route.fulfill({json:list(claims.filter(item => keys.includes(PROV + '/book/Entity/' + item.spec.context.name)))});
    }
    return route.fulfill({json:list([])});
  });
}

test('a corpus opens whole, narrows by topic, and Back leaves it', async ({page}) => {
  await serve(page, [graph('g-kings', 'Kings', 'g-book'), book, graph('g-quoted', 'Quoted', 'g-kings')]);
  await page.goto('/#profile=primary&ns=book&section=overview');
  await expect(page.locator('.overview-card').first().locator('li')).toHaveText(['The book']);
  await page.getByRole('navigation', {name:'Namespace'}).getByRole('link', {name:'Named graphs'}).click();
  await expect(page.getByRole('heading', {level:1})).toHaveText('The book');
  await expect(page.locator('.result-summary')).toContainText('of 3');
  const topics = page.getByRole('navigation', {name:'Topics'});
  await expect(topics.getByRole('link')).toHaveText(['Whole corpus', 'Kings', 'Quoted in Kings']);
  await page.getByRole('link', {name:'List', exact:true}).click();
  await expect(page.locator('.entry small')).toHaveText(['book · whole', 'Kings · king', 'Quoted · quote']);
  await topics.getByRole('link', {name:'Kings', exact:true}).click();
  await expect(page.locator('.entry')).toHaveCount(1);
  await expect(page.locator('.breadcrumb')).toContainText('The book');
  await topics.getByRole('link', {name:'Whole corpus'}).click();
  await expect(page.locator('.entry')).toHaveCount(3);
  for (let i = 0; i < 4; i++) await page.goBack();
  await expect(page.locator('.overview-grid')).toBeVisible();
});

test('a corpus with one graph opens with no topics or extra step', async ({page}) => {
  await serve(page, [book]);
  await page.goto('/#profile=primary&ns=book&section=graphs');
  await expect(page.getByRole('heading', {level:1})).toHaveText('The book');
  await expect(page.locator('.result-summary')).toContainText('of 1');
  await expect(page.getByRole('navigation', {name:'Topics'})).toHaveCount(0);
});

test('several corpora are listed once each, with their topic counts', async ({page}) => {
  await serve(page, [book, graph('g-kings', 'Kings', 'g-book'), graph('g-notes', 'Notes')]);
  await page.goto('/#profile=primary&ns=book&section=graphs');
  await expect(page.locator('.entry strong')).toHaveText(['The book', 'Notes']);
  await expect(page.locator('.entry small')).toHaveText(['1 topic', 'One graph']);
});

test('an unreadable graph list says that only one graph is shown', async ({page}) => {
  await serve(page, [book], true);
  await page.goto('/#profile=primary&ns=book&section=statements&graph=' + encodeURIComponent(PROV + '/book/Entity/g-book'));
  await expect(page.locator('.entry')).toHaveCount(1);
  await expect(page.locator('.filter-note')).toContainText('only this graph is shown');
});

test('a corpus narrows by section, and a link to a section opens it', async ({page}) => {
  const essay = {apiVersion:'bibo.chthonios.org/v1', kind:'Article', namespace:'book', name:'essay'};
  const key = name => 'bibo.chthonios.org/v1/book/DocumentPart/' + name;
  const part = (name, title) => ({apiVersion:essay.apiVersion, kind:'DocumentPart', metadata:{namespace:'book', name}, spec:{dcterms:{title, isPartOf:essay}}});
  const from = (name, section) => ({...claim(name, 'g-book'), metadata:{namespace:'book', name, annotations:{'context.chthonios.org/source':key(section)}}});
  const corpus = {...book, spec:{dcterms:{title:'The book', source:essay}}};
  await serve(page, [corpus], false, [part('s01', 'Opening'), part('s02', 'Middle'), part('s03', 'End')], [from('one', 's01'), from('two', 's02'), claim('status', 'g-book')]);
  await page.goto('/#profile=primary&ns=book&section=statements&view=list&graph=' + encodeURIComponent(PROV + '/book/Entity/g-book'));
  await expect(page.locator('.entry small')).toHaveText(['Opening · one', 'Middle · two', 'book · status']);
  const section = page.getByLabel('Section');
  await expect(section.locator('option')).toHaveText(['Every section', 'Opening', 'Middle', 'End']);
  await section.selectOption('Middle');
  await expect(page.locator('.entry')).toHaveCount(1);
  await expect(page.locator('.result-summary')).toContainText('of 1');
  await page.reload();
  await expect(section).toHaveValue(key('s02'));
  await expect(page.locator('.entry small')).toHaveText(['Middle · two']);
  await section.selectOption('End');
  await expect(page.getByText('No claim in this corpus comes from this section.')).toBeVisible();
  await section.selectOption('Every section');
  await expect(page.locator('.entry')).toHaveCount(3);
});
