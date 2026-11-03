# Renderer hang: analysis and fix

## Symptom
On play.threesgame.com the game occasionally freezes completely (no input, no animation, tab
unresponsive), on every browser. It typically happens while a card slides in, e.g. a bonus card.

## Evidence
* Live Chrome DevTools Protocol sampling of two real hangs: every sample was inside
  `Batcher.batch` (`get_world ← batch ← render ← … ← requestAnimationFrame`), refilling the
  vertex buffer with the same quads over and over.
* `tools/repro.mjs --original` (automated play in headless Edge): 7/7 runs hung after 16–480
  moves with the same stack. With the fix: 0 hangs in 2 × 10 min (~5,900 moves, 76 games).
* `test/renderer-order.test.mjs`: the engine's own tree code with the shipped comparator produces
  endless iterations, crashes and lost sprites; with the fix, none.

## Root cause
The luxe engine (Haxe, alpha) keeps every visible geometry in a red-black tree (`BalancedBST`)
ordered by `Batcher.geometry_compare`: depth → shader → texture → primitive → clip → timestamp →
sequence. The shipped build ends with:

```js
return t.timestamp < e.timestamp ? -1
     : t.timestamp >= e.timestamp ? 1      // ties return 1 in both directions
     : t.sequence < e.sequence ? -1 : t.sequence > e.sequence ? 1 : 1;  // unreachable
```

1. `>=` makes two sprites with equal keys each "greater" than the other, so the comparator is
   not antisymmetric.
2. Even with `>`, the tiebreak doesn't help: `Geometry.refresh_key()` sets
   `key.sequence = Batcher._sequence_key` (the shared global counter), so every re-keyed sprite
   has the same sequence, and the final fallback is again `return 1`.
3. Ties are common: `Geometry.refresh()` (called on texture/depth/shader/clip changes) re-keys a
   sprite with `timestamp = performance.now()`, which browsers coarsen, so sprites changed in the
   same frame share a timestamp. Cards and next-card previews share depth and texture.

With an inconsistent comparator, `find`/`remove` miss nodes and rotations leave the tree out of
order. `BalancedBSTIterator.update_next` then finds an earlier node as "successor", and
`Batcher.batch` (`for (it = new Iterator(tree); it.hasNext(); )`) never terminates.

## Fix (in `src/Threes.js`, applied by `tools/deobfuscate.mjs`)
Make the order total by falling back to the unique geometry uuid (equal uuids already return 0):

```js
return t.timestamp < e.timestamp ? -1 : t.timestamp > e.timestamp ? 1
     : t.sequence < e.sequence ? -1 : t.sequence > e.sequence ? 1
     : t.uuid < e.uuid ? -1 : 1;
```

## Upstream
The engine is archived at github.com/snowkit/old-haxe-alpha (no longer maintained). Its last
version avoids the bug (`refresh_key()` keeps the unique sequence and the comparator uses `>`).
Threes web ships an older snapshot, so the fix belongs in the game build: report it to the
Threes developers (Sirvo) with the one-line patch above.
