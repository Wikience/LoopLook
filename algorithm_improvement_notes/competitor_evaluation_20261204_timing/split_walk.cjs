'use strict';

// Exact coordinate equality only. No orientation, area or validity policy.
function splitClosedWalk(points) {
  const equal = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
  if (!Array.isArray(points) || points.length < 2 || !equal(points[0], points[points.length - 1])) {
    throw new Error('Expected an already closed coordinate walk');
  }
  const stack = [], positions = new Map(), cycles = [];
  const key = p => JSON.stringify(p);
  for (const p of points) {
    const k = key(p);
    if (positions.has(k)) {
      const at = positions.get(k);
      cycles.push([...stack.slice(at), p]);
      for (let i = at + 1; i < stack.length; i++) positions.delete(key(stack[i]));
      stack.length = at + 1;
    } else {
      positions.set(k, stack.length);
      stack.push(p);
    }
  }
  return cycles;
}

module.exports = { splitClosedWalk };

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
