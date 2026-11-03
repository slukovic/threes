// Automated hang reproducer: headless Edge plays Threes via CDP and detects a frozen main thread.
// Usage: node tools/repro.mjs [--original] [--minutes 5] [--quantize-ms 0] [--cdp-port 9340] [--saved] [--url <url>]
//   --original      : play the shipped engine (expected to hang) instead of src/Threes.js
//   --url <url>     : play an already running server instead of starting one
//   --saved         : start from a real board captured just before a hang (test/fixtures/saved-state.json)
//   --quantize-ms N : round performance.now() to N ms (as privacy-hardened browsers do), making
//                     same-frame geometry refreshes share a timestamp more often. 0 = native clock.
// Exit code: 2 = hang reproduced, 0 = no hang within time limit, 1 = harness error.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from './serve.mjs';

const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const server = args.includes('--url') ? null : await startServer({ port: 0, original: args.includes('--original') });
const url = server ? `http://localhost:${server.address().port}/` : opt('--url');
const minutes = Number(opt('--minutes', 5));
const quantize = Number(opt('--quantize-ms', 0));
const cdpPort = Number(opt('--cdp-port', 9340));
const here = path.dirname(fileURLToPath(import.meta.url));
// Default: fresh game with tutorial completed (Haxe-serialized StringMap of url-encoded base64 strings).
const hx = s => { const v = encodeURIComponent(Buffer.from(s).toString('base64')); return `y${v.length}:${v}`; };
const saved = args.includes('--saved')
  ? JSON.parse(readFileSync(path.join(here, '..', 'test', 'fixtures', 'saved-state.json'), 'utf8'))
  : { 'com.underscorediscovery/Threes/slot.0': Buffer.from('b' + hx('CompletedTutorial') + hx('true') + 'h').toString('base64') };
const EDGE = process.env.BROWSER ?? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';

const profile = mkdtempSync(path.join(tmpdir(), 'threes-repro-'));
const edge = spawn(EDGE, [
  '--headless=new', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profile}`,
  '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-first-run', '--mute-audio',
  '--disable-background-timer-throttling', '--disable-renderer-backgrounding', 'about:blank',
], { stdio: 'ignore' });

const sleep = ms => new Promise(r => setTimeout(r, ms));
let ws, id = 0;
const pending = new Map();
function send(method, params = {}, timeoutMs = 10000) {
  const msgId = ++id;
  ws.send(JSON.stringify({ id: msgId, method, params }));
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { pending.delete(msgId); reject(new Error('timeout ' + method)); }, timeoutMs);
    pending.set(msgId, m => { clearTimeout(t); m.error ? reject(new Error(m.error.message)) : resolve(m.result); });
  });
}

async function cleanup(code) {
  try { ws?.close(); } catch {}
  edge.kill();
  server?.close();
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
  let onPaused = null;
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.method === 'Debugger.paused') return onPaused?.(m.params);
    pending.get(m.id)?.(m); pending.delete(m.id);
  };

  await send('Debugger.enable');
  await send('Page.enable');
  await send('Runtime.enable');
  // Restore a saved board (tutorial completed) before the game reads localStorage; optionally coarsen the clock.
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    (() => { const s = ${JSON.stringify(saved)}; for (const k in s) localStorage.setItem(k, s[k]);
      const q = ${quantize}; if (q > 0) { const now = performance.now.bind(performance);
        performance.now = () => Math.floor(now() / q) * q; }
      window.__frames = 0; const raf = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = cb => raf(t => { window.__frames++; cb(t); }); })();` });
  // Headless pages report 'hidden' (rAF stops) unless brought to front with focus emulation.
  const foreground = async () => {
    await send('Page.bringToFront'); await send('Emulation.setFocusEmulationEnabled', { enabled: true });
    // Press 'Play' on the main menu (window.$hxClasses is the Haxe class registry).
    await send('Runtime.evaluate', { expression: '!$hxClasses.Threes.InProgress() && $hxClasses.Threes.I.push_playthrees()' });
    await sleep(1500);
  };
  await send('Page.navigate', { url });
  await sleep(6000); await foreground();

  const keys = [['ArrowLeft', 37], ['ArrowUp', 38], ['ArrowRight', 39], ['ArrowDown', 40]];
  const end = Date.now() + minutes * 60000;
  let moves = 0, reloads = 0, changes = 0, lastFrames = -1, lastSave = '', stale = 0;
  console.log(`playing ${url} for ${minutes} min, quantize=${quantize}ms`);
  while (Date.now() < end) {
    for (let i = 0; i < 8; i++) {
      const [key, code] = keys[Math.floor(Math.random() * 4)];
      for (const type of ['keyDown', 'keyUp'])
        ws.send(JSON.stringify({ id: ++id, method: 'Input.dispatchKeyEvent', params: { type, key, code: key, windowsVirtualKeyCode: code } }));
      moves++;
      await sleep(60 + Math.random() * 120);
    }
    let r;
    const probe = `JSON.stringify([window.__frames, localStorage.getItem("com.underscorediscovery/Threes/slot.0")])`;
    for (let attempt = 0; attempt < 3 && !r; attempt++) {
      try { r = await send('Runtime.evaluate', { expression: probe, returnByValue: true }, 5000); } catch {}
    }
    if (!r) {
      // Unresponsive for 15s: pause the main thread to show where it is stuck.
      const paused = new Promise(res => { onPaused = res; });
      ws.send(JSON.stringify({ id: ++id, method: 'Debugger.pause' }));
      const p = await Promise.race([paused, sleep(10000).then(() => null)]);
      const stack = p ? p.callFrames.slice(0, 8).map(f => f.functionName || '(anon)').join(' <- ') : '(could not pause)';
      console.log(`HANG: main thread unresponsive >15s after ${moves} moves (${changes} board changes), ${reloads} board restores`);
      console.log(`stack: ${stack}`);
      await cleanup(2);
    }
    const [frames, save] = JSON.parse(r.result.value);
    if (frames === lastFrames) console.log('warning: no frames rendered in last interval');
    lastFrames = frames;
    stale = save === lastSave ? stale + 1 : 0;
    if (save !== lastSave) changes++;
    lastSave = save;
    if (stale >= 3) { // board stopped changing (game over / stuck menu): restore saved board
      reloads++; stale = 0;
      await send('Page.reload'); await sleep(5000); await foreground();
    }
  }
  console.log(`no hang: ${moves} moves (${changes} board changes), ${reloads} board restores`);
  await cleanup(0);
} catch (e) {
  console.error('harness error:', e.message);
  await cleanup(1);
}




