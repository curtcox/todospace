/** A queue that gives the first by an order. */
export class Heap<T> {
  private readonly items: T[] = [];
  private readonly before: (a: T, b: T) => boolean;
  constructor(before: (a: T, b: T) => boolean) {
    this.before = before;
  }
  get first(): T | undefined {
    return this.items[0];
  }
  push(item: T): void {
    const { items, before } = this;
    let at = items.length;
    for (;;) {
      const up = (at - 1) >> 1;
      const parent = items[up];
      if (at === 0 || parent === undefined || !before(item, parent)) break;
      items[at] = parent;
      at = up;
    }
    items[at] = item;
  }
  pop(): T | undefined {
    const { items, before } = this;
    const top = items[0];
    const last = items.pop();
    if (last === undefined || items.length === 0) return top;
    let at = 0;
    for (;;) {
      let next = 2 * at + 1;
      let child = items[next];
      const right = items[next + 1];
      if (child !== undefined && right !== undefined && before(right, child)) {
        child = right;
        next++;
      }
      if (child === undefined || !before(child, last)) break;
      items[at] = child;
      at = next;
    }
    items[at] = last;
    return top;
  }
}
