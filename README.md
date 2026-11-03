# Threes (local)

Local, readable and fixed copy of the [Threes!](http://play.threesgame.com/) web game.
The shipped build freezes from time to time; this copy fixes that bug in the luxe renderer
(see [docs/hang-analysis.md](docs/hang-analysis.md)) and is the base for our own features.

> Personal use only. The game and its assets belong to Sirvo LLC. Do not publish this repo.

## Quick start
Requires Node.js 22+ (no other dependencies to play).

```
npm start                  # http://localhost:8080/  (serves src/Threes.js)
npm start -- --port 3000
```

Edit `src/Threes.js` and refresh the browser. Saved games live in the browser's localStorage
(per origin), so `localhost` saves are separate from play.threesgame.com.

## Development
One-time setup for the tooling (npm goes through the feed proxy configured in `.npmrc`):

```
npm install
npm test                   # renderer regression test (runs engine code from src/Threes.js)
npm run repro              # headless Edge plays src/Threes.js for 5 min; exit 2 = hang
npm run repro:original     # same against the shipped engine (expected to hang)
npm run start:original     # play the shipped engine
```

`repro` options: `--minutes N`, `--quantize-ms N` (coarser clock), `--saved` (start from
`test/fixtures/saved-state.json`), `--url <url>` (use a running server). Set `BROWSER` to use a
different Chromium executable.

## Layout
| Path | |
|---|---|
| `src/Threes.js` | Readable game + engine source that is served. **Edit this.** |
| `original/Threes.min.js` | Untouched shipped bundle (reference, `start:original`, tests) |
| `public/` | `index.html` (Google Analytics removed, loads `Threes.js`), CSS, images, `assets.parcel` (all game textures/fonts) |
| `tools/serve.mjs` | Local static server |
| `tools/deobfuscate.mjs` | Regenerates `src/Threes.js` from `original/` (`--force` overwrites edits!) |
| `tools/repro.mjs` | Automated player / hang detector (Chrome DevTools Protocol) |
| `test/` | Unit tests and fixtures |
| `docs/` | Notes |

## Reading `src/Threes.js`
It is compiled Haxe. Classes were renamed back to their Haxe names using the class registry
(`window.$hxClasses`, also handy in the DevTools console); local variables (`t`, `e`, `i`, …)
could not be recovered. Pattern: `var Name = function (…) {…}; Name.prototype = { method: function () {…} }`.
Static fields are `Threes.foo`, the running game is `Threes.I`.

Useful spots for upcoming features:

| What | Where (`src/Threes.js`) |
|---|---|
| Game class, board/tiles | `var Threes` (~4739), `var Tile` (~7756), `var Slot` (~4212) |
| New game / load / save | `StartGame`, `LoadGame`, `SaveGameForReal`, `push_playthrees` |
| Moves | `ShiftGrid`, `DoSpawn`, keyboard in `Threes.prototype.onkeyup` |
| Next card ("crystal ball") | `GetNextValue`, `PredictFuture`; deck in `this.numbers` / `this.special` (`PseudoList_Int`) |
| Renderer fix | `Batcher.prototype.geometry_compare` |

Ideas: crystal ball (show the exact next card / bonus value), undo (snapshot grid + decks before
each move, restore via the `LoadGame` path).
