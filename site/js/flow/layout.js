// Where everything goes: left to right from the start, with a flow inside a flow opened in place while it runs. A long edge
// passes through a bend in each column it crosses, so that nodes make room for it.
const WIDTH = 150, WIDEST = 270, HEIGHT = 50, COLUMN_GAP = 104, ROW_GAP = 24, LANES = 4;
const FRAME = {left: 30, right: 16, top: 30, bottom: 14, between: 18, more: 20};

const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length;
const widthOf = name => Math.min(WIDEST, Math.max(WIDTH, Math.round(name.length * 7.6 + 28)));
const inRun = (run, id) => id?.startsWith(run.endsWith('#') ? run.slice(0, -1) + '/' : run + '/');

export const findFlow = (outline, name) => outline.flows.find(flow => flow.name === name);

// Draws a flow as it stands at a step of a plan. With no plan nothing has run.
export function layout(outline, plan, {beat = -1, selected = null} = {}) {
  const drawn = {items: [], frames: [], lanes: [], links: [], width: 0, height: 0};
  const top = arrange(outline, plan, beat, selected, outline.flow, '#');
  flatten(top, 0, 0, null, drawn);
  return Object.assign(drawn, {width: top.width, height: top.height});
}

function isOpen(plan, beat, visit) {
  if (!visit || !plan.children(visit.id).length || beat <= plan.beatOf(visit.id)) return false;
  // At the last step a flow stays open while something in it needs an answer.
  return beat <= plan.endOf(visit.id) || (beat === plan.total - 1 &&
    [...plan.waiting].some(id => id.startsWith(visit.id + '/') || id.startsWith(visit.id + '#')));
}

function shownRuns(runs, selected) {
  const numbered = runs.map((run, i) => ({run, number: i + 1}));
  const followed = numbered.slice(LANES).find(({run}) => inRun(run, selected));
  return followed ? [...numbered.slice(0, LANES - 1), followed] : numbered.slice(0, LANES);
}

function arrange(outline, plan, beat, selected, name, run) {
  const flow = findFlow(outline, name);
  const played = (plan?.runs.get(run) ?? []).filter(visit => plan.beatOf(visit.id) <= beat);
  const items = new Map();
  const add = (key, item, title, visit) => {
    const box = {id: run + '/' + key, run, w: widthOf(title), h: HEIGHT, ...item};
    if (title && item.inner && isOpen(plan, beat, visit)) openFrame(box, item.inner, visit);
    items.set(key, box);
  };
  function openFrame(box, inner, visit) {
    const runs = plan.children(visit.id);
    let y = FRAME.top;
    box.lanes = shownRuns(runs, selected).map(({run: child, number}) => {
      const lane = {number, y, flow: arrange(outline, plan, beat, selected, inner, child)};
      y += lane.flow.height + FRAME.between;
      return lane;
    });
    box.more = runs.length - box.lanes.length;
    box.count = runs.length;
    box.w = Math.max(...box.lanes.map(lane => lane.flow.width)) + FRAME.left + FRAME.right;
    box.h = y - FRAME.between + FRAME.bottom + (box.more ? FRAME.more : 0);
  }

  for (const node of flow.nodes) {
    const visits = played.filter(visit => visit.node === node.name), last = visits.at(-1);
    add(node.name, {node, visits, last, inner: node.runs, start: run === '#' && node.name === flow.start,
      waiting: Boolean(last && plan.waiting.has(last.id)),
      state: !last ? 'idle' : plan.beatOf(last.id) === beat ? 'now' : 'seen'}, node.name, last);
  }

  const links = [];
  for (const edge of flow.edges) {
    const visit = played.findLast(one => one.edge === edge.name), left = Boolean(visit) && beat > plan.beatOf(visit.id);
    const hot = left && beat === plan.beatOf(visit.id) + 1, spent = Boolean(visit?.bound?.otherwise);
    const shown = played.findLast(one => one.node === edge.from);
    const refused = shown?.edge !== edge.name && shown?.guards?.find(guard => guard.edge === edge.name)?.holds === false;
    const link = (from, to, label, more) => links.push({id: `${run}/${edge.name}/${label}`, from, to, label, refused: false,
      taken: false, hot: false, ...more});
    const token = visit?.out?.tag;
    if (edge.via) {
      const key = '~' + edge.name, gone = left && !spent, done = gone && beat > plan.endOf(visit.id);
      add(key, {via: edge, inner: edge.via, visits: visit ? [visit] : [], last: visit, waiting: false,
        count: visit ? plan.children(visit.id).length : 0, state: gone ? 'seen' : 'idle'}, edge.via, visit);
      link(edge.from, key, 'each', {taken: gone, hot: hot && !spent, refused, token});
      link(key, edge.to, edge.name, {taken: done, hot: done && beat === plan.endOf(visit.id) + 1, token: 'all'});
    } else link(edge.from, edge.to, edge.name, {taken: left && !spent, hot: hot && !spent, refused, token});
    if (edge.otherwise) link(edge.from, edge.otherwise, 'otherwise', {taken: left && spent, hot: hot && spent, token});
  }
  return place(flow.start, run, items, links);
}

function place(start, run, items, links) {
  const names = [...items.keys()];
  // An edge that comes back to a node it is reached from is drawn underneath, and has no say in the columns.
  const met = new Set(), open = new Set();
  function walk(name) {
    met.add(name); open.add(name);
    for (const link of links) if (link.from === name) {
      if (open.has(link.to)) link.back = true;
      else if (!met.has(link.to)) walk(link.to);
    }
    open.delete(name);
  }
  for (const name of [start, ...names]) if (!met.has(name)) walk(name);

  const forward = links.filter(link => !link.back), rank = new Map(names.map(name => [name, 0]));
  for (let again = true; again;) {
    again = false;
    for (const {from, to} of forward) if (rank.get(to) <= rank.get(from)) { rank.set(to, rank.get(from) + 1); again = true; }
  }

  const columns = [], pairs = [];
  const put = (name, column) => (columns[column] ??= []).push(name);
  for (const name of names) put(name, rank.get(name));
  for (const [i, link] of forward.entries()) {
    const path = [link.from];
    for (let column = rank.get(link.from) + 1; column < rank.get(link.to); column++) {
      const bend = `.${i}.${column}`;
      items.set(bend, {id: run + '/' + bend, run, w: 0, h: 12, bend: true});
      put(bend, column);
      path.push(bend);
    }
    path.push(link.to);
    link.bends = path.slice(1, -1);
    for (let j = 1; j < path.length; j++) pairs.push([path[j - 1], path[j]]);
  }
  const before = new Map(), after = new Map();
  for (const [from, to] of pairs) {
    after.set(from, [...(after.get(from) ?? []), to]);
    before.set(to, [...(before.get(to) ?? []), from]);
  }
  const beside = (name, left) => (left ? before : after).get(name) ?? [];
  const sweep = (rounds, visit) => {
    for (let round = 0; round < rounds; round++) {
      const left = round % 2 === 0;
      for (const column of left ? columns : [...columns].reverse()) visit(column, left);
    }
  };

  // Put each node near those it is joined to, first in order and then in height.
  const order = new Map();
  const number = column => column.forEach((name, i) => order.set(name, (i + .5) / column.length));
  columns.forEach(number);
  sweep(6, (column, left) => {
    const want = new Map(column.map(name => [name, beside(name, left).length ? mean(beside(name, left).map(n => order.get(n))) : order.get(name)]));
    column.sort((a, b) => want.get(a) - want.get(b));
    number(column);
  });
  const middle = new Map(), half = name => items.get(name).h / 2;
  const settle = (column, want) => {
    const got = [];
    column.forEach((name, i) => got.push(i ? Math.max(want[i], got[i - 1] + half(column[i - 1]) + half(name) + ROW_GAP) : want[i]));
    const shift = mean(want.map((value, i) => value - got[i]));
    column.forEach((name, i) => middle.set(name, got[i] + shift));
  };
  for (const column of columns) settle(column, column.map(() => 0));
  sweep(8, (column, left) => settle(column, column.map(name =>
    beside(name, left).length ? mean(beside(name, left).map(n => middle.get(n))) : middle.get(name))));

  let x = 0;
  for (const column of columns) {
    const width = Math.max(...column.map(name => items.get(name).w));
    for (const name of column) items.get(name).x = x + (width - items.get(name).w) / 2;
    x += width + COLUMN_GAP;
  }
  const highest = Math.min(...[...items.keys()].map(name => middle.get(name) - half(name)));
  for (const [name, item] of items) item.y = middle.get(name) - half(name) - highest;

  const twins = Map.groupBy(links, link => link.from + '>' + link.to);
  for (const together of twins.values()) together.forEach((link, i) => { link.bow = (i - (together.length - 1) / 2) * 52; });
  const lowest = Math.max(...[...items.values()].map(item => item.y + item.h));
  return {run, items, links, width: x - COLUMN_GAP, height: lowest + (links.some(link => link.back) ? 40 : 0)};
}

function flatten({run, items, links}, x, y, host, drawn) {
  for (const item of items.values()) {
    const box = {...item, x: x + item.x, y: y + item.y, host};
    delete box.lanes;
    if (!item.lanes) { drawn.items.push(box); continue; }
    // An open flow is a frame. Its edges still start and end at it, so it keeps its place among the items as a bend does.
    drawn.items.push({...box, bend: true});
    drawn.frames.push({...box, title: item.inner, each: Boolean(item.via), lanes: item.lanes.map(lane => ({number: lane.number, y: box.y + lane.y}))});
    for (const lane of item.lanes) flatten(lane.flow, box.x + FRAME.left, box.y + lane.y, box.id, drawn);
  }
  for (const link of links) {
    drawn.links.push({...link, from: run + '/' + link.from, to: run + '/' + link.to, bends: (link.bends ?? []).map(bend => run + '/' + bend)});
  }
}

// The SVG path of a link, from where its ends and bends are now.
export function pathOf(link, places) {
  const from = places.get(link.from), to = places.get(link.to);
  if (link.back) {
    const y = Math.max(from.y + from.h, to.y + to.h) + 42, a = from.x + from.w / 2, b = to.x + to.w / 2;
    const spread = link.from === link.to ? 22 : 0;
    return `M${a + spread},${from.y + from.h} C${a + spread},${y} ${b - spread},${y} ${b - spread},${to.y + to.h + 5}`;
  }
  let x = from.x + from.w, y = from.y + from.h / 2, path = `M${x},${y}`;
  for (const stop of [...link.bends.map(bend => places.get(bend)), to]) {
    const nextX = stop === to ? to.x - 6 : stop.x, nextY = stop.y + stop.h / 2, bend = (nextX - x) / 2;
    path += ` C${x + bend},${y + link.bow} ${nextX - bend},${nextY + link.bow} ${nextX},${nextY}`;
    x = nextX; y = nextY;
  }
  return path;
}

const between = (value, least, most) => least > most ? (least + most) / 2 : Math.min(Math.max(value, least), most);

// All of the drawing when that can be read, and otherwise a closer view of what is playing.
export function cameraFor({width, height, items}, stage, {whole = false} = {}) {
  const w = Math.max(width, 1), h = Math.max(height, 1);
  let k = Math.max(.05, Math.min((stage.width - 56) / w, (stage.height - 64) / h, 1.2)), x = w / 2, y = h / 2;
  if (!whole && k < .82) {
    k = .82;
    const boxes = items.filter(item => !item.bend);
    const live = boxes.filter(item => item.state === 'now' || item.waiting), focus = live.length ? live : boxes.filter(item => item.start);
    if (focus.length) {
      const middle = (low, size) => (Math.min(...focus.map(item => item[low])) + Math.max(...focus.map(item => item[low] + item[size]))) / 2;
      const across = stage.width / 2 / k - 24, down = stage.height / 2 / k - 26;
      x = between(middle('x', 'w'), across, w - across);
      y = between(middle('y', 'h'), down, h - down);
    }
  }
  return {x: stage.width / 2 - x * k, y: stage.height / 2 - y * k - 4, k};
}
