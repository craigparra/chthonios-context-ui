import test from 'node:test';
import assert from 'node:assert/strict';
import { discoveryBlocks } from '../site/js/service/discovery.js';
import { splitFrontMatter } from '../site/js/service/documents.js';

const endpoint = 'https://example.test/custom/iac';
const source = endpoint + '/documents/context/DISCOVER.md';
const parse = lines => discoveryBlocks(lines.join('\n'), source, endpoint);
const header = ['| Title | Parent | Namespace | Covers |', '|---|---|---|---|'];

test('map links and descriptions follow the document even when columns move', () => {
  const [intro, list, note] = parse([
    'Start [here](guide.md).', '', '## River studies', '', '<!-- chth-ctx:corpora -->',
    ...header, '| East \\| West | `river` | [`delta`](../delta/2026%20guide.md) | North & South |',
    '<!-- /chth-ctx:corpora -->', '', 'New survey coming soon.'
  ]);
  assert.match(intro.html, /href="guide.md"/);
  assert.deepEqual(list, {heading:'River studies', rows:[{
    index:{apiVersion:'iac.chthonios.org/v1', namespace:'delta', kind:'Document', name:'2026 guide.md'},
    title:'East | West', parent:'river', covers:'North & South'
  }]});
  assert.match(note.html, /New survey/);
});

test('unfamiliar tables and invalid targets fall back to the sanitized Markdown view', () => {
  for (const url of ['https://other.test/custom/iac/documents/acme/index.md','../a%2Fb/file.md','javascript:alert(1)']) {
    const [block] = parse([...header, '| Survey | | [acme](' + url + ') | Tides |']);
    assert.match(block.html, /<table>/);
    assert.equal(block.rows, undefined);
  }
  const [block] = parse(['| Namespace | Title | Covers | Status |', '|---|---|---|---|',
    '| [acme](../acme/index.md) | Survey | Tides | Under review |']);
  assert.match(block.html, /Under review/);
});

test('index metadata is separate from the prose, including with Windows line endings', () => {
  const metadata = 'okf_version: "0.3"\r\ntitle: A map';
  assert.deepEqual(splitFrontMatter('---\r\n'+metadata+'\r\n---\r\n# Start here'), {metadata,body:'# Start here'});
  for (const body of ['---\nJust a divider\n---\nMore', '---\ntitle: Incomplete', '# A map']) {
    assert.deepEqual(splitFrontMatter(body), {metadata:'',body});
  }
});
