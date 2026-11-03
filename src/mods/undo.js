// Undo / redo.
//
// A snapshot (board, move count, next card, both card decks and the pre-rolled spawn randomness)
// is recorded every time the game saves, i.e. after every move. Undo restores the previous
// snapshot in place, following the same steps as Threes.prototype.LoadGame. Because the spawn
// randomness is part of the snapshot, replaying a move after undo gives the same result, and redo
// is simply "re-apply the snapshot we undid".
//
// History is kept in localStorage, so it survives a page reload. It is cleared on a new game.
(() => {
  'use strict';
  const M = window.ThreesMods;
  const { C, Threes } = M;
  const q = C.GameState;
  const Z = C.SlotType;
  const { Ending, Tutorial, NewCard, Menu } = C;
  const Remember = C['vo.Remember'];
  const PseudoList = C['vo.PseudoList_Int'];

  const STORE = 'threes-mods/undo';
  const MAX = 1000;
  let history = []; // history[history.length - 1] is the current state
  let future = []; // undone snapshots, for redo
  let restoring = false;

  const deckOut = d => ({ r: d.GetRandomness(), i: d.GetIndex(), items: d.GetItems().slice(), list: d.GetList().slice() });
  function deckIn(s) {
    const d = new PseudoList(s.r);
    d.Load(s.i, s.items.slice(), s.list.slice());
    d.ForceSave(); // Load() marks the deck as already saved; make SaveGameForReal write it
    return d;
  }

  function capture(g) {
    M.peekRoll(1); // DoSpawn uses up to two rolls; fix them now so they are part of this state
    return {
      grid: M.gridValues(g),
      moves: Threes.numMoves,
      next: g.futureValue,
      numbers: deckOut(g.numbers),
      special: deckOut(g.special),
      rolls: M.rolls.slice(0, 2),
    };
  }
  const key = s => JSON.stringify([s.grid, s.moves, s.next, s.numbers, s.special]);
  const same = (a, b) => !!a && !!b && key(a) === key(b);

  function persist() {
    try {
      localStorage.setItem(STORE, JSON.stringify({ history: history.slice(-MAX), future: future.slice(-MAX) }));
    } catch (e) {
      console.warn('[undo] could not persist history', e);
    }
  }
  const top = () => history[history.length - 1];

  function record(g) {
    const s = capture(g);
    if (same(s, top())) return;
    if (same(s, future[future.length - 1])) future.pop(); // replayed the undone move
    else future = [];
    history.push(s);
    if (history.length > MAX) history.splice(0, history.length - MAX);
    persist();
  }

  function playable() {
    return !!Threes.I && !Tutorial.IsActive() && !Threes.shortBoard && !Ending.isLocked && !Ending.isEnding && !NewCard.activated;
  }
  // null = allowed, 'busy' = try again in a moment, otherwise the reason it is not possible.
  function blocked(g) {
    if (!playable()) return 'not in a game';
    if (Threes.state === q.PLAYING) return Threes.canMove && !g.moveDelay ? null : 'busy';
    if (Threes.state === q.LOST) return g.counting || g.counted ? 'score already counted' : null; // restore() resets the game-over pause
    return 'not in a game';
  }

  function stopTileTimers(tile) {
    for (const k of Object.keys(tile)) {
      if (k.endsWith('_timer') && tile[k]) {
        tile[k].stop();
        tile[k] = null;
      }
    }
  }

  function restore(g, s) {
    const wasLost = Threes.state === q.LOST;
    for (const tile of g.tiles) stopTileTimers(tile);
    for (let i = 0; i < Threes.kMaxGridLength; i++) g.grid[i].Clear(true);
    for (const tile of g.tiles) {
      if (tile.inUse) tile.Hide();
      tile.slot = null;
    }

    Threes.state = q.PLAYING;
    if (wasLost) {
      // Undo EndGamePreCount: game-over title, top bar fled, lock particles, "swipe to score" hint.
      g.counted = g.counting = g.countFaster = false;
      g.moveDelayIgnore = false;
      g.done.color.a = 0;
      Menu.particles.kill();
      g.HideHint();
      setTimeout(() => Threes.state === q.PLAYING && g.HideHint(), 1100); // EndGamePreCount shows a hint after 1s
      g.topmenu(0);
    }

    Threes.numMoves = s.moves;
    let sixK = 0;
    s.grid.forEach((v, i) => {
      if (!v) return;
      const slot = g.grid[i];
      slot.type = Z.NUMBER;
      slot.value = v;
      const tile = Threes.SpawnTile();
      tile.isGold = false;
      tile.UnhideVisual();
      tile.SetSlot(slot, null, null, true);
      tile.GotoCoords(slot.coords);
      slot.tile = tile;
      if (v === 6144) sixK++;
    });
    Ending.Unready();
    if (sixK >= 2) Ending.GetReady();

    g.numbers = deckIn(s.numbers);
    g.special = deckIn(s.special);
    M.rolls = s.rolls.slice();
    Threes.highestRank = 1;
    g.FindHighestRank();
    g.RecountScore();
    Threes.doSpawn = true;
    Threes.canMove = true;
    Threes.noGold = false;
    g.PredictFuture(s.next);
    g.ResetPreviews();
    g.saveResult = null;
    Threes.refreshPreview = true;
    g.RefreshAll();
    g.FindGold();
    g.refreshTiles = true;
    Remember.int('EndGameState', 0);
    restoring = true;
    try {
      g.SaveGameForReal();
    } finally {
      restoring = false;
    }
    g.DelayMove(0.1);
  }

  let retry = null;
  function step(dir, attempt = 0) {
    clearTimeout(retry);
    const g = Threes.I;
    if (!g) return;
    const why = blocked(g);
    if (why === 'busy' && attempt < 20) return void (retry = setTimeout(() => step(dir, attempt + 1), 100));
    if (why) return M.toast(`Can't ${dir} (${why})`);

    // If the board somehow drifted from the recorded top (e.g. a save was skipped), resync first.
    const cur = capture(g);
    if (!same(cur, top())) {
      history.push(cur);
      future = [];
    }
    if (dir === 'undo') {
      if (history.length < 2) return M.toast('Nothing to undo');
      future.push(history.pop());
    } else {
      if (!future.length) return M.toast('Nothing to redo');
      history.push(future.pop());
    }
    restore(g, top());
    persist();
    M.toast(`${dir === 'undo' ? 'Undo' : 'Redo'} → move ${top().moves}`);
  }

  M.wrap(Threes.prototype, 'SaveGameForReal', function (orig, ...args) {
    const r = orig.apply(this, args);
    if (!restoring && playable() && (Threes.state === q.PLAYING || Threes.state === q.LOST)) record(this);
    return r;
  });

  M.wrap(Threes.prototype, 'StartGame', function (orig, isNew, ...args) {
    if (isNew) {
      history = [];
      future = [];
      M.rolls = [];
    }
    return orig.call(this, isNew, ...args);
  });

  // Resuming a saved game: reuse the stored history if it ends at the loaded board.
  M.wrap(Threes.prototype, 'LoadGame', function (orig, ...args) {
    const r = orig.apply(this, args);
    let saved = null;
    try {
      saved = JSON.parse(localStorage.getItem(STORE));
    } catch {}
    const last = saved?.history?.[saved.history.length - 1];
    M.rolls = [];
    const cur = capture(this);
    if (same(cur, last)) {
      history = saved.history;
      future = saved.future ?? [];
      M.rolls = last.rolls.slice();
    } else {
      history = [cur];
      future = [];
    }
    persist();
    return r;
  });

  const undoBtn = M.addButton('mods-undo', '↶ Undo', 'Undo last move (U, Z, Backspace, Ctrl+Z)', () => step('undo'));
  const redoBtn = M.addButton('mods-redo', '↷ Redo', 'Redo (Y, Ctrl+Y)', () => step('redo'));
  M.onKey(['u', 'z', 'Backspace', 'Ctrl+z'], () => step('undo'));
  M.onKey(['y', 'Ctrl+y'], () => step('redo'));
  M.onTick(() => {
    const ok = playable() && Threes.state !== q.MENU;
    undoBtn.disabled = !(ok && history.length > 1);
    redoBtn.disabled = !(ok && future.length > 0);
    undoBtn.textContent = `↶ Undo${history.length > 1 ? ` (${history.length - 1})` : ''}`;
  });

  M.undo = { step, get history() { return history; }, get future() { return future; } };
})();
