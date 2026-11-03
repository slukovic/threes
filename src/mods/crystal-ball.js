// Crystal ball: a debug view of the game's hidden state.
//
// How Threes picks cards (see GetNextValue / PredictFuture / DoSpawn in src/Threes.js):
//  - Basic cards come from a shuffled deck of 12 (four each of 1, 2, 3). It is reshuffled only
//    when used up, so the rest of the current deck is already decided.
//  - From move 22 on, every move also draws from a second deck of 21 (one bonus, twenty blanks).
//    Drawing the bonus makes the next card a bonus card (6+) if your highest card is 48 or more.
//  - The next card is drawn right after each move (that is the preview at the top of the board).
//  - At the moment you swipe, the game picks which entry slot the card lands in and, for a bonus,
//    its exact value. common.js pre-rolls those, so they are known in advance too.
// Everything after a deck reshuffle is unknown until it happens.
(() => {
  'use strict';
  const M = window.ThreesMods;
  const { C, Threes } = M;
  const q = C.GameState;
  const MR = C.MoveResult;
  const STORE = 'threes-mods/crystal-ball';

  // Swipe directions as Threes.IdToDir ids: 1 up, 2 left, 3 down, 4 right.
  const DIRS = [
    { id: 2, arrow: '←' },
    { id: 1, arrow: '↑' },
    { id: 4, arrow: '→' },
    { id: 3, arrow: '↓' },
  ];

  const isThree = v => v > 0 && v % 3 === 0;
  const canMerge = (a, b) =>
    isThree(a) && isThree(b) ? (Threes.settings.onlyMergeSame ? a === b : true) : a > 0 && b > 0 && (a + b) % 3 === 0;

  // Possible bonus values when the bonus deck hits, given the current highest card
  // (GetNextValue picks a preview rank, DoSpawn then picks up to kSpecialDemotion - 1 below it).
  function bonusRange(g) {
    const t = Math.max(g.GetHighestRank() - Threes.settings.kSpecialDemotion, 0);
    if (t < 2) return null;
    const lowPreview = t < 4 ? t : 4;
    return [Threes.GetValue(Math.max(2, lowPreview - Threes.settings.kSpecialDemotion + 1)), Threes.GetValue(t)];
  }

  // The card that actually spawns from futureValue (a bonus preview is a range until DoSpawn).
  function spawnValue(g) {
    let v = g.futureValue;
    if (v > 3) {
      const u = Threes.GetRank(v);
      const c = Math.max(2, u - Threes.settings.kSpecialDemotion + 1);
      v = Threes.GetValue(M.rangei(c, u + 1, M.peekRoll(1)));
    }
    return v;
  }

  // Board after swiping in direction `id`, with the spawned card, or null if the swipe does nothing.
  function simulate(g, id) {
    const dir = Threes.IdToDir(id);
    const res = g.ShiftGrid(g.grid, dir);
    if (!res.changedGrid) return null;
    const v = M.gridValues(g);
    for (let k = 0; k < res.totalSlots; k++) {
      const e = res.slots[k];
      if (e.move !== MR.SHIFT && e.move !== MR.MERGE_SHIFT) continue; // mirrors ApplyShift
      const from = Threes.OneDeev(e.coords);
      const to = Threes.OneDeev(Threes.Wrap(e.coords, dir));
      if (v[to] === 0) v[to] = v[from];
      else if (canMerge(v[from], v[to])) v[to] = v[to] >= 3 && v[from] >= 3 ? v[to] + v[from] : 3;
      v[from] = 0;
    }
    let spawn = -1;
    if (Threes.doSpawn) {
      const slots = g.GetSpawnSlots(dir, res);
      if (slots.length) {
        const s = slots[M.rangei(0, slots.length, M.peekRoll(0))];
        const i = Threes.OneDeev(s.coords);
        if (v[i] === 0) {
          v[i] = spawnValue(g);
          spawn = i;
        }
      }
    }
    return { v, spawn };
  }

  // Cards after the next one, as far as the decks are already decided.
  function forecast(g, max = 40) {
    const nums = g.numbers.GetList();
    const spec = g.special.GetList();
    let ni = g.numbers.GetIndex();
    let si = g.special.GetIndex();
    const bonusOk = bonusRange(g) !== null;
    const cards = [];
    let end = 'deck';
    for (let moves = Threes.numMoves + 1; cards.length < max; moves++) {
      if (moves > 21) {
        if (si >= spec.length) {
          end = 'bonus deck';
          break;
        }
        // A bonus draw with a highest card below 48 falls back to a basic card.
        if (spec[si++] === 1 && bonusOk) {
          cards.push({ bonus: true });
          continue;
        }
      }
      if (ni >= nums.length) break;
      cards.push({ value: nums[ni++] });
    }
    return { cards, end };
  }

  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };
  const card = (v, extra = '') => el('span', `cb-card cb-c${v >= 3 ? 3 : v} ${extra}`, v ? String(v) : '');

  function miniBoard(sim) {
    const b = el('div', 'cb-board');
    for (let row = 0; row < 4; row++) {
      for (let x = 0; x < 4; x++) {
        const i = x + 4 * (3 - row); // screen row 0 is grid y = 3
        const v = sim.v[i];
        b.appendChild(el('span', `cb-cell cb-c${v >= 3 ? 3 : v}${i === sim.spawn ? ' cb-new' : ''}`, v ? String(v) : ''));
      }
    }
    return b;
  }

  let panel, body;
  let visible = localStorage.getItem(STORE) === 'on';
  let lastSig = '';

  function build() {
    panel = el('div', '');
    panel.id = 'crystal-ball';
    const head = el('div', 'cb-head');
    head.append(el('span', 'cb-title', '🔮 Crystal ball'), el('span', 'cb-hint', 'C to hide'));
    body = el('div', 'cb-body');
    panel.append(head, body);
    document.body.appendChild(panel);
  }

  function render(g) {
    body.textContent = '';
    if (Threes.state !== q.PLAYING || Threes.shortBoard) {
      body.appendChild(el('div', 'cb-muted', Threes.state === q.LOST ? 'Game over.' : 'Start a game to see the future.'));
      return;
    }

    const next = el('div', 'cb-row');
    next.append(el('span', 'cb-label', 'Next card'), card(spawnValue(g), 'cb-big'));
    if (g.futureValue > 3) next.append(el('span', 'cb-muted', ' bonus'));
    next.append(el('span', 'cb-muted cb-right', `move ${Threes.numMoves + 1}`));
    body.appendChild(next);

    body.appendChild(el('div', 'cb-label', 'If you swipe'));
    const boards = el('div', 'cb-boards');
    for (const d of DIRS) {
      const sim = simulate(g, d.id);
      const cell = el('div', 'cb-dir');
      cell.appendChild(el('div', 'cb-arrow', d.arrow));
      cell.appendChild(sim ? miniBoard(sim) : el('div', 'cb-board cb-blocked', "can't move"));
      boards.appendChild(cell);
    }
    body.appendChild(boards);

    const { cards, end } = forecast(g);
    const after = el('div', 'cb-row cb-wrap');
    after.appendChild(el('span', 'cb-label', 'Then'));
    for (const c of cards.slice(0, 16)) after.appendChild(c.bonus ? el('span', 'cb-card cb-bonus', '★') : card(c.value));
    after.appendChild(el('span', 'cb-muted', cards.length > 16 ? '…' : end === 'deck' ? ' then reshuffle' : ' ?'));
    body.appendChild(after);

    const left = { 1: 0, 2: 0, 3: 0 };
    const list = g.numbers.GetList();
    for (let i = g.numbers.GetIndex(); i < list.length; i++) left[list[i]]++;
    body.appendChild(
      el('div', 'cb-row cb-muted', `Deck: ${left[1]}× 1, ${left[2]}× 2, ${left[3]}× 3 left of ${list.length}`),
    );

    const bi = cards.findIndex(c => c.bonus);
    const range = bonusRange(g);
    let bonusText;
    if (!range) bonusText = 'Bonus cards: need a 48 on the board first';
    else if (bi >= 0) bonusText = `★ Bonus in ${bi + 2} moves (${range[0]}–${range[1]})`;
    else if (Threes.numMoves + cards.length <= 21) bonusText = 'Bonus cards start at move 22';
    else bonusText = 'No bonus before the next reshuffle';
    body.appendChild(el('div', 'cb-row cb-muted', bonusText));
  }

  function signature(g) {
    M.peekRoll(1);
    return JSON.stringify([
      Threes.state[1],
      Threes.shortBoard,
      Threes.numMoves,
      g.futureValue,
      M.gridValues(g),
      g.numbers?.GetIndex(),
      g.numbers?.GetList(),
      g.special?.GetIndex(),
      g.special?.GetList(),
      M.rolls.slice(0, 2),
      Threes.highestRank,
    ]);
  }

  function refresh(force) {
    const g = Threes.I;
    if (!g || !panel) return;
    panel.style.display = visible ? '' : 'none';
    btn.classList.toggle('on', visible);
    if (!visible) return;
    const sig = signature(g);
    if (!force && sig === lastSig) return;
    lastSig = sig;
    render(g);
  }

  function toggle() {
    visible = !visible;
    localStorage.setItem(STORE, visible ? 'on' : 'off');
    refresh(true);
  }

  const btn = M.addButton('mods-crystal', '🔮 Crystal ball', 'Show hidden game state (C)', toggle);
  M.onKey(['c'], toggle);
  build();
  M.onTick(() => refresh(false));

  M.crystalBall = { simulate, forecast, spawnValue, toggle };
})();
