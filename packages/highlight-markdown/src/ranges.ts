import type { Token, ScanContext } from "@koumatsumoto/miru-highlight";
export interface Candidate extends Token {
  priority: number;
}

// A sweep with a max-heap makes nested source ranges nonoverlapping. Expired
// candidates can remain in the heap until they would become the winner.
export function emitRanges(ranges: Candidate[], emit: ScanContext["emit"]) {
  ranges.sort((a, b) => a.from - b.from || b.priority - a.priority);
  const heap: Candidate[] = [];
  const wins = (a: Candidate, b: Candidate) =>
    a.priority > b.priority || (a.priority === b.priority && a.from > b.from);
  function insert(item: Candidate) {
    let i = heap.length;
    heap.push(item);
    while (i > 0) {
      const parent = (i - 1) >>> 1;
      if (!wins(item, heap[parent])) break;
      heap[i] = heap[parent];
      i = parent;
    }
    heap[i] = item;
  }
  function remove() {
    const item = heap.pop()!;
    if (!heap.length) return;
    let i = 0;
    while (i * 2 + 1 < heap.length) {
      let child = i * 2 + 1;
      if (heap[child + 1] && wins(heap[child + 1], heap[child])) child++;
      if (!wins(heap[child], item)) break;
      heap[i] = heap[child];
      i = child;
    }
    heap[i] = item;
  }
  let i = 0;
  let from = 0;
  while (i < ranges.length || heap.length) {
    while (i < ranges.length && ranges[i].from <= from) insert(ranges[i++]);
    while (heap[0]?.to <= from) remove();
    const best = heap[0];
    const to = Math.min(best?.to ?? Infinity, ranges[i]?.from ?? Infinity);
    if (best) emit(from, to, best.kind);
    from = to;
  }
}
