import { Chess, type Move } from 'chess.js';
import * as THREE from 'three';
import { createScene } from './scene';
import { createRobot, ROBOT_CONFIG } from './robot';
import { createEngine } from './engine';
import { connectVoice, setMicOpen, parseMove } from './voice';
import { openingFor } from './openings';
import type { Mode, Personality, VoiceApi } from './types';

const chess = new Chess();
const stage = document.getElementById('stage')!;
const scene = createScene(stage);
scene.setFen(chess.fen());
ROBOT_CONFIG.home.set(5.7, 0, 0.6);
ROBOT_CONFIG.graveY = -0.23;
ROBOT_CONFIG.scale = 1.6; // ~king height: small but readable on camera
const ROBOT_SPEED = 1.6; // demo pace
let speedMul = ROBOT_SPEED;
const robot = createRobot(scene.scene, scene.squareToWorld, (fn) => scene.onTick((dt) => fn(dt * speedMul)));
const engine = createEngine();

let personality: Personality = 'sassy';
let mode: Mode = 'classic';
let voice: VoiceApi | null = null;
let busy = false;           // robot/engine working
let lastEval = 20;          // cp, White's view

// shift the rendered shot left so the right-hand panel doesn't cover the robot
const PANEL_SHIFT = 150;
function applyViewOffset() {
  const w = window.innerWidth, h = window.innerHeight;
  if (w > 900) scene.camera.setViewOffset(w, h, PANEL_SHIFT, 0, w, h); else scene.camera.clearViewOffset();
}
applyViewOffset();
window.addEventListener('resize', applyViewOffset);

// ---------- HUD ----------
const hud = document.getElementById('hud')!;
const seg = (id: string, label: string, opts: [string, string][]) =>
  `<div class="seg-wrap"><span class="seg-label">${label}</span><div class="seg" id="${id}">${opts.map(([v, t], i) => `<button data-v="${v}" class="${i === 0 ? 'on' : ''}">${t}</button>`).join('')}</div></div>`;
hud.innerHTML = `
  <div class="hud-top">
    <div class="brand">THEATRE&nbsp;CHESS<small>a voice-driven chess opera</small></div>
    <button id="menu-btn" class="menu-btn" aria-label="Settings">☰</button>
    <div class="controls" id="drawer">
      <div class="drawer-h">Settings <button id="menu-close" class="menu-close" aria-label="Close">✕</button></div>
      ${seg('seg-persona', 'Robot', [['sassy', 'Sassy'], ['butler', 'Butler']])}
      ${seg('seg-mode', 'Stage', [['classic', 'Theatre'], ['noir', 'Noir']])}
      ${seg('seg-pieces', 'Pieces', [['classic', 'Wood'], ['model', 'Sculpted'], ['marble', 'Marble'], ['gold', 'Gold']])}
      ${seg('seg-cam', 'Camera', [['gallery', 'Gallery'], ['closeup', 'Close'], ['overhead', 'Top'], ['robot', 'Robot']])}
      <button id="reset-btn" class="reset-btn">↺ Reset the game</button>
      <a id="slides-link" class="slides-link" href="/slides/" target="_blank" rel="noopener">▶ View the slides</a>
      <div class="drawer-foot">drag to orbit · scroll to zoom · keys 1–4<br>poke or drag the robot</div>
    </div>
  </div>
  <aside class="panel">
    <div id="status" class="status">press Start</div>
    <div class="panel-h">Voice</div>
    <div id="feed" class="feed"><div class="feed-empty">Hold <kbd>M</kbd> and say a move — "bishop d4"</div></div>
    <div class="panel-h">Moves <span id="eval" class="eval"></span></div>
    <ol id="moves" class="moves"></ol>
  </aside>
  <div class="hud-bottom">
    <span class="powered">Powered by <b>Inworld</b> Realtime</span>
    <span id="latency" class="latency">— ms</span>
    <span id="mic" class="mic muted"><span class="dot"></span><span id="mic-label">MUTED — hold <kbd>M</kbd> to talk</span></span>
  </div>
  <input id="debug" class="debug" placeholder="type a move (debug) ⏎" />
`;
const $ = (id: string) => document.getElementById(id)!;
const debugInput = $('debug') as HTMLInputElement;
function bindSeg(id: string, fn: (v: string) => void) {
  const root = $(id);
  root.querySelectorAll('button').forEach((b) => (b as HTMLButtonElement).onclick = () => {
    root.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
    fn((b as HTMLButtonElement).dataset.v!);
  });
}
const pickSeg = (id: string, v: string) => ($(id).querySelector(`button[data-v="${v}"]`) as HTMLButtonElement | null)?.click();
bindSeg('seg-persona', (v) => {
  personality = v as Personality;
  voice?.setPersonality(personality);
  robot.setMood(personality === 'butler' ? 'bow' : 'smug');
});
bindSeg('seg-mode', (v) => {
  mode = v as Mode;
  scene.setMode(mode); robot.setMode(mode);
  document.body.dataset.mode = mode;
});
const drawer = $('drawer');
$('menu-btn').onclick = () => drawer.classList.toggle('open');
$('menu-close').onclick = () => drawer.classList.remove('open');
$('reset-btn').onclick = () => { drawer.classList.remove('open'); void resetGame(); };
bindSeg('seg-pieces', (v) => scene.setPieceStyle?.(v as any));
bindSeg('seg-cam', (v) => scene.setView?.(v as any));
const CAMS = ['gallery', 'closeup', 'overhead', 'robot'];

function setMic(open: boolean) {
  setMicOpen(open);
  $('mic').classList.toggle('muted', !open);
  $('mic-label').innerHTML = open ? 'LISTENING — release <kbd>M</kbd> when done' : 'MUTED — hold <kbd>M</kbd> to talk';
}
window.addEventListener('keydown', (e) => {
  if (document.activeElement === debugInput) return;
  if (e.key === 'm' || e.key === 'M') { if (!e.repeat) setMic(true); e.preventDefault(); return; }
  if (e.key >= '1' && e.key <= '4') pickSeg('seg-cam', CAMS[+e.key - 1]);
});
window.addEventListener('keyup', (e) => { if (e.key === 'm' || e.key === 'M') setMic(false); });
window.addEventListener('blur', () => setMic(false));
window.addEventListener('keydown', (e) => {
  if (e.key === '`') { debugInput.classList.toggle('show'); debugInput.focus(); e.preventDefault(); }
});
debugInput.onkeydown = async (e) => {
  if (e.key !== 'Enter') return;
  const text = debugInput.value.trim(); debugInput.value = '';
  heard(text, null, true);
  await onMove(text);
};

function setStatus(s: string) { $('status').textContent = s; }
const esc = (t: string) => t.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]!));
let pendingChip: HTMLElement | null = null;
function pushFeed(html: string, cls: string): HTMLElement {
  const feed = $('feed');
  feed.querySelector('.feed-empty')?.remove();
  const d = document.createElement('div'); d.className = 'line ' + cls; d.innerHTML = html;
  feed.appendChild(d);
  while (feed.children.length > 14) feed.firstElementChild!.remove();
  feed.scrollTop = feed.scrollHeight;
  return d;
}
// user transcript line + a chip that resolves to legal / illegal / not-a-move
function heard(transcript: string, san: string | null, expectMove = !!san) {
  const last = $('feed').lastElementChild as HTMLElement | null;
  if (last?.classList.contains('user') && last.dataset.t === transcript && !last.querySelector('.chip.legal,.chip.illegal')) last.remove();
  const d = pushFeed(`<span class="who">You</span> “${esc(transcript)}”${expectMove ? ` <span class="chip pending">${san ? esc(san) : '…'}</span>` : ' <span class="chip none">no move</span>'}`, 'user');
  d.dataset.t = transcript;
  pendingChip = expectMove ? d.querySelector('.chip') : null;
}
function resolveChip(ok: boolean, san: string, why?: string) {
  if (!pendingChip) { const d = pushFeed(`<span class="chip"></span>`, 'user'); pendingChip = d.querySelector('.chip'); }
  pendingChip!.className = 'chip ' + (ok ? 'legal' : 'illegal');
  pendingChip!.innerHTML = ok ? `<code>${esc(san)}</code> ✓ legal` : `<code>${esc(san)}</code> ✗ ${esc(why ?? 'illegal')}`;
  pendingChip = null;
}
function setCaption(role: 'user' | 'robot', t: string) {
  if (role === 'user') { if (!pendingChip) heard(t, null, true); return; }
  pushFeed(`<span class="who robot">Robot</span> ${esc(t)}`, 'robot');
  showBubble(t);
}
function renderMoves() {
  const h = chess.history();
  let html = '';
  for (let i = 0; i < h.length; i += 2) html += `<li><span>${h[i]}</span><span>${h[i + 1] ?? ''}</span></li>`;
  const el = $('moves'); el.innerHTML = html; el.scrollTop = el.scrollHeight;
  const e = Math.max(-999, Math.min(999, lastEval)) / 100;
  $('eval').textContent = `${e >= 0 ? '+' : ''}${e.toFixed(1)}`;
}
renderMoves();

// ---------- robot speech bubble + poke / pick-up ----------
const bubble = document.createElement('div');
bubble.id = 'bubble'; document.body.appendChild(bubble);
let bubbleUntil = 0;
function showBubble(text: string, ms = Math.min(9000, 2500 + text.length * 55)) {
  bubble.textContent = text; bubble.classList.add('show'); bubbleUntil = performance.now() + ms;
}
const headPos = new THREE.Vector3();
scene.onTick(() => {
  const root = robot.root; if (!root) return;
  root.getWorldPosition(headPos); headPos.y += 1.35;
  headPos.project(scene.camera);
  const x = (headPos.x * 0.5 + 0.5) * window.innerWidth, y = (-headPos.y * 0.5 + 0.5) * window.innerHeight;
  bubble.style.transform = `translate(${x}px, ${y}px) translate(-50%, -100%)`;
  if (bubbleUntil && performance.now() > bubbleUntil) { bubble.classList.remove('show'); bubbleUntil = 0; }
});
const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), liftPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -0.9), hit = new THREE.Vector3();
const setNdc = (e: PointerEvent) => { const r = (e.target as HTMLElement).getBoundingClientRect?.() ?? { left: 0, top: 0, width: innerWidth, height: innerHeight }; ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1); };
let lastPoke = 0;
function react(note: string, fallback: string, mood: 'shock' | 'sigh' | 'smug') {
  robot.setMood(mood);
  if (voice && performance.now() - lastPoke > 2500) { lastPoke = performance.now(); voice.say(note); }
  else showBubble(fallback, 2200);
}
const canvas = stage.querySelector('canvas');
if (canvas) canvas.addEventListener('pointerdown', (e) => {
  const root = robot.root; if (!root) return;
  setNdc(e); ray.setFromCamera(ndc, scene.camera);
  if (!ray.intersectObject(root, true).length) return; // not the robot → let orbit handle it
  e.stopImmediatePropagation(); e.preventDefault();
  const sx = e.clientX, sy = e.clientY; let lifted = false;
  const move = (ev: PointerEvent) => {
    if (!lifted && Math.hypot(ev.clientX - sx, ev.clientY - sy) > 8) {
      if (busy || robot.isBusy?.()) { showBubble("Not now — I'm hauling!", 1800); cleanup(); return; }
      lifted = true; showBubble('Whoa whoa whoa — put me DOWN!', 3000); robot.setMood('shock');
    }
    if (lifted) { setNdc(ev); ray.setFromCamera(ndc, scene.camera); if (ray.ray.intersectPlane(liftPlane, hit)) robot.hold?.(hit.clone()); }
  };
  const up = () => {
    cleanup();
    if (lifted) {
      robot.hold?.(new THREE.Vector3(hit.x, 0, hit.z)); robot.hold?.(null);
      react('[GAME] The player just picked you up by the head, swung you around the theatre and plonked you down. React in character: you feel queasy/dizzy/seasick. One short line.', "Ugh… I'm feeling queasy…", 'sigh');
    } else {
      react('[GAME] The player just poked you with the mouse. React with a short "Owww!" style line in character.', 'Owww!', 'shock');
    }
  };
  const cleanup = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
  window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
}, { capture: true });

// ---------- move execution (the only place pieces move) ----------
async function animate(m: Move) {
  const piece = scene.pieceAt(m.from);
  let captured = null;
  if (m.flags.includes('e')) {
    const capSq = m.to[0] + m.from[1];
    captured = scene.removePiece(capSq);
  } else if (m.captured) {
    captured = scene.removePiece(m.to);
  }
  if (piece) {
    await robot.carry(piece, m.from, m.to, captured);
    scene.movePieceRecord(m.from, m.to);
  }
  if (m.flags.includes('k') || m.flags.includes('q')) {
    const r = m.color === 'w' ? '1' : '8';
    const [rf, rt] = m.flags.includes('k') ? ['h' + r, 'f' + r] : ['a' + r, 'd' + r];
    const rook = scene.pieceAt(rf);
    if (rook) { await robot.carry(rook, rf, rt, null); scene.movePieceRecord(rf, rt); }
  }
  if (m.promotion || !piece) scene.setFen(chess.fen()); // resync (promotion swaps the mesh)
}

function evalLabel(delta: number) {
  if (delta <= -250) return 'BLUNDER';
  if (delta <= -100) return 'MISTAKE';
  if (delta <= -40) return 'INACCURACY';
  if (delta >= 80) return 'STRONG MOVE';
  return 'SOLID';
}
const fmt = (cp: number) => Math.abs(cp) >= 9000 ? (cp > 0 ? 'White mates' : 'Black mates') : `${cp >= 0 ? '+' : ''}${(cp / 100).toFixed(1)}`;

function gameOverText(): string | null {
  if (!chess.isGameOver()) return null;
  if (chess.isCheckmate()) return chess.turn() === 'w' ? 'CHECKMATE: Black (the computer) wins.' : 'CHECKMATE: White (the player) wins!';
  return 'DRAW (' + (chess.isStalemate() ? 'stalemate' : chess.isThreefoldRepetition() ? 'repetition' : 'insufficient material / 50-move') + ').';
}

// Loose SAN from speech → a real legal move (throws if none/ambiguous)
function resolveMove(raw: string): Move {
  const s = (/\s/.test(raw.trim()) ? parseMove(raw) ?? raw : raw).replace(/\s+/g, '').replace(/[!?+#.]/g, '');
  try { return chess.move(s); } catch {}
  try { return chess.move(s, { strict: false }); } catch {}
  const legal = chess.moves({ verbose: true });
  const uci = s.toLowerCase().match(/^([a-h][1-8])-?x?([a-h][1-8])([qrbn])?$/);
  if (uci) { const c = legal.find(x => x.from === uci[1] && x.to === uci[2]); if (c) return chess.move({ from: c.from, to: c.to, promotion: uci[3] ?? 'q' }); }
  const to = s.match(/([a-h][1-8])(?:=?([QRBNqrbn]))?$/i)?.[1]?.toLowerCase();
  if (to) {
    const pieceLetter = /^[NBRQK]/.test(s) ? s[0].toLowerCase() : (/^[nrqk]/.test(s) ? s[0] : null);
    let cands = legal.filter(x => x.to === to && (pieceLetter ? x.piece === pieceLetter : true));
    if (!pieceLetter && cands.length > 1) { const pawns = cands.filter(x => x.piece === 'p'); if (pawns.length) cands = pawns; }
    if (s.includes('x')) { const caps = cands.filter(x => x.captured); if (caps.length) cands = caps; }
    if (cands.length === 1) return chess.move(cands[0].san);
  }
  throw new Error('illegal');
}

async function onMove(sanRaw: string): Promise<string> {
  const san = sanRaw.trim();
  if (busy) { resolveChip(false, san, 'robot busy'); return `ILLEGAL: not now — the robot is still busy moving pieces. Ask the player to wait a second. No move was made.`; }
  if (chess.isGameOver()) return `ILLEGAL: the game is over (${gameOverText()}). No move was made.`;
  if (chess.turn() !== 'w') return `ILLEGAL: it's Black's turn. No move was made.`;
  let m: Move;
  try { m = resolveMove(san); }
  catch {
    robot.setMood('shock');
    resolveChip(false, san);
    const legal = chess.moves().slice(0, 12).join(', ');
    return `ILLEGAL: "${san}" is not a legal move for White here. No move was made. Some legal moves: ${legal}.`;
  }
  busy = true;
  resolveChip(true, m.san);
  const before = lastEval;
  let after = before;
  try { after = await engine.evaluate(chess.fen()); } catch {}
  lastEval = after;
  renderMoves();
  const label = evalLabel(after - before);
  const book1 = bookNote();
  robot.setMood(label === 'BLUNDER' || label === 'MISTAKE' ? 'sigh' : label === 'STRONG MOVE' ? 'shock' : 'smug');
  // animate the player's move, then Stockfish replies (in background; tool result returns now)
  void (async () => {
    try {
      setStatus('robot hauling…');
      await animate(m);
      const over = gameOverText();
      if (over) { voice?.say(`[GAME] ${over} React in character.`); busy = false; return; }
      setStatus('the computer is thinking…');
      const best = await engine.bestMove(chess.fen());
      let bm: Move;
      try { bm = chess.move({ from: best.from, to: best.to, promotion: best.promotion ?? 'q' }); }
      catch { const ms = chess.moves({ verbose: true }); bm = chess.move(ms[Math.floor(Math.random() * ms.length)]); }
      let e2 = lastEval; try { e2 = await engine.evaluate(chess.fen()); } catch {}
      lastEval = e2; renderMoves();
      const book2 = bookNote();
      const notable = !!bm.captured || chess.inCheck() || Math.abs(e2 - after) >= 120 || chess.isGameOver() || !!book2;
      if (notable || Math.random() < 0.4) voice?.say(`[ENGINE] The computer (Black) played ${bm.san}${bm.captured ? ', capturing a piece' : ''}. You are now carrying it to ${bm.to}. Eval for White now ${fmt(e2)}. ${book2}${gameOverText() ?? ''} Quip briefly in character about the computer's move (one short sentence); then it's the player's turn.`);
      setStatus('robot hauling the computer’s move…');
      await animate(bm);
      const over2 = gameOverText();
      if (over2) voice?.say(`[GAME] ${over2} React in character.`);
    } finally {
      busy = false;
      setStatus(chess.isGameOver() ? 'game over' : 'your move — speak');
    }
  })();
  return `LEGAL: White played ${m.san}${m.captured ? ' (capture)' : ''}. Eval for White before ${fmt(before)}, after ${fmt(after)} → ${label}. ${chess.inCheck() ? 'Black is in check. ' : ''}${book1}You are now carrying the piece from ${m.from} to ${m.to}. React in one short line, in character.`;
}

// ---------- Reset: the robot has to put every piece back by hand ----------
let resetting = false;
async function resetGame() {
  if (resetting) return;
  if (busy) { showBubble("Let me finish this one first!", 2000); return; }
  resetting = true; busy = true;
  setStatus('robot resetting the board…');
  voice?.say('[GAME] The player pressed RESET. The game is starting over and you now have to carry every piece back to its starting square by hand. Complain about it in character, one short line.');
  if (!voice) showBubble('Oh, COME ON. Fine. I\'ll put them all back…', 3500);
  robot.setMood('sigh');
  const START = new Chess();
  const want = new Map<string, string>(); // square -> piece char at start
  for (const row of START.board()) for (const c of row) if (c) want.set(c.square, c.color === 'w' ? c.type.toUpperCase() : c.type);
  const have = new Map<string, string>();
  for (const row of chess.board()) for (const c of row) if (c) have.set(c.square, c.color === 'w' ? c.type.toUpperCase() : c.type);
  const fast = ROBOT_SPEED; speedMul = 2.6;
  let carries = 0;
  try {
    while (carries < 10) {
      let moved = false;
      for (const [sq, ch] of have) {
        if (want.get(sq) === ch) continue; // already home
        const target = [...want].find(([t, c]) => c === ch && !have.has(t));
        if (!target) continue;
        const piece = scene.pieceAt(sq); if (!piece) continue;
        await robot.carry(piece, sq, target[0], null);
        scene.movePieceRecord(sq, target[0]);
        have.delete(sq); have.set(target[0], ch);
        carries++; moved = true; break;
      }
      if (!moved) break;
    }
  } catch (e) { console.warn('[reset]', e); }
  speedMul = fast;
  chess.reset(); lastOpening = ""; lastEval = 20;
  scene.setFen(chess.fen()); // anything left (captured pieces, blocked squares) snaps home
  (robot as any).resetGraveyard?.();
  renderMoves();
  pushFeed('<span class="who robot">Robot</span> — board reset —', 'robot');
  busy = false; resetting = false;
  robot.setMood('smug');
  setStatus('your move — hold M');
}

// ---------- Opening book: tell the robot when the game reaches a (new) named opening ----------
let lastOpening = '';
function bookNote(): string {
  const o = openingFor(chess.history());
  if (!o || o.name === lastOpening || o.depth < chess.history().length - 1) return '';
  lastOpening = o.name;
  return `OPENING: this is now the ${o.name} (${o.lore}). Name-drop it with a knowing remark. `;
}

// ---------- Voice commands for the settings drawer (stage / pieces / camera / persona) ----------
function voiceSetting(text: string): string | null {
  const t = text.toLowerCase();
  // A move-looking phrase is never a settings command ("bishop takes c4 marble" is still a move).
  if (/\b[a-h]\s*-?\s*[1-8]\b/.test(t)) return null;
  const done: string[] = [];
  if (/\b(noir|black and white|black-and-white|film noir|monochrome|grayscale|greyscale)\b/.test(t)) { pickSeg('seg-mode', 'noir'); done.push('the stage is now NOIR (black and white)'); }
  else if (/\b(colou?r|colou?rful|normal|regular|theatre|theater)\b/.test(t) && /\b(scene|stage|mode|back|switch|change|go|make|turn|look|view|lights?)\b/.test(t)) { pickSeg('seg-mode', 'classic'); done.push('the stage is back to full-colour THEATRE'); }
  const piece = /\bmarble\b/.test(t) ? ['marble', 'MARBLE'] : /\bgold(en)?\b/.test(t) ? ['gold', 'GOLD'] : /\b(wood|wooden)\b/.test(t) ? ['classic', 'WOODEN'] : /\b(sculpted|realistic|real|3d|fancy)\b/.test(t) && /\b(piece|pieces|set)\b/.test(t) ? ['model', 'SCULPTED'] : null;
  if (piece && (/\b(piece|pieces|set|chessmen|change|switch|swap|like|want|try|use|give)\b/.test(t))) { pickSeg('seg-pieces', piece[0]); done.push(`the pieces are now ${piece[1]}`); }
  const cam = /\b(close ?up|closer|zoom in)\b/.test(t) ? 'closeup' : /\b(top|overhead|bird'?s? eye|from above)\b/.test(t) && /\b(view|camera|angle|down)\b/.test(t) ? 'overhead' : /\b(gallery|wide|zoom out)\b/.test(t) ? 'gallery' : /\b(robot'?s? (view|eye|camera|pov))\b/.test(t) ? 'robot' : null;
  if (cam) { pickSeg('seg-cam', cam); done.push(`the camera is now the ${cam} view`); }
  if (/\bbutler\b/.test(t)) { pickSeg('seg-persona', 'butler'); done.push('you are now the BUTLER persona'); }
  else if (/\b(sassy|sass)\b/.test(t) && /\b(be|switch|change|back|go|mode)\b/.test(t)) { pickSeg('seg-persona', 'sassy'); done.push('you are now the SASSY persona'); }
  return done.length ? done.join('; ') + '.' : null;
}

// ---------- Start ----------
$('start-btn').onclick = async () => {
  $('start-overlay').classList.add('hide');
  setStatus('connecting to Inworld…');
  try {
    voice = await connectVoice({
      onMove,
      onAudioLevel: (l) => robot.setTalking(l),
      onLatency: (ms) => { $('latency').textContent = `${Math.round(ms)} ms`; },
      onTranscript: (role, text) => setCaption(role, text),
      onHeard: (t, san) => heard(t, san),
      onSetting: (t) => voiceSetting(t),
      getLegalMoves: () => chess.moves(),
      onStatus: (s, d) => { if (!busy) setStatus(s === 'listening' ? 'your move — speak' : s + (d ? `: ${d}` : '')); },
    }, personality);
  } catch (err) {
    setStatus('voice failed: ' + ((err as Error)?.message || err) + ' — press ` to type moves');
    console.error(err);
  }
};
