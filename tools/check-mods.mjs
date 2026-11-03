// End-to-end check of the mods (src/mods/) in headless Edge, driven over CDP.
// Usage: node tools/check-mods.mjs [--moves 150] [--screenshot shot.png] [--cdp-port 9341]
// Plays real key presses and asserts that:
//  - the crystal ball's predicted board for the chosen swipe (including where the new card lands
//    and its value) and its upcoming-card forecast match what the game then does;
//  - undo / redo restore the exact earlier states, and replaying an undone move gives the same board;
//  - undo works from the game-over screen, and history survives a page reload.
// Exit code 0 = all checks passed, 1 = failure.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startServer } from './serve.mjs';

const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const maxMoves = Number(opt('--moves', 150));
const cdpPort = Number(opt('--cdp-port', 9341));
const shot = opt('--screenshot');
const EDGE = process.env.BROWSER ?? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';

const server = await startServer({ port: 0 });
const url = `http://localhost:${server.address().port}/`;
const profile = mkdtempSync(path.join(tmpdir(), 'threes-check-'));
const edge = spawn(EDGE, [
  '--headless=new', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profile}`,
  '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-first-run', '--mute-audio',
  '--window-size=1100,900', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', 'about:blank',
], { stdio: 'ignore' });

const sleep = ms => new Promise(r => setTimeout(r, ms));
let ws, id = 0, failures = 0;
const pending = new Map();
function send(method, params = {}) {
  const msgId = ++id;
  ws.send(JSON.stringify({ id: msgId, method, params }));
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { pending.delete(msgId); reject(new Error('timeout ' + method)); }, 15000);
    pending.set(msgId, m => { clearTimeout(t); m.error ? reject(new Error(m.error.message)) : resolve(m.result); });
  });
}
async function js(expr) {
  const r = await send('Runtime.evaluate', { expression: `(() => { ${expr} })()`, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
}
async function key(k, code, extra = {}) {
  for (const type of ['keyDown', 'keyUp'])
    await send('Input.dispatchKeyEvent', { type, key: k, code: extra.code ?? k, windowsVirtualKeyCode: code, ...extra });
}
const check = (ok, msg) => { if (!ok) { failures++; console.log('FAIL:', msg); } return ok; };

const STATE = `const T = $hxClasses.Threes, g = T.I, M = ThreesMods;
  const ld = T.lastMoveDir, dir = !ld ? 0 : ld.y > 0 ? 1 : ld.x < 0 ? 2 : ld.y < 0 ? 3 : ld.x > 0 ? 4 : 0;
  const state = () => ({ grid: M.gridValues(g), moves: T.numMoves, next: g.futureValue, st: T.state[0], dir,
    rolls: M.rolls.slice(0, 2), ready: T.canMove && !g.moveDelay && !$hxClasses.NewCard.activated });`;
const settle = async () => {
  for (let i = 0; i < 60; i++) {
    const s = await js(`${STATE} return { ...state(), popup: $hxClasses.NewCard.activated };`);
    if (s.ready || s.st === 'LOST') return s;
    if (s.popup && i % 10 === 9) await key('Shift', 16, { code: 'ShiftLeft' }); // "new card" popup: any key closes it
    await sleep(100);
  }
  throw new Error('game did not settle');
};
const foreground = async () => {
  await send('Page.bringToFront');
  await send('Emulation.setFocusEmulationEnabled', { enabled: true });
};
const ARROWS = { 2: ['ArrowLeft', 37], 1: ['ArrowUp', 38], 4: ['ArrowRight', 39], 3: ['ArrowDown', 40] };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function cleanup(code) {
  try { ws?.close(); } catch {}
  edge.kill();
  server.close();
  await sleep(1500);
  try { rmSync(profile, { recursive: true, force: true }); } catch {}
  process.exit(code);
}

try {
  let target;
  for (let i = 0; i < 40 && !target; i++) {
    await sleep(250);
    try { target = (await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json()).find(t => t.type === 'page'); } catch {}
  }
  if (!target) throw new Error('Edge CDP not reachable');
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  ws.onmessage = e => { const m = JSON.parse(e.data); pending.get(m.id)?.(m); pending.delete(m.id); };
  await send('Page.enable');
  await send('Runtime.enable');
  const errors = [];
  ws.addEventListener('message', e => {
    const m = JSON.parse(e.data);
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description);
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map(a => a.value ?? a.description).join(' '));
  });
  // Tutorial completed (Haxe-serialized StringMap), so the game opens on the main menu.
  const hx = s => { const v = encodeURIComponent(Buffer.from(s).toString('base64')); return `y${v.length}:${v}`; };
  const slot = Buffer.from('b' + hx('CompletedTutorial') + hx('true') + 'h').toString('base64');
  await send('Page.addScriptToEvaluateOnNewDocument', { source:
    `if (!localStorage.getItem('com.underscorediscovery/Threes/slot.0')) localStorage.setItem('com.underscorediscovery/Threes/slot.0', ${JSON.stringify(slot)});` });
  await send('Page.navigate', { url });
  for (let i = 0; i < 60 && !(await js('return !!window.$hxClasses?.Threes?.I').catch(() => false)); i++) await sleep(250);
  await foreground();
  await js('$hxClasses.Threes.I.push_playthrees();');
  await sleep(1500);
  await settle();

  check(await js(`return !!document.getElementById('mods-undo') && !!document.getElementById('mods-crystal')`), 'toolbar buttons exist');
  await key('c', 67, { code: 'KeyC' });
  await sleep(300);
  check(await js(`return getComputedStyle(document.getElementById('crystal-ball')).display !== 'none'`), 'C opens crystal ball');

  // 1) Crystal ball predictions vs reality.
  let predicted = 0, forecasts = 0, gameOvers = 0, undoneFromLost = 0, inputGlitches = 0;
  const trail = []; // states after each move of the current game
  trail.push(await settle());
  for (let n = 0; n < maxMoves; n++) {
    const pre = await js(`${STATE} const cb = M.crystalBall;
      const sims = {}; for (const d of [1, 2, 3, 4]) sims[d] = cb.simulate(g, d);
      return { sims, f: cb.forecast(g).cards, s: state() };`);
    const dirs = Object.keys(pre.sims).filter(d => pre.sims[d]);
    if (!dirs.length) throw new Error('no legal move but game not over');
    const d = dirs[Math.floor(Math.random() * dirs.length)];
    const [k, code] = ARROWS[d];
    let post;
    for (let attempt = 0; attempt < 5; attempt++) {
      await key(k, code);
      for (let w = 0; w < 20; w++) { // wait up to ~2s for the game to register the move
        await sleep(100);
        post = await js(`${STATE} return state();`);
        if (post.st === 'LOST' || post.moves !== pre.s.moves) break;
      }
      post = await settle();
      if (post.st === 'LOST' || post.moves !== pre.s.moves) break;
      await sleep(600); // key swallowed (e.g. a "new card" popup opened 0.4s after the last move)
      await settle();
    }
    if (post.st === 'LOST') {
      check(same(post.grid, pre.sims[post.dir]?.v), `move ${pre.s.moves + 1}: final board matches prediction`);
      // 3) Undo from the game-over screen.
      gameOvers++;
      await sleep(1600); // game-over pause (DelayMove 1.3s)
      if (await js('return $hxClasses.NewCard.activated')) { await key('Shift', 16, { code: 'ShiftLeft' }); await sleep(800); }
      await key('u', 85, { code: 'KeyU' });
      await sleep(400);
      const back = await settle();
      if (check(back.st === 'PLAYING' && same(back.grid, pre.s.grid) && back.next === pre.s.next && back.moves === pre.s.moves,
        `undo from game over restores the last playable board (st=${back.st}, toast "${await js(`return document.getElementById('mods-toast')?.textContent`)}", counting ${await js('return $hxClasses.Threes.I.counting + "/" + $hxClasses.Threes.I.counted + " delay " + $hxClasses.Threes.I.moveDelay')})`)) undoneFromLost++;
      if (gameOvers >= 2) break;
      continue;
    }
    const which = Object.keys(pre.sims).filter(x => pre.sims[x] && same(pre.sims[x].v, post.grid));
    if (post.moves !== pre.s.moves + 1) { inputGlitches++; console.log(`note: move ${pre.s.moves + 1}: one key press made ${post.moves - pre.s.moves} moves; skipping`); trail.push(post); continue; }
    if (String(post.dir) !== d) { inputGlitches++; console.log(`note: move ${pre.s.moves + 1}: pressed dir ${d}, game applied dir ${post.dir}`); }
    const applied = String(post.dir);
    if (check(same(post.grid, pre.sims[applied]?.v), `move ${pre.s.moves + 1} dir ${applied}: board matches prediction (post moves ${post.moves}, matches sim of dir [${which}])
  before    ${pre.s.grid}
  predicted ${pre.sims[applied]?.v}
  actual    ${post.grid}`)) predicted++;
    const f0 = pre.f[0];
    if (f0 && !f0.bonus) { if (check(post.next === f0.value, `move ${pre.s.moves + 1}: next card ${post.next} = forecast ${f0.value}`)) forecasts++; }
    if (f0?.bonus) check(post.next > 3, `move ${pre.s.moves + 1}: forecast bonus, got ${post.next}`);
    trail.push(post);
  }
  console.log(`crystal ball: ${predicted} boards and ${forecasts} next cards predicted correctly`);

  // 2) Undo 5, redo 2, then replay the next undone move by hand: all exact.
  const calm = async () => { await settle(); await sleep(700); return settle(); }; // let a pending "new card" popup open and close
  const end = await calm();
  const len = trail.length;
  if (check(len > 8, 'enough moves for undo test')) {
    for (let i = 1; i <= 5; i++) {
      await key('u', 85, { code: 'KeyU' });
      await sleep(250);
      const s = await settle();
      check(same(s.grid, trail[len - 1 - i].grid) && s.next === trail[len - 1 - i].next && s.moves === trail[len - 1 - i].moves,
        `undo #${i} restores board, next card and move count`);
    }
    for (let i = 1; i <= 2; i++) {
      await key('y', 89, { code: 'KeyY' });
      await sleep(250);
      const s = await settle();
      check(same(s.grid, trail[len - 6 + i].grid) && s.next === trail[len - 6 + i].next, `redo #${i} restores board`);
    }
    // Replay: find the swipe that produced trail[len-3] from the current state; same rolls => same board.
    const cur = await settle();
    const want = trail[len - 3];
    const sims = await js(`const g = $hxClasses.Threes.I, cb = ThreesMods.crystalBall; const o = {}; for (const d of [1,2,3,4]) o[d] = cb.simulate(g, d); return o;`);
    const d = Object.keys(sims).find(k => sims[k] && same(sims[k].v, want.grid));
    if (check(!!d, 'undone move is reproducible from the restored state')) {
      const fl0 = await js(`return ThreesMods.undo.future.length`);
      const [k, code] = ARROWS[d];
      let s;
      for (let attempt = 0; attempt < 3; attempt++) {
        await key(k, code);
        for (let w = 0; w < 20; w++) { await sleep(100); s = await js(`${STATE} return state();`); if (s.moves !== cur.moves) break; }
        s = await settle();
        if (s.moves !== cur.moves) break;
        await calm();
      }
      check(same(s.grid, want.grid) && s.next === want.next, `replaying the undone move gives the same board and next card
  from ${cur.grid} (moves ${cur.moves}, rolls ${cur.rolls}) dir ${d}
  want ${want.grid} next ${want.next} moves ${want.moves}
  got  ${s.grid} next ${s.next} moves ${s.moves}`);
      const fl = await js(`return ThreesMods.undo.future.length`);
      if (!check(fl === fl0 - 1, `replay consumed one redo step (future ${fl0} -> ${fl})`)) console.log(await js(`const u = ThreesMods.undo, a = u.history[u.history.length - 1], b = u.history[u.history.length - 2];
        return JSON.stringify({ top: a && { ...a, rolls: 0 }, prev: b && { grid: b.grid, moves: b.moves } })`));
    }
    void cur; void end;
  }

  // 4) Reload keeps the undo history.
  const before = await settle();
  const hist = await js('return ThreesMods.undo.history.length');
  if (shot) {
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(shot, Buffer.from(data, 'base64'));
    console.log('screenshot:', shot);
  }
  await send('Page.reload');
  for (let i = 0; i < 60 && !(await js('return !!window.$hxClasses?.Threes?.I').catch(() => false)); i++) await sleep(250);
  await foreground();
  await sleep(1500);
  const after = await settle();
  check(same(after.grid, before.grid) && after.next === before.next, `reload resumes the same board
  before ${before.grid} next ${before.next} st ${before.st} moves ${before.moves}
  after  ${after.grid} next ${after.next} st ${after.st} moves ${after.moves}`);
  const hist2 = await js('return ThreesMods.undo.history.length');
  check(hist2 === hist, `undo history survives reload (${hist} -> ${hist2})`);
  check(same(after.rolls, before.rolls), `pre-rolled spawn randomness survives reload (${before.rolls} -> ${after.rolls})`);
  const prevMoves = after.moves;
  // Headless Edge drops CDP key input after a navigation, so call undo directly here
  // (the U / Y keys themselves are exercised above on the first load).
  await js(`ThreesMods.undo.step('undo')`);
  await sleep(300);
  const afterUndo = await settle();
  check(afterUndo.moves === prevMoves - 1 || before.st === 'LOST', `undo works after reload (moves ${prevMoves} -> ${afterUndo.moves}, st ${before.st}, toast "${await js(`return document.getElementById('mods-toast')?.textContent`)}")`);

  check(errors.length === 0, `no page errors: ${errors.join(' | ')}`);
  console.log(`game overs: ${gameOvers} (undone: ${undoneFromLost}), input glitches: ${inputGlitches}`);
  console.log(failures ? `${failures} check(s) FAILED` : 'all checks passed');
  await cleanup(failures ? 1 : 0);
} catch (e) {
  console.error('harness error:', e.stack);
  await cleanup(1);
}
