// Shared helpers for our local mods (undo, crystal ball).
// Loaded after Threes.js and before the game object is created, so prototype patches apply.
(() => {
  'use strict';
  const C = window.$hxClasses;
  const Threes = C.Threes;

  const M = (window.ThreesMods = {
    C,
    Threes,
    get game() {
      return Threes.I;
    },

    // Wrap obj[name] as fn(original, ...args) with `this` preserved.
    wrap(obj, name, fn) {
      const orig = obj[name];
      obj[name] = function (...args) {
        return fn.call(this, orig, ...args);
      };
    },

    // Spawn randomness (which edge slot the new card enters, the exact bonus value) is normally
    // rolled inside DoSpawn at key press. We draw it from a pre-rolled queue instead (same
    // distribution), so the crystal ball can show it and undo can replay it.
    rolls: [],
    peekRoll(i) {
      while (M.rolls.length <= i) M.rolls.push(Math.random());
      return M.rolls[i];
    },
    takeRoll() {
      return M.rolls.length ? M.rolls.shift() : Math.random();
    },
    // Same contract as Threes.prototype.RandomRangei / Std.random: lo + [0, hi - lo).
    rangei(lo, hi, roll) {
      return hi - lo > 0 ? lo + Math.floor(roll * (hi - lo)) : lo;
    },

    // Periodic UI refresh.
    tickers: [],
    onTick(fn) {
      M.tickers.push(fn);
    },

    // Grid helpers. Grid index = x + 4 * y; y = 0 is the bottom row, x = 0 the left column.
    gridValues(game = M.game) {
      const out = [];
      for (let i = 0; i < Threes.kMaxGridLength; i++) {
        const s = game.grid[i];
        out.push(s.type === C.SlotType.EMPTY ? 0 : s.value);
      }
      return out;
    },

    toast(msg) {
      M.toolbar();
      const el = document.getElementById('mods-toast');
      el.textContent = msg;
      el.classList.add('show');
      clearTimeout(M._toastTimer);
      M._toastTimer = setTimeout(() => el.classList.remove('show'), 1200);
    },

    addButton(id, label, title, onClick) {
      const b = document.createElement('button');
      b.id = id;
      b.type = 'button';
      b.textContent = label;
      b.title = title;
      b.addEventListener('mousedown', e => e.preventDefault()); // keep keyboard focus on the game
      b.addEventListener('click', onClick);
      M.toolbar().appendChild(b);
      return b;
    },
    toolbar() {
      let bar = document.getElementById('mods-toolbar');
      if (!bar) {
        bar = document.createElement('div');
        bar.id = 'mods-toolbar';
        document.body.appendChild(bar);
        const toast = document.createElement('div');
        toast.id = 'mods-toast';
        document.body.appendChild(toast);
      }
      return bar;
    },

    // Key bindings shared by all mods: 'u', 'Ctrl+z', 'Backspace', ... -> fn(event).
    keys: {},
    onKey(keys, fn) {
      for (const k of keys) M.keys[k] = fn;
    },
  });

  M.wrap(Threes.prototype, 'DoSpawn', function (orig, ...args) {
    this.RandomRangei = (lo, hi) => (hi - lo > 0 ? M.rangei(lo, hi, M.takeRoll()) : lo);
    try {
      return orig.apply(this, args);
    } finally {
      delete this.RandomRangei;
    }
  });

  window.addEventListener(
    'keydown',
    e => {
      if (e.altKey || e.metaKey) return;
      const key = (e.ctrlKey ? 'Ctrl+' : '') + (e.key.length === 1 ? e.key.toLowerCase() : e.key);
      const fn = M.keys[key];
      if (!fn) return;
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat || fn.repeat) fn(e);
    },
    true,
  );

  setInterval(() => {
    if (!M.game) return;
    for (const fn of M.tickers) {
      try {
        fn();
      } catch (err) {
        console.error('[mods]', err);
      }
    }
  }, 150);
})();
