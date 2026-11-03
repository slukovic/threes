// Regression test for the renderer hang (docs/hang-analysis.md).
// Runs the engine's own BalancedBST, iterator and Batcher.geometry_compare, extracted from
// src/Threes.js, through the same remove -> re-key -> insert cycle Geometry.refresh() performs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from '@babel/parser';
import _traverse from '@babel/traverse';
import _generate from '@babel/generator';

const traverse = _traverse.default ?? _traverse;
const generate = _generate.default ?? _generate;
const read = p => readFileSync(new URL(p, import.meta.url), 'utf8');

const G = 'phoenix_geometry_GeometryKey_phoenix_geometry_Geometry';
const CLASSES = [`BalancedBST_${G}`, `BalancedBSTNode_${G}`, `BalancedBSTIterator_${G}`];

function loadEngine() {
  const ast = parse(read('../src/Threes.js'), { sourceType: 'script' });
  const parts = [];
  let compare;
  traverse(ast, {
    VariableDeclarator(p) {
      if (CLASSES.includes(p.node.id.name)) parts.push(`var ${p.node.id.name} = ${generate(p.node.init).code};`);
    },
    AssignmentExpression(p) {
      const { left } = p.node;
      if (left.type === 'MemberExpression' && left.property.name === 'prototype' && CLASSES.includes(left.object.name)) {
        parts.push(`${generate(p.node).code};`);
      }
    },
    ObjectProperty(p) {
      if (p.node.key.name === 'geometry_compare') compare = generate(p.node.value).code;
    },
  });
  assert.equal(parts.length, 6, 'expected 3 constructors + 3 prototypes');
  assert.ok(compare, 'Batcher.geometry_compare not found');
  return new Function(`${parts.join('\n')}\nreturn [${CLASSES.join(', ')}, ${compare}];`)();
}

function originalCompare() {
  const min = read('../original/Threes.min.js');
  const start = min.indexOf('geometry_compare:') + 'geometry_compare:'.length;
  return new Function(`return ${min.slice(start, min.indexOf(',list_geometry:', start))}`)();
}

// Same-depth/texture sprites re-keyed repeatedly; timestamps tie as they do within one frame.
function simulate(BST, Iterator, compare, trials = 2000) {
  const tex = { id: 1 }, shader = { id: 1 };
  let seed = 1;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const failures = { loops: 0, crashes: 0, wrongCount: 0 };
  for (let trial = 0; trial < trials; trial++) {
    const tree = new BST(compare), n = 3 + Math.floor(rnd() * 30), keys = [];
    let now = 1, seq = 0;
    try {
      for (let i = 0; i < n; i++) {
        const k = { uuid: 'g' + i, depth: 3, shader, texture: tex, primitive_type: 4, clip: false, timestamp: now, sequence: ++seq };
        keys.push(k);
        if (rnd() < 0.3) now += 0.016;
        if (tree.find(k) == null) tree.insert(k, k);
      }
      for (let step = 0; step < 40; step++) {
        if (rnd() < 0.5) now += 0.0001;
        const k = keys[Math.floor(rnd() * n)];
        tree.remove(k);
        k.timestamp = now;
        k.sequence = seq; // refresh_key() copies the shared counter, so sequences tie too
        if (tree.find(k) == null) tree.insert(k, k);
      }
      const it = new Iterator(tree);
      let count = 0;
      while (it.hasNext() && count < 10000) { it.next(); count++; }
      if (count >= 10000) failures.loops++;
      else if (count !== n) failures.wrongCount++;
    } catch {
      failures.crashes++;
    }
  }
  return failures;
}

const [BST, , Iterator, fixedCompare] = loadEngine();

test('shipped comparator corrupts the geometry tree (baseline)', () => {
  const f = simulate(BST, Iterator, originalCompare());
  assert.ok(f.loops > 0, `expected endless iterations with the original comparator, got ${JSON.stringify(f)}`);
});

test('src/Threes.js comparator keeps the geometry tree consistent', () => {
  assert.deepEqual(simulate(BST, Iterator, fixedCompare), { loops: 0, crashes: 0, wrongCount: 0 });
});

test('src/Threes.js comparator is antisymmetric on full ties', () => {
  const a = { uuid: 'a', depth: 3, timestamp: 1, sequence: 5, primitive_type: 4, clip: false };
  const b = { ...a, uuid: 'b' };
  assert.equal(Math.sign(fixedCompare(a, b)), -Math.sign(fixedCompare(b, a)));
  assert.notEqual(fixedCompare(a, b), 0);
});
