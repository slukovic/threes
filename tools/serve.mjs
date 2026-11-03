// Local static server for the game.
//
//   node tools/serve.mjs [--port 8080] [--original]
//
// Serves public/, maps /Threes.js to src/Threes.js (readable, fixed source) and /mods/* to src/mods/.
// --original serves original/Threes.min.js instead (the shipped engine, with the hang bug) and no
// mods, with the class registry exposed as window.$hxClasses so tools/repro.mjs can drive it.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const publicDir = path.join(root, 'public');
const modsDir = path.join(root, 'src', 'mods');
const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.parcel': 'application/octet-stream',
};

async function loadScript(original) {
  if (!original) return readFile(path.join(root, 'src', 'Threes.js'));
  const min = await readFile(path.join(root, 'original', 'Threes.min.js'), 'utf8');
  return min.replace('var r={}', 'var r=window.$hxClasses={}'); // first `var r={}` is the Haxe class registry
}

export function startServer({ port = 8080, original = false } = {}) {
  const server = http.createServer(async (req, res) => {
    try {
      const { pathname } = new URL(req.url, 'http://localhost');
      let body, file;
      if (pathname === '/Threes.js') {
        body = await loadScript(original); // re-read on every request: edit src/Threes.js and refresh
        file = 'x.js';
      } else if (pathname.startsWith('/mods/')) {
        file = path.join(modsDir, decodeURIComponent(pathname.slice('/mods/'.length)));
        if (!file.startsWith(modsDir + path.sep)) throw Object.assign(new Error('forbidden'), { code: 'ENOENT' });
        body = original ? '/* mods disabled with --original */' : await readFile(file);
      } else {
        file = path.join(publicDir, pathname === '/' ? 'index.html' : decodeURIComponent(pathname));
        if (!file.startsWith(publicDir + path.sep)) throw Object.assign(new Error('forbidden'), { code: 'ENOENT' });
        body = await readFile(file);
      }
      res.writeHead(200, { 'content-type': types[path.extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
      res.end(body);
    } catch (e) {
      res.writeHead(e.code === 'ENOENT' || e.code === 'EISDIR' ? 404 : 500);
      res.end(String(e.message));
    }
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const port = args.includes('--port') ? Number(args[args.indexOf('--port') + 1]) : 8080;
  const original = args.includes('--original');
  const server = await startServer({ port, original });
  console.log(`Threes (${original ? 'original engine' : 'src/Threes.js'}) at http://localhost:${server.address().port}/`);
}
