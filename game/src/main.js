// Neon Clash — an original two-player fighting game.
// One screen, two fighters, health bars, ranged moves, rounds that end with a winner.
// Static files only: no network, no assets; sound is synthesized with WebAudio.

const W = 1280, H = 720, FLOOR = 612;
const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const statusEl = document.getElementById('status');
canvas.width = W; canvas.height = H;

const params = new URLSearchParams(location.search);
const SHOT = params.get('shot'); // start | play | end — deterministic scenes for screenshots
let seed = Number(params.get('seed') || 1) >>> 0;
function rnd() { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; }

// ---------- sound (synthesized, no files) ----------
let audio = null;
function beep(freq, dur, type = 'square', vol = 0.08, slide = 0) {
  if (!audio) return;
  const t = audio.currentTime;
  const o = audio.createOscillator(), g = audio.createGain();
  o.type = type; o.frequency.setValueAtTime(freq, t);
  if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, freq + slide), t + dur);
  g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  o.connect(g).connect(audio.destination); o.start(t); o.stop(t + dur);
}
const sfx = {
  punch: () => beep(180, 0.08, 'square', 0.10, -90),
  kick: () => beep(120, 0.12, 'square', 0.12, -60),
  block: () => beep(320, 0.05, 'triangle', 0.07),
  hurt: () => beep(90, 0.15, 'sawtooth', 0.10, -40),
  special: () => beep(520, 0.25, 'sawtooth', 0.07, 420),
  ko: () => { beep(70, 0.6, 'sawtooth', 0.14, -30); beep(440, 0.4, 'square', 0.06, -300); },
  jump: () => beep(240, 0.09, 'triangle', 0.05, 160),
};

// ---------- input ----------
const keys = new Set();
addEventListener('keydown', (e) => {
  if (['ArrowLeft','ArrowRight','ArrowUp','ArrowDown',' '].includes(e.key)) e.preventDefault();
  keys.add(e.key.toLowerCase());
  if (!audio) { try { audio = new (window.AudioContext || window.webkitAudioContext)(); } catch {} }
  if (game.state === 'title') {
    if (e.key === '1') startMatch(false);
    if (e.key === '2') startMatch(true);
  } else if (game.state === 'matchEnd' && e.key === 'Enter') game.state = 'title';
  else if (e.key === 'p' || e.key === 'P') game.paused = !game.paused;
});
addEventListener('keyup', (e) => keys.delete(e.key.toLowerCase()));
canvas.addEventListener('pointerdown', (e) => {
  if (!audio) { try { audio = new (window.AudioContext || window.webkitAudioContext)(); } catch {} }
  const r = canvas.getBoundingClientRect();
  const x = (e.clientX - r.left) * W / r.width, y = (e.clientY - r.top) * H / r.height;
  if (game.state === 'title') {
    if (y > 452 && y < 516) startMatch(x > W / 2);
  } else if (game.state === 'matchEnd') game.state = 'title';
});

// ---------- fighters ----------
const MOVES = {
  punch:   { startup: 0.07, active: 0.09, recover: 0.16, range: 118, dmg: 6,  push: 90,  height: 118 },
  kick:    { startup: 0.13, active: 0.11, recover: 0.26, range: 148, dmg: 11, push: 170, height: 84 },
  special: { startup: 0.20, active: 0.05, recover: 0.34, range: 0,   dmg: 14, push: 220, height: 110, cost: 35 },
};
function makeFighter(name, x, dir, colors) {
  return {
    name, x, y: FLOOR, vx: 0, vy: 0, dir, colors,
    hp: 100, energy: 20, state: 'idle', t: 0, move: null, hitDone: false,
    blocking: false, crouch: false, wins: 0, flash: 0, walkPhase: 0, cpu: false, aiT: 0, aiPlan: 'idle',
  };
}
const game = {
  state: 'title', paused: false, round: 1, timer: 60, banner: '', bannerT: 0,
  fighters: [], projectiles: [], particles: [], shake: 0, time: 0, winner: null, slowmo: 1,
};
function resetFighters(keepWins) {
  const a = makeFighter('KIRA', 360, 1, { gi: '#22d3ee', trim: '#e0faff', skin: '#f2c79b', hair: '#0e7490' });
  const b = makeFighter('DANTE', 920, -1, { gi: '#fb7185', trim: '#fff1f2', skin: '#c98a5e', hair: '#881337' });
  if (keepWins) { a.wins = game.fighters[0]?.wins || 0; b.wins = game.fighters[1]?.wins || 0; }
  b.cpu = game.vsCpu;
  game.fighters = [a, b];
  game.projectiles = []; game.particles = []; game.timer = 60; game.winner = null; game.slowmo = 1;
}
function startMatch(vsCpu) {
  game.vsCpu = vsCpu; game.round = 1;
  resetFighters(false);
  game.state = 'intro'; game.banner = 'ROUND 1'; game.bannerT = 1.4;
  announce('Round 1. Fight!');
}
function announce(s) { statusEl.textContent = s; }

function startMove(f, kind) {
  const m = MOVES[kind];
  if (kind === 'special') {
    if (f.energy < m.cost) return;
    f.energy -= m.cost;
  }
  f.state = 'attack'; f.move = kind; f.t = 0; f.hitDone = false;
  if (kind === 'special') sfx.special();
}
function hurt(def, atk, dmg, push) {
  if (def.blocking && def.y >= FLOOR - 1) {
    def.hp = Math.max(0, def.hp - Math.ceil(dmg * 0.15));
    def.vx = atk.dir * push * 0.5; def.flash = 0.08; sfx.block();
    sparks(def.x - atk.dir * 30, def.y - 120, '#fde68a', 5);
    return;
  }
  def.hp = Math.max(0, def.hp - dmg);
  def.vx = atk.dir * push; def.flash = 0.14; def.state = 'hit'; def.t = 0; def.move = null;
  atk.energy = Math.min(100, atk.energy + dmg * 0.7);
  def.energy = Math.min(100, def.energy + dmg * 0.4);
  sfx.hurt(); game.shake = Math.min(10, game.shake + dmg * 0.5);
  sparks(def.x - atk.dir * 26, def.y - 118, '#fda4af', 9);
  if (def.hp <= 0) endRound(atk);
}
function sparks(x, y, color, n) {
  for (let i = 0; i < n; i++) {
    const a = rnd() * Math.PI * 2, s = 60 + rnd() * 220;
    game.particles.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s - 60, life: 0.35 + rnd() * 0.25, color, r: 2 + rnd() * 3 });
  }
}
function endRound(winner) {
  if (game.state !== 'fight') return;
  winner.wins++;
  game.winner = winner; game.state = 'roundEnd'; game.banner = 'K.O.'; game.bannerT = 2.0; game.slowmo = 0.35;
  sfx.ko(); announce(winner.name + ' wins the round');
  const loser = game.fighters.find(f => f !== winner);
  loser.state = 'ko'; loser.t = 0;
}
function nextRound() {
  if (game.winner && game.winner.wins >= 2) {
    game.state = 'matchEnd'; game.banner = game.winner.name + ' WINS'; game.bannerT = 999;
    announce(game.winner.name + ' wins the match');
    return;
  }
  game.round++;
  resetFighters(true);
  game.state = 'intro'; game.banner = 'ROUND ' + game.round; game.bannerT = 1.4;
}

function readInput(f, foe) {
  const inp = { left: false, right: false, jump: false, block: false, punch: false, kick: false, special: false };
  if (f.cpu) return cpuInput(f, foe);
  if (f === game.fighters[0]) {
    inp.left = keys.has('a'); inp.right = keys.has('d'); inp.jump = keys.has('w'); inp.block = keys.has('s');
    inp.punch = keys.has('f'); inp.kick = keys.has('g'); inp.special = keys.has('h');
  } else {
    inp.left = keys.has('arrowleft'); inp.right = keys.has('arrowright'); inp.jump = keys.has('arrowup'); inp.block = keys.has('arrowdown');
    inp.punch = keys.has('k'); inp.kick = keys.has('l'); inp.special = keys.has(';');
  }
  return inp;
}
function cpuInput(f, foe) {
  const inp = { left: false, right: false, jump: false, block: false, punch: false, kick: false, special: false };
  f.aiT -= 1 / 60;
  const dist = Math.abs(foe.x - f.x);
  if (f.aiT <= 0) {
    f.aiT = 0.25 + rnd() * 0.4;
    const r = rnd();
    f.aiPlan = dist > 300 ? (r < 0.6 ? 'approach' : r < 0.8 ? 'special' : 'jump')
      : dist > 150 ? (r < 0.55 ? 'approach' : r < 0.75 ? 'kick' : 'block')
      : (r < 0.4 ? 'punch' : r < 0.65 ? 'kick' : r < 0.85 ? 'block' : 'retreat');
    if (foe.state === 'attack' && rnd() < 0.55) f.aiPlan = 'block';
  }
  const toward = foe.x > f.x;
  if (f.aiPlan === 'approach') { inp.left = !toward; inp.right = toward; }
  if (f.aiPlan === 'retreat') { inp.left = toward; inp.right = !toward; }
  if (f.aiPlan === 'jump') { inp.jump = true; inp.left = !toward; inp.right = toward; }
  if (f.aiPlan === 'block') inp.block = true;
  if (f.aiPlan === 'punch' && dist < 170) inp.punch = true;
  if (f.aiPlan === 'kick' && dist < 200) inp.kick = true;
  if (f.aiPlan === 'special') inp.special = true;
  return inp;
}

function updateFighter(f, foe, dt) {
  f.t += dt; f.flash = Math.max(0, f.flash - dt);
  const inp = game.state === 'fight' ? readInput(f, foe) : { left: false, right: false, jump: false, block: false, punch: false, kick: false, special: false };
  const grounded = f.y >= FLOOR - 0.5;
  if (game.state === 'fight' && f.state !== 'ko') f.dir = foe.x >= f.x ? 1 : -1;

  if (f.state === 'attack') {
    const m = MOVES[f.move];
    const total = m.startup + m.active + m.recover;
    if (f.move === 'special' && !f.hitDone && f.t >= m.startup) {
      f.hitDone = true;
      game.projectiles.push({ x: f.x + f.dir * 52, y: f.y - 118, vx: f.dir * 560, owner: f, life: 1.6 });
    }
    if (f.move !== 'special' && !f.hitDone && f.t >= m.startup && f.t <= m.startup + m.active) {
      const reachX = f.x + f.dir * m.range;
      const inX = f.dir > 0 ? (foe.x - 34 <= reachX && foe.x + 34 >= f.x) : (foe.x + 34 >= reachX && foe.x - 34 <= f.x);
      const inY = Math.abs((foe.y - m.height) - (f.y - m.height)) < 130 && foe.y > f.y - 240;
      if (inX && inY && foe.state !== 'ko') {
        f.hitDone = true;
        if (f.move === 'punch') sfx.punch(); else sfx.kick();
        hurt(foe, f, m.dmg, m.push);
      }
    }
    if (f.t >= total) { f.state = 'idle'; f.move = null; f.t = 0; }
  } else if (f.state === 'hit') {
    if (f.t > 0.28) { f.state = 'idle'; f.t = 0; }
  } else if (f.state !== 'ko' && game.state === 'fight') {
    f.blocking = inp.block && grounded;
    f.crouch = inp.block && grounded;
    if (!f.blocking) {
      if (inp.punch) startMove(f, 'punch');
      else if (inp.kick) startMove(f, 'kick');
      else if (inp.special) startMove(f, 'special');
    }
    if (f.state !== 'attack') {
      const speed = 265;
      if (inp.left) { f.vx = -speed; f.walkPhase += dt * 11; }
      else if (inp.right) { f.vx = speed; f.walkPhase += dt * 11; }
      else if (grounded) f.vx *= Math.pow(0.0001, dt);
      if (inp.jump && grounded && !f.blocking) { f.vy = -760; sfx.jump(); }
    }
  }
  // physics
  f.vy += 2100 * dt;
  f.x += f.vx * dt; f.y += f.vy * dt;
  if (f.y >= FLOOR) { f.y = FLOOR; f.vy = 0; }
  f.vx *= Math.pow(0.02, dt);
  f.x = Math.max(70, Math.min(W - 70, f.x));
  // body separation
  const gap = foe.x - f.x;
  if (Math.abs(gap) < 64 && Math.abs(foe.y - f.y) < 120 && foe.state !== 'ko' && f.state !== 'ko') {
    f.x -= Math.sign(gap || 1) * (64 - Math.abs(gap)) * 0.5;
  }
  f.energy = Math.min(100, f.energy + dt * 2.2);
}

function update(dt) {
  game.time += dt;
  if (game.bannerT > 0 && game.bannerT < 900) game.bannerT -= dt;
  game.shake = Math.max(0, game.shake - dt * 26);
  for (const p of game.particles) { p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 500 * dt; p.life -= dt; }
  game.particles = game.particles.filter(p => p.life > 0);
  if (game.state === 'title' || game.state === 'matchEnd') return;
  if (game.state === 'intro') {
    if (game.bannerT <= 0) { game.state = 'fight'; game.banner = 'FIGHT!'; game.bannerT = 0.7; }
    return;
  }
  if (game.state === 'roundEnd') {
    const [a, b] = game.fighters;
    updateFighter(a, b, dt * game.slowmo); updateFighter(b, a, dt * game.slowmo);
    if (game.bannerT <= 0) nextRound();
    return;
  }
  // fight
  game.timer -= dt;
  const [a, b] = game.fighters;
  updateFighter(a, b, dt); updateFighter(b, a, dt);
  for (const pr of game.projectiles) {
    pr.x += pr.vx * dt; pr.life -= dt;
    const foe = pr.owner === a ? b : a;
    if (Math.abs(pr.x - foe.x) < 46 && Math.abs(pr.y - (foe.y - 118)) < 96 && foe.state !== 'ko') {
      pr.life = 0; hurt(foe, pr.owner, MOVES.special.dmg, MOVES.special.push);
    }
  }
  game.projectiles = game.projectiles.filter(p => p.life > 0 && p.x > -60 && p.x < W + 60);
  if (game.timer <= 0) {
    game.timer = 0;
    endRound(a.hp === b.hp ? (a.energy >= b.energy ? a : b) : (a.hp > b.hp ? a : b));
  }
}

// ---------- drawing ----------
function drawStage() {
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, '#0b1026'); g.addColorStop(0.55, '#1b1140'); g.addColorStop(1, '#2a0f2e');
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  // moon + skyline
  ctx.fillStyle = '#f5f3ce'; ctx.beginPath(); ctx.arc(1168, 216, 34, 0, 7); ctx.fill();
  ctx.fillStyle = 'rgba(245,243,206,0.12)'; ctx.beginPath(); ctx.arc(1168, 216, 60, 0, 7); ctx.fill();
  ctx.fillStyle = '#12102e';
  const buildings = [[0,300,120],[110,240,90],[190,340,140],[320,210,80],[390,290,120],[500,250,95],[585,330,150],[725,220,85],[800,300,120],[910,255,100],[1000,320,130],[1120,235,90],[1200,300,80]];
  for (const [x, y, w] of buildings) ctx.fillRect(x, y, w, FLOOR - y);
  ctx.fillStyle = 'rgba(253,224,71,0.75)';
  for (let i = 0; i < 90; i++) {
    const bx = buildings[i % buildings.length];
    ctx.fillRect(bx[0] + 8 + (i * 37) % Math.max(10, bx[2] - 16), bx[1] + 14 + (i * 53) % 150, 5, 7);
  }
  // neon sign
  ctx.save();
  ctx.font = 'bold 30px system-ui, sans-serif'; ctx.textAlign = 'center';
  ctx.shadowColor = '#22d3ee'; ctx.shadowBlur = 18; ctx.fillStyle = '#a5f3fc';
  ctx.fillText('NEON CLASH', 640, 150);
  ctx.shadowColor = '#fb7185'; ctx.fillStyle = '#fecdd3'; ctx.font = 'bold 15px system-ui, sans-serif';
  ctx.fillText('ROOFTOP ARENA', 640, 176);
  ctx.restore();
  // floor
  const fg = ctx.createLinearGradient(0, FLOOR, 0, H);
  fg.addColorStop(0, '#241b3a'); fg.addColorStop(1, '#0d0a1a');
  ctx.fillStyle = fg; ctx.fillRect(0, FLOOR, W, H - FLOOR);
  ctx.fillStyle = '#67e8f9'; ctx.fillRect(0, FLOOR, W, 3);
  ctx.strokeStyle = 'rgba(103,232,249,0.16)'; ctx.lineWidth = 2;
  for (let i = 0; i < 9; i++) { ctx.beginPath(); ctx.moveTo(i * 160, FLOOR + 6); ctx.lineTo(i * 160 - 60, H); ctx.stroke(); }
}

function limb(x1, y1, x2, y2, w, color) {
  ctx.strokeStyle = color; ctx.lineWidth = w; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
}
function drawFighter(f) {
  const c = f.colors, d = f.dir;
  const bounce = f.state === 'idle' ? Math.sin(game.time * 6 + (f === game.fighters[0] ? 0 : 2)) * 3 : 0;
  const hipY = f.y - 86 + bounce + (f.crouch ? 22 : 0);
  const shoulderY = hipY - 58;
  const headY = shoulderY - 26;
  ctx.save();
  if (f.flash > 0) ctx.globalAlpha = 0.75;
  // shadow
  ctx.fillStyle = 'rgba(0,0,0,0.4)';
  ctx.beginPath(); ctx.ellipse(f.x, FLOOR + 10, 52, 9, 0, 0, 7); ctx.fill();
  if (f.state === 'ko') {
    limb(f.x - 60, f.y - 12, f.x + 40, f.y - 16, 15, c.gi);
    limb(f.x + 30, f.y - 14, f.x + 86, f.y - 8, 12, c.gi);
    ctx.fillStyle = c.skin; ctx.beginPath(); ctx.arc(f.x - 74, f.y - 14, 13, 0, 7); ctx.fill();
    ctx.fillStyle = c.hair; ctx.beginPath(); ctx.arc(f.x - 76, f.y - 19, 12, Math.PI, 0); ctx.fill();
    ctx.restore(); return;
  }
  const walk = (f.state === 'idle' && Math.abs(f.vx) > 30) ? Math.sin(f.walkPhase) * 16 : 0;
  const air = f.y < FLOOR - 2;
  // legs
  let footF = [f.x + d * 26 + walk, f.y], footB = [f.x - d * 30 - walk, f.y];
  if (air) { footF = [f.x + d * 34, f.y - 26]; footB = [f.x - d * 18, f.y - 40]; }
  if (f.state === 'attack' && f.move === 'kick') {
    const m = MOVES.kick, ext = Math.min(1, f.t / m.startup);
    footF = [f.x + d * (26 + 96 * ext), f.y - 62 * ext];
  }
  limb(f.x, hipY, footB[0], footB[1], 13, c.gi);
  limb(f.x, hipY, footF[0], footF[1], 13, c.gi);
  // torso
  limb(f.x, hipY, f.x + d * 4, shoulderY, 21, c.gi);
  ctx.strokeStyle = c.trim; ctx.lineWidth = 4;
  ctx.beginPath(); ctx.moveTo(f.x - 10, hipY - 6); ctx.lineTo(f.x + 10, hipY - 6); ctx.stroke();
  // arms
  let handF = [f.x + d * 34, shoulderY + 16], handB = [f.x - d * 16, shoulderY + 24];
  if (f.blocking) { handF = [f.x + d * 26, shoulderY + 4]; handB = [f.x + d * 22, shoulderY + 30]; }
  if (f.state === 'attack' && f.move === 'punch') {
    const m = MOVES.punch, ext = Math.min(1, f.t / m.startup);
    handF = [f.x + d * (34 + 72 * ext), shoulderY + 10];
  }
  if (f.state === 'attack' && f.move === 'special') {
    handF = [f.x + d * 46, shoulderY + 8]; handB = [f.x + d * 40, shoulderY + 22];
    ctx.save(); ctx.shadowColor = c.gi; ctx.shadowBlur = 22; ctx.fillStyle = c.trim;
    ctx.beginPath(); ctx.arc(f.x + d * 56, shoulderY + 12, 10 + Math.sin(game.time * 30) * 2, 0, 7); ctx.fill(); ctx.restore();
  }
  if (f.state === 'hit') { handF = [f.x - d * 22, shoulderY + 2]; handB = [f.x - d * 30, shoulderY + 26]; }
  limb(f.x + d * 4, shoulderY + 4, handB[0], handB[1], 11, c.gi);
  limb(f.x + d * 4, shoulderY + 4, handF[0], handF[1], 11, c.gi);
  ctx.fillStyle = c.skin;
  ctx.beginPath(); ctx.arc(handF[0], handF[1], 8, 0, 7); ctx.fill();
  ctx.beginPath(); ctx.arc(handB[0], handB[1], 8, 0, 7); ctx.fill();
  // head
  ctx.fillStyle = c.skin; ctx.beginPath(); ctx.arc(f.x + d * 6, headY, 16, 0, 7); ctx.fill();
  ctx.fillStyle = c.hair; ctx.beginPath(); ctx.arc(f.x + d * 4, headY - 5, 15, Math.PI * 0.95, Math.PI * 2.05); ctx.fill();
  ctx.fillRect(f.x + d * 4 - 15, headY - 8, 30, 5);
  ctx.fillStyle = '#111827'; ctx.beginPath(); ctx.arc(f.x + d * 13, headY + 1, 2.4, 0, 7); ctx.fill();
  if (f.blocking) {
    ctx.strokeStyle = 'rgba(253,224,71,0.85)'; ctx.lineWidth = 4;
    ctx.beginPath(); ctx.arc(f.x + d * 30, f.y - 96, 44, -1.1, 1.1); ctx.stroke();
  }
  ctx.restore();
}

function bar(x, y, w, h, frac, color, flip) {
  ctx.fillStyle = 'rgba(0,0,0,0.55)'; ctx.fillRect(x - 3, y - 3, w + 6, h + 6);
  ctx.fillStyle = '#3f3f46'; ctx.fillRect(x, y, w, h);
  ctx.fillStyle = color;
  const fw = Math.max(0, w * frac);
  ctx.fillRect(flip ? x + w - fw : x, y, fw, h);
}
function drawHud() {
  const [a, b] = game.fighters;
  if (!a) return;
  ctx.font = 'bold 20px system-ui, sans-serif'; ctx.textAlign = 'left';
  ctx.fillStyle = '#a5f3fc'; ctx.fillText(a.name, 36, 38);
  ctx.textAlign = 'right'; ctx.fillStyle = '#fecdd3'; ctx.fillText(b.name, W - 36, 38);
  bar(36, 48, 470, 20, a.hp / 100, a.hp > 30 ? '#4ade80' : '#f87171', false);
  bar(W - 506, 48, 470, 20, b.hp / 100, b.hp > 30 ? '#4ade80' : '#f87171', true);
  bar(36, 76, 300, 9, a.energy / 100, '#facc15', false);
  bar(W - 336, 76, 300, 9, b.energy / 100, '#facc15', true);
  ctx.fillStyle = '#fde68a';
  for (let i = 0; i < a.wins; i++) { ctx.beginPath(); ctx.arc(52 + i * 22, 102, 7, 0, 7); ctx.fill(); }
  for (let i = 0; i < b.wins; i++) { ctx.beginPath(); ctx.arc(W - 52 - i * 22, 102, 7, 0, 7); ctx.fill(); }
  ctx.textAlign = 'center'; ctx.fillStyle = '#fff';
  ctx.font = 'bold 44px system-ui, sans-serif';
  ctx.fillText(String(Math.max(0, Math.ceil(game.timer))), W / 2, 72);
  ctx.font = 'bold 15px system-ui, sans-serif'; ctx.fillStyle = '#c4b5fd';
  ctx.fillText('ROUND ' + game.round, W / 2, 96);
}
function drawBanner() {
  if (game.bannerT <= 0 || !game.banner) return;
  ctx.save(); ctx.textAlign = 'center';
  ctx.font = '900 92px system-ui, sans-serif';
  ctx.shadowColor = '#f472b6'; ctx.shadowBlur = 26;
  ctx.fillStyle = '#fff'; ctx.fillText(game.banner, W / 2, 330);
  ctx.restore();
}
function drawTitle() {
  ctx.textAlign = 'center';
  ctx.font = '900 96px system-ui, sans-serif';
  ctx.save(); ctx.shadowColor = '#22d3ee'; ctx.shadowBlur = 30; ctx.fillStyle = '#ecfeff';
  ctx.fillText('NEON CLASH', W / 2, 250); ctx.restore();
  ctx.font = 'bold 22px system-ui, sans-serif'; ctx.fillStyle = '#fda4af';
  ctx.fillText('Two fighters. One rooftop. First to win two rounds takes the night.', W / 2, 292);
  ctx.fillStyle = 'rgba(255,255,255,0.08)'; ctx.fillRect(240, 452, 360, 64); ctx.fillRect(680, 452, 360, 64);
  ctx.strokeStyle = '#22d3ee'; ctx.strokeRect(240, 452, 360, 64);
  ctx.strokeStyle = '#fb7185'; ctx.strokeRect(680, 452, 360, 64);
  ctx.font = 'bold 26px system-ui, sans-serif';
  ctx.fillStyle = '#a5f3fc'; ctx.fillText('1 · VS CPU', 420, 493);
  ctx.fillStyle = '#fecdd3'; ctx.fillText('2 · 2 PLAYERS', 860, 493);
  ctx.font = '16px system-ui, sans-serif'; ctx.fillStyle = '#e5e7eb';
  ctx.fillText('P1: A/D move · W jump · S block · F punch · G kick · H special (35 energy)', W / 2, 560);
  ctx.fillText('P2: ←/→ move · ↑ jump · ↓ block · K punch · L kick · ; special      P pause', W / 2, 586);
}
function drawMatchEnd() {
  drawHud();
  ctx.textAlign = 'center';
  ctx.font = '900 84px system-ui, sans-serif';
  ctx.save(); ctx.shadowColor = '#facc15'; ctx.shadowBlur = 26; ctx.fillStyle = '#fef9c3';
  ctx.fillText(game.winner.name + ' WINS', W / 2, 320); ctx.restore();
  ctx.font = 'bold 22px system-ui, sans-serif'; ctx.fillStyle = '#e5e7eb';
  ctx.fillText('Press Enter or click for the title screen', W / 2, 372);
}
function draw() {
  ctx.save();
  if (game.shake > 0) ctx.translate((rnd() - 0.5) * game.shake, (rnd() - 0.5) * game.shake);
  drawStage();
  if (game.state === 'title') { drawTitle(); ctx.restore(); return; }
  for (const f of game.fighters) drawFighter(f);
  for (const pr of game.projectiles) {
    ctx.save(); ctx.shadowColor = pr.owner.colors.gi; ctx.shadowBlur = 24;
    ctx.fillStyle = pr.owner.colors.trim;
    ctx.beginPath(); ctx.arc(pr.x, pr.y, 13, 0, 7); ctx.fill(); ctx.restore();
  }
  for (const p of game.particles) {
    ctx.globalAlpha = Math.max(0, p.life * 2.4); ctx.fillStyle = p.color;
    ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, 7); ctx.fill();
  }
  ctx.globalAlpha = 1;
  ctx.restore();
  if (game.state === 'matchEnd') drawMatchEnd(); else { drawHud(); drawBanner(); }
  if (game.paused) {
    ctx.textAlign = 'center'; ctx.font = '900 54px system-ui, sans-serif'; ctx.fillStyle = '#fff';
    ctx.fillText('PAUSED', W / 2, 360);
  }
}

// ---------- screenshot scenes (real renders of this game's own code) ----------
function setupShot() {
  if (SHOT === 'start') { game.state = 'title'; return; }
  game.vsCpu = true;
  resetFighters(false);
  const [a, b] = game.fighters;
  if (SHOT === 'play') {
    game.state = 'fight'; game.timer = 42; game.round = 2;
    a.x = 470; b.x = 700; a.hp = 72; b.hp = 58; a.energy = 64; b.energy = 41; a.wins = 1;
    a.state = 'attack'; a.move = 'kick'; a.t = MOVES.kick.startup + 0.04;
    b.state = 'hit'; b.t = 0.05; b.flash = 0.1;
    game.projectiles.push({ x: 830, y: b.y - 118, vx: -560, owner: b, life: 1 });
    sparks(640, 500, '#fda4af', 10);
    game.banner = ''; game.bannerT = 0;
  } else if (SHOT === 'end') {
    game.state = 'fight'; game.timer = 17; game.round = 3;
    a.x = 520; b.x = 760; a.hp = 46; b.hp = 4; a.wins = 1; b.wins = 1;
    a.state = 'attack'; a.move = 'punch'; a.t = MOVES.punch.startup + 0.03;
    hurt(b, a, 10, 200);
    game.bannerT = 2.0;
  }
}
setupShot();

let last = performance.now();
function frame(now) {
  const dt = Math.min(0.033, (now - last) / 1000); last = now;
  if (!game.paused && !SHOT) update(dt);
  if (SHOT) { game.time += 1 / 60; for (const p of game.particles) { p.x += p.vx / 60; p.y += p.vy / 60; } }
  draw();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
