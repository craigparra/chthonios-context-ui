import { test, expect } from '@playwright/test';

const core = 'iac.chthonios.org/v1';
const skos = 'skos.chthonios.org/v1';
const context = 'context.chthonios.org/v1';
const statement = {apiVersion:context,kind:'Statement',namespace:'corpus',name:'claim-1'};
const term = {apiVersion:skos,kind:'Concept',namespace:'terms',name:'obligation'};
const manifest = (r,spec) => ({apiVersion:r.apiVersion,kind:r.kind,metadata:{name:r.name,namespace:r.namespace},spec});
const claim = manifest(statement,{subject:term,predicate:'describes',object:{value:'A duty',language:'en'}});
claim.metadata.annotations = {'context.chthonios.org/evidence':'The duty is recorded in section 1.'};

function listing(items, count = items.length, offset = 0) {
  return {kind:'ResourceList',metadata:{count,offset,size:items.length,continue:offset+items.length<count},spec:{items}};
}
const exampleNS = manifest({apiVersion:core,kind:'Namespace',namespace:'default',name:'corpus'},{});

test('challenge, correction, denial and clearing protected content', async ({page}) => {
  const methods = [];
  const attempts = [];
  await page.route('**/iac/**', async route => {
    const request = route.request(), url = new URL(request.url());
    methods.push(request.method());
    if (url.pathname.endsWith('/Namespace') || url.pathname.endsWith('/documents/context/DISCOVER.md')) {
      attempts.push(await request.headerValue('authorization'));
      if (attempts.at(-1) !== 'Basic ' + Buffer.from('reader:pass').toString('base64')) {
        return route.fulfill({status:401,headers:{'WWW-Authenticate':'Bearer, Basic realm="Library"'}});
      }
      return route.fulfill({json:listing([exampleNS])});
    }
    return route.fulfill({status:403,headers:{'WWW-Authenticate':'Basic realm="Library"'}});
  });
  await page.goto('/#profile=primary&section=namespaces');
  const login = page.getByRole('dialog');
  await expect(login).toContainText('Library');
  await login.getByLabel('Username').fill('reader');
  await login.getByLabel('Password').fill('bad');
  await login.getByRole('button',{name:'Sign in'}).click();
  await expect(login.getByRole('alert')).toContainText('rejected');
  await login.getByLabel('Username').fill('reader');
  await login.getByLabel('Password').fill('pass');
  await login.getByRole('button',{name:'Sign in'}).click();
  await expect(page.locator('.entry')).toHaveText('corpus');
  await page.locator('.entry').click();
  await page.getByRole('link',{name:'Resources',exact:true}).click();
  await expect(page.locator('.collection').getByRole('alert')).toContainText('403');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.locator('.endpoint').click();
  await page.getByRole('button',{name:'Sign out'}).click();
  await expect(login.getByLabel('Username')).toBeVisible();
  await login.getByRole('button',{name:'Close dialog'}).click();
  await expect(page.locator('.entry')).toHaveCount(0);
  await expect(page.getByRole('alert')).toContainText('cancelled');
  expect(attempts[0]).toBeNull();
  expect(attempts.at(-1)).toBeNull();
  expect([...new Set(methods)]).toEqual(['GET']);
  expect(await page.evaluate(()=>JSON.stringify({...localStorage}))).not.toContain('reader:pass');
});

test('read a claim, follow its term across namespaces and restore selection from a shared link', async ({page}) => {
  const calls = [], errors = [];
  page.on('pageerror', error=>errors.push(error.message));
  await page.route('**/iac/**', route => {
    const r=route.request(), url=new URL(r.url());
    calls.push([r.method(),url.pathname,url.searchParams.get('apiVersion')]);
    const path=url.pathname;
    if (path.endsWith('/Statement/claim-1')) return route.fulfill({json:claim});
    if (path.endsWith('/Concept/obligation')) return route.fulfill({json:manifest(term,{skos:{prefLabel:{value:'Obligation',language:'en'}}})});
    if (path.endsWith('/namespaces/corpus/Statement')) return route.fulfill({json:listing([claim])});
    return route.fulfill({json:listing([])});
  });
  await page.goto('/#profile=primary&ns=corpus&section=statements');
  await page.locator('.entry').click();
  await expect(page.locator('blockquote')).toContainText('recorded in section 1');
  const saved = page.url();
  await page.getByRole('button',{name:'terms:obligation',exact:true}).first().click();
  await expect(page.locator('.ins-header h2')).toHaveText('Obligation');
  await page.goBack();
  await expect(page).toHaveURL(saved);
  await page.reload();
  await expect(page.locator('blockquote')).toContainText('recorded in section 1');
  await page.getByRole('link',{name:'Graph',exact:true}).click();
  await expect(page.locator('canvas').first()).toBeVisible();
  await expect(page.locator('blockquote')).toBeVisible();
  expect(calls).toContainEqual(['GET','/iac/namespaces/terms/Concept/obligation',skos]);
  expect(errors).toEqual([]);
});

test('appearance persists and navigation works on a narrow screen', async ({page}) => {
  await page.setViewportSize({width:370,height:730});
  await page.route('**/iac/**', route => route.fulfill({json:listing([exampleNS])}));
  await page.goto('/#profile=primary&section=namespaces');
  await page.getByRole('button',{name:'Toggle navigation'}).click();
  await page.getByRole('button',{name:'Appearance'}).click();
  await page.getByRole('combobox',{name:'Theme',exact:true}).selectOption('crisp');
  await page.getByRole('combobox',{name:'Color mode',exact:true}).selectOption('dark');
  await page.keyboard.press('Escape');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme','crisp');
  await expect(page.locator('html')).toHaveAttribute('data-mode','dark');
  await expect(page.locator('.entry')).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test('browse a corpus source published as a BIBO Article', async ({page}) => {
  const version = 'bibo.chthonios.org/v1';
  const article = manifest({kind:'Article',apiVersion:version,namespace:'corpus',name:'essay'}, {dcterms:{title:'The original essay'}});
  await page.route('**/iac/**', route => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/Article') && url.searchParams.get('apiVersion')===version) return route.fulfill({json:listing([article])});
    if (url.pathname.endsWith('/Article/essay')) return route.fulfill({json:article});
    return route.fulfill({json:listing([])});
  });
  await page.goto('/#profile=primary&ns=corpus&section=documents');
  await page.getByLabel('Document type').selectOption('Article');
  await page.locator('.entry').filter({hasText:'The original essay'}).click();
  await expect(page.locator('.ins-header h2')).toHaveText('The original essay');
  await page.reload();
  await expect(page.getByLabel('Document type')).toHaveValue('Article');
  await expect(page.locator('.ins-header h2')).toHaveText('The original essay');
});

test('an unknown shared endpoint can be recovered from the connection dialog', async ({page}) => {
  const endpoints = [];
  await page.route('**/iac/**', route => {
    endpoints.push(route.request().url());
    return route.fulfill({contentType:'text/markdown',body:'# A new map'});
  });
  await page.goto('/#profile=missing&section=namespaces');
  await expect(page.getByRole('alert')).toContainText('Unknown endpoint profile');
  expect(endpoints).toEqual([]);
  await page.locator('.endpoint').click();
  await page.getByRole('combobox',{name:'Endpoint'}).selectOption('primary');
  await expect(page.getByRole('heading',{name:'A new map'})).toBeVisible();
  expect(endpoints.map(url => new URL(url).pathname)).toEqual(['/iac/documents/context/DISCOVER.md']);
});
