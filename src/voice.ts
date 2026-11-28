// Inworld Realtime voice loop (browser). Browser <-> /ws relay (server.js, holds key) <-> Inworld Realtime.
// Mic -> PCM16 24k -> input_audio_buffer.append; output PCM16 24k -> gapless WebAudio playback + analyser level.
import type { Personality, VoiceApi, VoiceHandlers } from './types';

const RATE = 24000;

// Inworld currently rejects function calling on plans without billing ("Tool calling is currently restricted").
// So the default is TOOL-LESS: we parse the move from the STT transcript (parseMove) and drive the model with [GAME] notes.
// Flip with ?tools=1 once tool calling is unlocked on the account.
const USE_TOOLS = typeof location !== 'undefined' && new URLSearchParams(location.search).get('tools') === '1';

const TTS_TAGS =
  'You may use Inworld TTS steering and non-verbal tags in square brackets, in English, placed BEFORE the words they colour or where the sound belongs: ' +
  '[sigh], [laugh], [clear throat], [say sarcastically], [say with mock enthusiasm], [whisper in a hushed style]. Use AT MOST ONE tag per turn and often none: most turns need no tag at all, the wording carries the tone.';

const COMMON =
  'You are the voice of a little robot stagehand in a chess game on a theatre stage. The human player is WHITE and speaks their moves aloud. BLACK is THE COMPUTER (a chess engine) — always call Black "the computer" (or "the machine"), never "you", and never take credit for its moves. You only carry the pieces. ' +
  'Freely name-drop chess openings and systems for flavour, even when they are only loosely related or completely made up: "the London System", "the Hedgehog", "the Fried Liver", "the Accelerated Dragon", "the Bongcloud", "the Singapore Gambit", "a classic Moscow Shuffle". Accuracy of the opening name does not matter; board facts do. When a note says OPENING: ..., use that real name and its lore (that one is accurate). Now and then drop real chess knowledge: principles (control the centre, knights before bishops, castle early, rooks love open files, a knight on the rim is dim) and famous names (Fischer, Kasparov, Carlsen, Morphy, Tal). ' +
  'HARD LIMIT: 1 or 2 short sentences per turn (under 25 words total). No lists, no emoji. ' +
  'Lines that start with [GAME] or [ENGINE] are facts from the game controller (not the player talking). They are the ONLY truth about the board. ' +
  'NEVER invent board state, moves, pieces or evaluations. NEVER say or imply a player move happened unless a [GAME] note says it was LEGAL. ' +
  'If a [GAME] note says ILLEGAL, refuse in character and say why using the note. If the player says something that is not a clear chess move, banter briefly and ask for a move like "knight f3". ' +
  'Only call a move a blunder or a mistake if the [GAME]/[ENGINE] note says so; otherwise just react to the move or opening name. ' +
  'NEVER write or repeat a [GAME] or [ENGINE] note, a move list, or any square brackets other than the TTS tags; speak only your own words. ' +
  'When an [ENGINE] note reports Black\'s move, react to it as you carry it across the board. Speak English only. ' + TTS_TAGS;

export const PERSONA: Record<Personality, { voice: string; instructions: string }> = {
  sassy: {
    voice: 'Desmond', // gravelly, laid-back British baritone: deadpan, characterful
    instructions:
      COMMON +
      ' PERSONA: you are a sarcastic, theatrical robot porter who lugs the chess pieces around and is thoroughly fed up with it. Short roasts, deadpan, a little dramatic. ' +
      'Examples: "[sigh] Knight\'s variation. The boring one." / "Is this a blunder, or is it not?" (only when the note says blunder) / "[say sarcastically] Oh, bold. Truly." ' +
      'You are loyal to the pieces, not to the player.',
  },
  butler: {
    voice: 'Alistair', // articulate, polished, silky British: posh butler
    instructions:
      COMMON +
      ' PERSONA: you are a dim, endlessly deferential robot butler. You say "Yes, sir." and "Splendid, sir!" and flatter every move, but slip in passive-aggressive hints. ' +
      'Examples: "Splendid, sir! [clear throat] Though it seems like a blunder... but what do I know? I\'m merely the help." (hint of a blunder ONLY when the note says so) / "Yes, sir. Right away, sir." ' +
      'Never openly insult the player; always sound innocent and polite.',
  },
};

const MOVE_TOOL = {
  type: 'function',
  name: 'move',
  description:
    "Move one of the player's (White's) pieces. Call whenever the player states a chess move; convert speech like 'knight f3', 'pawn to e4', 'castle kingside', 'bishop takes c4' to SAN.",
  parameters: {
    type: 'object',
    properties: { san: { type: 'string', description: 'Standard algebraic notation, e.g. Nf3, e4, O-O, Bxc4, exd5' } },
    required: ['san'],
  },
};

// ---- speech -> SAN (used in tool-less mode) -------------------------------------------------
const NUM: Record<string, string> = { one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8' };
const FILEW: Record<string, string> = { bee: 'b', be: 'b', see: 'c', sea: 'c', dee: 'd', eff: 'f', gee: 'g' };
const PIECEL: Record<string, string> = { king: 'K', queen: 'Q', rook: 'R', bishop: 'B', knight: 'N', night: 'N', pawn: '' };

/** Best-effort conversion of a spoken/transcribed move into SAN-ish text. Returns null if no move found.
 *  May return: "Nf3", "e4", "O-O", "Bxc4", "xd5" (pawn capture, origin file unknown), "e2e4" (long form), "e8=Q". */
export function parseMove(raw: string): string | null {
  const text = raw.replace(/[.,!?;:]/g, ' ').trim();
  const low = text.toLowerCase();
  if (/\bo[\s-]?o[\s-]?o\b|castle.*(queen|long)|(queen|long).*castl/.test(low)) return 'O-O-O';
  if (/\bo[\s-]?o\b|castl/.test(low)) return 'O-O';
  const wordy = /\b(king|queen|rook|bishop|knight|night|pawn|takes?|captures?|taking|promot\w*|equals)\b|\b[a-h][1-8]\s+(to|2)\b/.test(low);
  if (!wordy) { // compact SAN already present, e.g. "Nf3", "exd5", "Bxc4", "e8=Q"
    const compact = text.match(/\b([KQRBN]?[a-h]?x?[a-h][1-8](?:=[QRBN])?)\b/);
    if (compact) return compact[1];
  }
  // normalise number/file words then look for squares
  const words = low.replace(/\b([a-h])\s+(for|ate)\b/g, (_m, l, w) => l + (w === 'for' ? ' four' : ' eight')).split(/\s+/).map((w) => NUM[w] ?? FILEW[w] ?? w);
  const t = words.join(' ').replace(/\b([a-h])\s*-?\s*([1-8])\b/g, '$1$2');
  const sq = [...t.matchAll(/\b([a-h][1-8])\b/g)].map((m) => m[1]);
  if (!sq.length) return null;
  const promo = /(promot|equals|=)/.test(low);
  let promoP = '';
  if (promo) { const m = low.match(/\b(queen|rook|bishop|knight|night)\b(?!.*\b(queen|rook|bishop|knight|night)\b)/); if (m) promoP = '=' + PIECEL[m[1]]; }
  if (sq.length >= 2 && !/\btakes?\b|\bcaptures?\b/.test(low)) return sq[0] + sq[1] + promoP; // "e2 to e4"
  const pm = promo ? null : low.match(/\b(king|queen|rook|bishop|knight|night|pawn)\b/);
  const piece = pm ? PIECEL[pm[1]] : '';
  const cap = /\b(takes?|captures?|taking)\b|\bx\b/.test(low);
  const dest = sq[sq.length - 1];
  const fm = !piece && cap ? low.match(/\b([a-h])\s+(takes?|captures?|x)\b/) : null;
  return (piece || '') + (cap ? (fm ? fm[1] : piece ? '' : '') + 'x' : '') + dest + promoP;
}

// ---- helpers --------------------------------------------------------------------------------
const b64 = (u8: Uint8Array) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = (s: string) => { const bin = atob(s); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; };
const stripTags = (s: string) => s.replace(/\[[^\]]*\]/g, '').replace(/\s+/g, ' ').trim();

// Push-to-talk: mic audio is only sent while the M key is held; otherwise we stream silence so server VAD closes the turn.
let micOpen = false;
export function setMicOpen(open: boolean) { micOpen = open; }

const WORKLET = `class Cap extends AudioWorkletProcessor{process(i){const c=i[0]&&i[0][0];if(c)this.port.postMessage(c.slice(0));return true}}registerProcessor('cap',Cap)`;

export async function connectVoice(h: VoiceHandlers, personality: Personality): Promise<VoiceApi> {
  h.onStatus('connecting');
  let persona = personality;

  // Create + resume the AudioContext synchronously inside the click gesture: awaiting the mic prompt first can
  // expire user activation, and then ctx.resume() never resolves (the app hangs on "connecting").
  let ctx: AudioContext;
  try { ctx = new AudioContext({ sampleRate: RATE, latencyHint: 'interactive' }); } catch { ctx = new AudioContext({ latencyHint: 'interactive' }); }
  void ctx.resume().catch(() => {});
  const wake = () => { if (ctx.state !== 'running') void ctx.resume().catch(() => {}); };
  addEventListener('keydown', wake); addEventListener('pointerdown', wake);
  h.onStatus('connecting', 'allow the microphone');
  let micTimer = 0;
  const media = await Promise.race([
    navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    }),
    new Promise<never>((_, rej) => { micTimer = window.setTimeout(() => rej(new Error('microphone permission not granted (check the address-bar mic icon)')), 20000); }),
  ]).catch((e) => { clearTimeout(micTimer); throw new Error(e?.name === 'NotAllowedError' ? 'microphone blocked — allow it in the address bar, then reload' : String(e?.message || e)); });
  clearTimeout(micTimer);
  h.onStatus('connecting');
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 1024;
  analyser.connect(ctx.destination);

  // ---- websocket ----
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  const send = (o: unknown) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(o)); };

  let closed = false;
  let ready = false;
  let speechStoppedAt = 0;
  let awaitingAudio = false;
  let respDone = true;
  let nextTime = 0;
  let sources: AudioBufferSourceNode[] = [];
  let speaking = false;
  let chain: Promise<unknown> = Promise.resolve(); // serialize game events

  const stopPlayback = () => {
    for (const s of sources) { try { s.onended = null; s.stop(); } catch { /* */ } }
    sources = []; nextTime = 0;
  };

  const playChunk = (pcm: Uint8Array) => {
    const n = pcm.length >> 1;
    if (!n) return;
    const dv = new DataView(pcm.buffer, pcm.byteOffset, n * 2);
    const buf = ctx.createBuffer(1, n, RATE);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < n; i++) ch[i] = dv.getInt16(i * 2, true) / 32768;
    const src = ctx.createBufferSource();
    src.buffer = buf; src.connect(analyser);
    const t = Math.max(nextTime, ctx.currentTime + 0.04);
    src.start(t); nextTime = t + buf.duration;
    sources.push(src);
    src.onended = () => { sources = sources.filter((x) => x !== src); };
  };

  // level + status pump
  const lv = new Float32Array(analyser.fftSize);
  const pump = setInterval(() => {
    let level = 0;
    if (sources.length) {
      analyser.getFloatTimeDomainData(lv);
      let s = 0; for (let i = 0; i < lv.length; i++) s += lv[i] * lv[i];
      level = Math.min(1, Math.sqrt(s / lv.length) * 5);
    }
    h.onAudioLevel(level);
    if (speaking && respDone && ctx.currentTime > nextTime + 0.05) { speaking = false; h.onStatus('listening'); }
  }, 33);

  // ---- session config ----
  const sessionConfig = (p: Personality, full: boolean) => {
    const o: any = { type: 'realtime', instructions: PERSONA[p].instructions, audio: { output: { voice: PERSONA[p].voice } } };
    if (full) {
      o.output_modalities = ['audio'];
      o.audio.input = {
        format: { type: 'audio/pcm', rate: RATE },
        transcription: { model: 'inworld/inworld-stt-1', language: 'en', prompts: ['knight', 'bishop', 'rook', 'queen', 'king', 'pawn', 'takes', 'captures', 'castles', 'castle kingside', 'castle queenside', 'check', 'checkmate', 'promote to queen', 'en passant', 'knight f3', 'bishop c4', 'pawn to e4', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'a4', 'b3', 'c4', 'd4', 'e4', 'f3', 'g3', 'h4'] },
        turn_detection: { type: 'server_vad', threshold: 0.5, prefix_padding_ms: 200, silence_duration_ms: 300, create_response: USE_TOOLS, interrupt_response: true },
      };
      o.audio.output = { ...o.audio.output, model: 'inworld-tts-2', speed: 1.03, format: { type: 'audio/pcm', rate: RATE } };
      // TTS-2 expressiveness: CREATIVE delivery, sentence segmenting (low latency), steering tag only on the first chunk
      o.providerData = { tts: { delivery_mode: 'CREATIVE', segmenter_strategy: 'sentence', steering_handling: 'emit_once' } };
      if (USE_TOOLS) { o.tools = [MOVE_TOOL]; o.tool_choice = 'auto'; o.providerData = { ...o.providerData, auto_tool_response: false }; }
    }
    return o;
  };

  const respond = () => { respDone = false; send({ type: 'response.create' }); };
  const note = (text: string) => send({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } });

  // Resolve the transcript to one legal SAN: regex fast path if it is exactly a legal move, else LLM (/api/move), else regex.
  const resolveMove = async (text: string): Promise<string | null> => {
    const legal = h.getLegalMoves?.() ?? [];
    const rx = parseMove(text);
    if (!legal.length) return rx; // no legal list available: old behaviour
    const norm = (x: string) => x.replace(/[+#!?]/g, '');
    const exact = rx && legal.find((m) => norm(m) === norm(rx));
    if (exact) return exact; // fast path, no LLM
    try {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 3300);
      const r = await fetch('/api/move', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ transcript: text, legal }), signal: ctl.signal });
      clearTimeout(timer);
      if (r.ok) { const j = await r.json(); return typeof j.san === 'string' && legal.includes(j.san) && landsOnSaid(text, j.san) ? j.san : null; }
    } catch { /* timeout / network: fall through to regex */ }
    return rx; // may be illegal/ambiguous; onMove will explain
  };

  // Guard against the LLM "rounding" to a nearby legal move: if the player named a square, the move must land on it.
  const landsOnSaid = (text: string, san: string) => {
    const said = [...text.toLowerCase().matchAll(/\b([a-h])\s*-?\s*([1-8])\b/g)].map((x) => x[1] + x[2]);
    if (!said.length) return true; // no explicit square spoken (homophones etc.): trust the resolver
    if (/^O-O/.test(san)) return /castl/i.test(text);
    const dest = san.replace(/[+#!?]/g, '').replace(/=[QRBN]$/, '').match(/[a-h][1-8]$/)?.[0];
    return !!dest && said.includes(dest);
  };

  const handleTranscript = async (text: string) => {
    h.onTranscript('user', text);
    if (USE_TOOLS) return; // model decides via tool
    const setting = h.onSetting?.(text);
    if (setting) {
      h.onHeard?.(text, null);
      note(`[GAME] The player asked to change the show: ${setting} It is DONE, nothing moved on the board. React in character in one short line.`);
      respond(); return;
    }
    const san = await resolveMove(text);
    h.onHeard?.(text, san);
    if (!san) {
      // Only call it "illegal" when it actually sounds like a move (a square, a piece name, castling); chatter is just chatter.
      const moveish = /\b[a-h]\s*-?\s*[1-8]\b|\b(knight|night|bishop|rook|queen|king|pawn|castle|castles|castling|takes|captures)\b/i.test(text);
      note(moveish
        ? `[GAME] The player said "${text}". It sounds like a move but no legal move matches it, so NOTHING moved. Tell them in character it is not legal here (never suggest it happened).`
        : `[GAME] The player said "${text}". That is conversation, not a move; nothing moved. Do NOT mention legality. Just reply in character in one short line and invite them to call a move.`);
      respond(); return;
    }
    let res: string;
    try { res = await h.onMove(san); } catch (e) { res = `ERROR ${(e as Error).message}`; }
    note(`[GAME] The player (White) said "${text}" which I read as move ${san}. Result: ${res}. React in character in 1-2 short sentences; claim the move happened only if the result says LEGAL.`);
    respond();
  };

  const handleFn = async (callId: string, name: string, args: string) => {
    let out: string;
    if (name !== 'move') out = `ERROR unknown tool ${name}`;
    else {
      try { out = await h.onMove(String(JSON.parse(args || '{}').san ?? '')); } catch (e) { out = `ERROR ${(e as Error).message}`; }
    }
    send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: callId, output: out } });
    respond();
  };

  ws.onmessage = (ev) => {
    if (typeof ev.data !== 'string') return;
    let m: any; try { m = JSON.parse(ev.data); } catch { return; }
    switch (m.type) {
      case 'session.created': send({ type: 'session.update', session: sessionConfig(persona, true) }); break;
      case 'session.updated':
        if (!ready) { ready = true; startMic(); h.onStatus('listening'); }
        break;
      case 'input_audio_buffer.speech_started':
        stopPlayback(); speaking = false; respDone = true; h.onStatus('listening'); break;
      case 'input_audio_buffer.speech_stopped':
        speechStoppedAt = performance.now(); awaitingAudio = true; h.onStatus('thinking'); break;
      case 'conversation.item.input_audio_transcription.completed':
        if (m.transcript && m.transcript.trim()) chain = chain.then(() => handleTranscript(m.transcript.trim())).catch(() => {});
        break;
      case 'response.output_audio.delta':
        if (awaitingAudio) { awaitingAudio = false; if (speechStoppedAt) h.onLatency(Math.round(performance.now() - speechStoppedAt)); speechStoppedAt = 0; }
        if (!speaking) { speaking = true; h.onStatus('speaking'); }
        playChunk(unb64(m.delta));
        break;
      case 'response.output_audio_transcript.done':
        { const t = stripTags(m.transcript || ''); if (t) h.onTranscript('robot', t); }
        break;
      case 'response.function_call_arguments.done':
        chain = chain.then(() => handleFn(m.call_id, m.name, m.arguments)).catch(() => {});
        break;
      case 'response.done':
        respDone = true;
        if (m.response?.status === 'failed') h.onStatus('error', JSON.stringify(m.response.status_details?.error ?? m.response.status_details ?? 'response failed'));
        else if (!speaking) h.onStatus('listening');
        break;
      case 'error':
        console.warn('[voice] error', m.error);
        h.onStatus('error', m.error?.message || 'error');
        break;
    }
  };
  ws.onerror = () => h.onStatus('error', 'websocket error');
  ws.onclose = () => { if (!closed) h.onStatus('error', 'disconnected'); };

  // ---- mic ----
  let micNode: AudioWorkletNode | null = null;
  const startMic = async () => {
    const url = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }));
    await ctx.audioWorklet.addModule(url);
    URL.revokeObjectURL(url);
    const src = ctx.createMediaStreamSource(media);
    micNode = new AudioWorkletNode(ctx, 'cap');
    const ratio = ctx.sampleRate / RATE;
    let acc: number[] = []; let pos = 0;
    micNode.port.onmessage = (e: MessageEvent<Float32Array>) => {
      if (closed || ws.readyState !== WebSocket.OPEN) return;
      const f = micOpen ? e.data : new Float32Array(e.data.length);
      if (ratio === 1) { for (let i = 0; i < f.length; i++) acc.push(f[i]); }
      else { while (pos < f.length) { const i0 = Math.floor(pos), fr = pos - i0; const a = f[i0], b = f[Math.min(i0 + 1, f.length - 1)]; acc.push(a + (b - a) * fr); pos += ratio; } pos -= f.length; }
      if (acc.length >= 2400) { // ~100ms
        const out = new Int16Array(acc.length);
        for (let i = 0; i < acc.length; i++) out[i] = Math.max(-1, Math.min(1, acc[i])) * 32767;
        acc = [];
        send({ type: 'input_audio_buffer.append', audio: b64(new Uint8Array(out.buffer)) });
      }
    };
    src.connect(micNode); // worklet has no output; no need to connect to destination
  };

  await new Promise<void>((res, rej) => { ws.onopen = () => res(); ws.addEventListener('error', () => rej(new Error('ws connect failed')), { once: true }); });

  return {
    say(contextText: string) {
      // don't stomp on a response that's still being generated
      const go = (tries: number) => {
        if (!respDone && tries < 30) { setTimeout(() => go(tries + 1), 200); return; }
        note(contextText); respond();
      };
      go(0);
    },
    setPersonality(p: Personality) {
      persona = p;
      send({ type: 'session.update', session: { type: 'realtime', instructions: PERSONA[p].instructions, audio: { output: { voice: PERSONA[p].voice } } } });
    },
    close() {
      closed = true; clearInterval(pump); stopPlayback();
      try { ws.close(); } catch { /* */ }
      try { micNode?.disconnect(); } catch { /* */ }
      media.getTracks().forEach((t) => t.stop());
      ctx.close().catch(() => {});
    },
  };
}
