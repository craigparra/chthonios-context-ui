// Which step each visit of a trace plays at. The runs that a visit starts begin one step after it and play together, and the
// next visit of its own run waits for the longest of them.
const TOP = '#';
export const runOf = visit => (visit.parent ?? '') + '#' + (visit.element ?? '');

export function schedule(trace) {
  const runs = new Map(), inner = new Map(), beats = new Map(), ends = new Map(), steps = [];
  for (const visit of trace.visits) {
    const run = runOf(visit);
    if (runs.has(run)) runs.get(run).push(visit);
    else {
      runs.set(run, [visit]);
      if (visit.parent != null) inner.has(visit.parent) ? inner.get(visit.parent).push(run) : inner.set(visit.parent, [run]);
    }
  }
  const children = id => inner.get(id) ?? [];
  // Plays a run from a step, and gives the step after it.
  function play(run, step) {
    for (const visit of runs.get(run) ?? []) {
      beats.set(visit.id, step);
      (steps[step] ??= []).push(visit);
      step++;
      const from = step;
      for (const child of children(visit.id)) step = Math.max(step, play(child, from));
      ends.set(visit.id, step - 1);
    }
    return step;
  }
  const total = play(TOP, 0);
  return {
    total, runs, children,
    beatOf: id => beats.get(id),
    endOf: id => ends.get(id),
    at: step => steps[step] ?? [],
    waiting: new Set(trace.pending.flatMap(pending => pending.visits)),
  };
}
