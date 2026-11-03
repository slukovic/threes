// Turns the shipped, minified Threes bundle into a readable, editable source file.
//
//   node tools/deobfuscate.mjs [--force]
//
// Input : original/Threes.min.js  (untouched copy of http://play.threesgame.com/Threes.min.js)
// Output: src/Threes.js           (what the local server runs; edit this file)
//
// Steps (all semantics-preserving):
//   1. Apply the renderer hang fix (see docs/hang-analysis.md).
//   2. Rename minified class identifiers to their Haxe names. Haxe registers every class as
//      $hxClasses["pkg.Name"] = X, which tells us the original name of each X.
//   3. Name the Haxe runtime helpers ($extend, $bind, $iterator) and expose window.$hxClasses.
//   4. Expand minifier idioms: `a, b;` -> statements, `a && b;` -> if, `c ? a : b;` -> if/else,
//      `return a, b` -> `a; return b`, `!0`/`!1` -> true/false, and add braces to bodies.
//   5. Pretty-print with prettier.
// Local variable names (t, e, i, ...) cannot be recovered and are left as is.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from '@babel/parser';
import _traverse from '@babel/traverse';
import _generate from '@babel/generator';
import * as t from '@babel/types';
import * as prettier from 'prettier';

const traverse = _traverse.default ?? _traverse;
const generate = _generate.default ?? _generate;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const input = path.join(root, 'original', 'Threes.min.js');
const output = path.join(root, 'src', 'Threes.js');

if (existsSync(output) && !process.argv.includes('--force')) {
  console.error(`${path.relative(root, output)} exists and may contain edits. Re-run with --force to overwrite.`);
  process.exit(1);
}

// 1. Renderer hang fix: Batcher.geometry_compare must be a strict total order.
const BUG = 't.timestamp<e.timestamp?-1:t.timestamp>=e.timestamp?1:t.sequence<e.sequence?-1:t.sequence>e.sequence?1:1}';
const FIX = 't.timestamp<e.timestamp?-1:t.timestamp>e.timestamp?1:t.sequence<e.sequence?-1:t.sequence>e.sequence?1:t.uuid<e.uuid?-1:1}';
let code = readFileSync(input, 'utf8');
if (code.split(BUG).length !== 2) throw new Error('hang-fix patch target not found exactly once');
code = code.replace(BUG, FIX);

const ast = parse(code, { sourceType: 'script' });

// Every identifier name in the program; new names must not collide with any of them (no shadowing).
const taken = new Set();
traverse(ast, { Identifier(p) { if (p.isReferencedIdentifier() || p.isBindingIdentifier()) taken.add(p.node.name); } });
const claim = name => {
  let n = name, i = 2;
  while (taken.has(n)) n = `${name}_${i++}`;
  taken.add(n);
  return n;
};

// 2. Find the $hxClasses registry: the binding most often used as  R["pkg.Class"] = X / R.Class = X.
const tally = new Map();
const registrations = [];
traverse(ast, {
  AssignmentExpression(p) {
    const { left, right } = p.node;
    if (p.node.operator !== '=' || !t.isMemberExpression(left) || !t.isIdentifier(left.object) || !t.isIdentifier(right)) return;
    const key = left.computed ? (t.isStringLiteral(left.property) ? left.property.value : null) : left.property.name;
    if (!key || !/^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*$/.test(key)) return;
    const reg = p.scope.getBinding(left.object.name);
    const cls = p.scope.getBinding(right.name);
    if (!reg || !cls || cls.kind === 'param' || cls.scope !== reg.scope) return;
    tally.set(reg, (tally.get(reg) ?? 0) + 1);
    registrations.push({ reg, cls, key });
  },
});
const registry = [...tally].sort((a, b) => b[1] - a[1])[0][0];

const renames = new Map(); // binding -> new name
for (const { reg, cls, key } of registrations) {
  if (reg !== registry || renames.has(cls)) continue;
  const parts = key.split('.');
  const short = parts.at(-1);
  renames.set(cls, taken.has(short) ? claim(parts.join('_')) : claim(short));
}
renames.set(registry, claim('$hxClasses'));

// 3. Haxe runtime helpers, recognised by their bodies.
const helperSignatures = [
  ['$extend', s => s.includes('.prototype=') && s.includes('Object.prototype.toString')],
  ['$bind', s => s.includes('hx__closures__')],
  ['$iterator', s => /\.iterator\(\)/.test(s) && s.length < 200 && !s.includes('prototype')],
];
for (const stmt of registry.scope.block.body.body) {
  if (!t.isFunctionDeclaration(stmt)) continue;
  const src = code.slice(stmt.start, stmt.end);
  const hit = helperSignatures.find(([, test]) => test(src));
  const binding = registry.scope.getBinding(stmt.id.name);
  if (hit && binding && !renames.has(binding)) {
    renames.set(binding, claim(hit[0]));
    helperSignatures.splice(helperSignatures.indexOf(hit), 1);
  }
}

for (const [binding, name] of renames) binding.scope.rename(binding.identifier.name, name);

// Expose the class registry for debugging/tools:  var $hxClasses = window.$hxClasses = {}
const regDecl = registry.path.node;
regDecl.init = t.assignmentExpression('=', t.memberExpression(t.identifier('window'), t.identifier(renames.get(registry))), regDecl.init);

// 4. Expand minifier idioms.
const ensureBlock = (node, key) => {
  const body = node[key];
  if (body && !t.isBlockStatement(body) && !(key === 'alternate' && t.isIfStatement(body))) node[key] = t.blockStatement([body]);
};
traverse(ast, {
  'IfStatement|For|While'(p) {
    if (p.isIfStatement()) { ensureBlock(p.node, 'consequent'); ensureBlock(p.node, 'alternate'); }
    else ensureBlock(p.node, 'body');
  },
  UnaryExpression(p) {
    if (p.node.operator === '!' && t.isNumericLiteral(p.node.argument) && (p.node.argument.value === 0 || p.node.argument.value === 1)) {
      p.replaceWith(t.booleanLiteral(p.node.argument.value === 0));
    }
  },
});
const inList = p => Array.isArray(p.container);
function toStatements(expr) {
  if (t.isSequenceExpression(expr)) return expr.expressions.flatMap(toStatements);
  if (t.isLogicalExpression(expr) && (expr.operator === '&&' || expr.operator === '||')) {
    const test = expr.operator === '&&' ? expr.left : t.unaryExpression('!', expr.left);
    return [t.ifStatement(test, t.blockStatement(toStatements(expr.right)))];
  }
  if (t.isConditionalExpression(expr)) {
    const alt = toStatements(expr.alternate);
    const altNode = alt.length === 1 && t.isIfStatement(alt[0]) ? alt[0] : t.blockStatement(alt);
    return [t.ifStatement(expr.test, t.blockStatement(toStatements(expr.consequent)), altNode)];
  }
  return [t.expressionStatement(expr)];
}
traverse(ast, {
  ExpressionStatement: {
    exit(p) {
      const e = p.node.expression;
      if (!inList(p) || p.node.directive) return;
      if (t.isSequenceExpression(e) || t.isLogicalExpression(e, { operator: '&&' }) || t.isLogicalExpression(e, { operator: '||' }) || t.isConditionalExpression(e)) {
        // Keep IIFE-style `!function(){}()` and anything not in a statement list untouched.
        p.replaceWithMultiple(toStatements(e));
      }
    },
  },
  ReturnStatement: {
    exit(p) {
      const arg = p.node.argument;
      if (inList(p) && t.isSequenceExpression(arg)) {
        const exprs = arg.expressions;
        p.replaceWithMultiple([...exprs.slice(0, -1).flatMap(toStatements), t.returnStatement(exprs.at(-1))]);
      }
    },
  },
  ThrowStatement: {
    exit(p) {
      const arg = p.node.argument;
      if (inList(p) && t.isSequenceExpression(arg)) {
        const exprs = arg.expressions;
        p.replaceWithMultiple([...exprs.slice(0, -1).flatMap(toStatements), t.throwStatement(exprs.at(-1))]);
      }
    },
  },
});

// 5. Print and format.
const header = `// Threes! web build (Haxe + luxe engine), deobfuscated by tools/deobfuscate.mjs from original/Threes.min.js.
// Local changes: renderer hang fix in Batcher.geometry_compare (see docs/hang-analysis.md).
`;
const printed = generate(ast, { comments: false, jsescOption: { minimal: true } }).code;
const formatted = await prettier.format(printed, { parser: 'babel', printWidth: 110, singleQuote: false });
writeFileSync(output, header + formatted);

const kept = [...renames.values()];
console.log(`renamed ${kept.length} identifiers (e.g. ${['Threes', 'Tile', 'Slot', 'Batcher', '$extend', '$bind'].filter(n => kept.includes(n)).join(', ')})`);
console.log(`wrote ${path.relative(root, output)} (${formatted.split('\n').length} lines)`);
