import { test, expect } from '@playwright/test';

const mapPath = '/iac/documents/context/DISCOVER.md';
const markdown = body => ({contentType:'text/markdown', body});
const guide = [
  '---', 'okf_version: "0.3"', 'title: Map metadata', '---', '',
  '# Vocabularies', '', 'See [the reference](model.md).', '',
  '## Collections', '', '<!-- chth-ctx:corpora -->',
  '| Namespace | Title | Covers | Parent |', '|---|---|---|---|',
  '| [`river-east`](../river-east/guide.md) | East river | Flood records | `river` |',
  '| [`forest`](../forest/index.md) | Woodland | Tree cover | |',
  '<!-- /chth-ctx:corpora -->', '', 'A note from the curator.'
].join('\n');

test('the home page follows the current map and keeps the namespace directory accessible', async ({page}) => {
  let map = guide;
  const requests = [];
  await page.route('**/iac/**', route => {
    const path = new URL(route.request().url()).pathname;
    requests.push(path);
    if (path === mapPath) return route.fulfill(markdown(map));
    if (path === '/iac/documents/context/model.md') return route.fulfill(markdown('Vocabulary reference'));
    if (path === '/iac/documents/river-east/guide.md') return route.fulfill(markdown('---\ntitle: East river\n---\n# What it can answer'));
    if (path.includes('/Document/')) return route.fulfill({status:404});
    return route.fulfill({json:{spec:{items:[]}}});
  });
  await page.goto('/');
  const library = page.getByRole('navigation',{name:'Library'});
  await expect(library.getByRole('link').nth(0)).toHaveText('Discover');
  await expect(library.getByRole('link').nth(1)).toHaveText('Namespaces');
  await expect(page.getByRole('heading',{name:'Discover',exact:true})).toBeVisible();
  await expect(page.getByText('A note from the curator.')).toBeVisible();
  await expect(page.getByText('Map metadata',{exact:false})).toHaveCount(0);
  await expect(page.getByRole('heading',{name:/Collections.*2/})).toBeVisible();
  expect(requests).toEqual([mapPath]);
  await page.getByRole('button',{name:'the reference'}).click();
  await expect(page.getByText('Vocabulary reference')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('/');
  const filter = page.getByRole('searchbox',{name:'Filter corpora'});
  await expect(filter).toBeFocused();
  await filter.fill('flood');
  await expect(page.getByText('Woodland')).toHaveCount(0);
  await page.getByRole('link',{name:'Read index for East river'}).click();
  await expect(page.getByRole('heading',{name:'What it can answer'})).toBeVisible();
  await expect(page.getByText('Document metadata')).toBeVisible();
  await page.goBack();
  await expect(filter).toHaveValue('flood');
  await expect(page.getByRole('link',{name:'river',exact:true})).toHaveAttribute('href',/#profile=local&ns=river&section=overview/);
  await page.getByRole('link',{name:'river-east',exact:true}).click();
  await expect(page.getByRole('heading',{name:'river-east'})).toBeVisible();
  await page.getByRole('link',{name:'Chthonios'}).click();
  await expect(page.getByText('Woodland')).toBeVisible();

  map = guide.replaceAll('forest','coast').replace('Woodland','Coastal surveys').replace('Tree cover','Tides');
  await page.getByRole('button',{name:'Refresh'}).click();
  await expect(page.getByText('Coastal surveys')).toBeVisible();
  await expect(page.getByText('Woodland')).toHaveCount(0);
  await expect(page.getByRole('link',{name:'coast',exact:true})).toHaveAttribute('href',/ns=coast&section=overview/);
  await page.getByRole('link',{name:'Browse all namespaces'}).click();
  await expect(page.getByText('Namespace directory')).toBeVisible();
});

test('missing, forbidden and revised discovery documents stay distinct on a narrow screen', async ({page}) => {
  await page.setViewportSize({width:360,height:720});
  let response = {status:404};
  await page.route('**/iac/**', route => route.fulfill(response));
  await page.goto('/#profile=primary');
  await expect(page.getByText('No discovery map yet')).toBeVisible();
  await expect(page.getByRole('link',{name:'Browse all namespaces'})).toHaveAttribute('href','#profile=primary&section=namespaces');
  response = {status:403};
  await page.getByRole('button',{name:'Refresh'}).click();
  await expect(page.getByRole('alert')).toContainText('403');
  await expect(page.getByText('No discovery map yet')).toHaveCount(0);

  response = markdown('# New reading list\n\n- [Read me](../delta/start.md)\n- [Off site](https://outside.test/file.md)\n\n<script>window.ran=true</script>');
  await page.getByRole('button',{name:'Retry'}).click();
  await expect(page.getByRole('button',{name:'Read me'})).toHaveAttribute('title','delta/start.md');
  await expect(page.getByRole('button',{name:'Off site'})).toHaveCount(0);
  expect(await page.evaluate(()=>window.ran)).toBeUndefined();
  response = markdown(guide);
  await page.getByRole('button',{name:'Refresh'}).click();
  await expect(page.getByText('East river',{exact:true})).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
