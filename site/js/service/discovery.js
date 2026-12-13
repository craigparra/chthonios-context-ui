import { marked } from 'marked';
import { CORE } from './resources.js';
import { documentLink, segment, splitFrontMatter } from './documents.js';

export const discoveryMap = { apiVersion: CORE, namespace: 'context', kind: 'Document', name: 'DISCOVER.md' };

// Only enhance the index_corpus table shape. Leave unfamiliar tables, prose and
// hand-edited links in the Markdown reader so changes to the guide stay visible.
function corpusRows(table, sourceURL, endpoint) {
  const columns = table.header.map(cell => cell.text.trim().toLowerCase());
  if (!['namespace', 'title', 'covers'].every(key => columns.includes(key)) ||
      columns.some(key => !['namespace', 'title', 'covers', 'parent'].includes(key))) return null;

  const rows = [];
  for (const cells of table.rows) {
    const cell = key => cells[columns.indexOf(key)];
    const link = cell('namespace').tokens[0];
    if (link?.type !== 'link' || cell('namespace').tokens.length !== 1) return null;
    const index = documentLink(link.href, sourceURL, endpoint);
    if (!index) return null;
    const plain = key => (cell(key)?.tokens ?? []).map(token => token.text).join('');
    const parent = plain('parent');
    if (['title', 'covers', 'parent'].some(key => cell(key)?.tokens.some(token =>
      !['text', 'escape', 'codespan'].includes(token.type)))) return null;
    if (parent && !segment(parent)) return null;
    rows.push({ index, title: plain('title') || index.namespace, covers: plain('covers'), parent });
  }
  return rows;
}

export function discoveryBlocks(markdown, sourceURL, endpoint) {
  const blocks = [];
  let prose = [];
  function flush() {
    if (prose.some(token => token.type !== 'space')) blocks.push({ html: marked.parser(prose) });
    prose = [];
  }
  for (const token of marked.lexer(markdown)) {
    if (token.type === 'html' && /^<!-- \/?chth-ctx:corpora -->\s*$/.test(token.raw)) continue;
    const rows = token.type === 'table' && corpusRows(token, sourceURL, endpoint);
    if (rows) {
      const last = prose.at(-1);
      const heading = last?.type === 'heading' && last.tokens.every(t => t.type === 'text') ? prose.pop().text : '';
      flush();
      blocks.push({ heading: heading || 'Indexed corpora', rows });
    } else {
      prose.push(token);
    }
  }
  flush();
  return blocks;
}

export async function readDiscovery(reader, signal) {
  let response;
  try {
    response = await reader.document(discoveryMap, signal);
  } catch (error) {
    if (error.status === 404) return null;
    throw error;
  }
  const text = await response.text();
  signal.throwIfAborted();
  const sourceURL = reader.documentURL(discoveryMap);
  const blocks = discoveryBlocks(splitFrontMatter(text).body, sourceURL, reader.base);
  return { blocks, sourceURL, endpoint: reader.base };
}
