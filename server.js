// Theatre Chess server: serves dist/ (prod) and relays browser WS (/ws) -> Inworld Realtime (key stays here).
import express from 'express';
import { WebSocketServer, WebSocket } from 'ws';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 5111);
const KEY = process.env.INWORLD_API_KEY;
if (!KEY) console.warn('[server] INWORLD_API_KEY missing (run with --env-file=../../.env)');
const UPSTREAM = 'wss://api.inworld.ai/api/v1/realtime/session';

const app = express();
app.use(express.json({ limit: '32kb' }));
app.get('/api/health', (_req, res) => res.json({ ok: true, key: !!KEY }));
app.get('/api/voices', async (_req, res) => {
  try {
    const r = await fetch('https://api.inworld.ai/tts/v1/voices', { headers: { Authorization: `Basic ${KEY}` } });
    res.status(r.status).json(await r.json());
  } catch (e) { res.status(502).json({ error: String(e.message || e) }); }
});

// ---- POST /api/move: spoken transcript + legal SAN list -> exactly one SAN (or null) via an Inworld-routed LLM ----
const MOVE_MODEL = process.env.MOVE_MODEL || 'google-ai-studio/gemini-3.1-flash-lite';
const MOVE_SYSTEM =
  'You convert a speech-to-text transcript of a chess player talking into ONE move. You are given the list of LEGAL moves in SAN. ' +
  'The transcript comes from noisy STT: expect homophones and slips ("night"/"knight"=N, "bee"/"BD4"/"bee d four"=Bd4, "see"=c, "for"/"to"=2 or 4 depending on context, "ate"/"8", "a4" heard as "8 4", "takes"/"captures"/"x"=capture, "castle"/"castles"/"castle kingside"=O-O, "castle queenside"/"long castle"=O-O-O, "check"/"mate" are noise, "queen"=Q, "king"=K, "rook"=R, "bishop"=B, "pawn" adds nothing). ' +
  'Pick the single legal move the player most plausibly meant. If several legal moves match (e.g. two knights can reach the square), pick one only if the transcript disambiguates it (file/rank/piece); otherwise pick the most plausible. ' +
  'If the player did NOT state a move (chatter, a question, a joke, silence, "hello"), answer null. Never invent a move that is not in the legal list; the answer must be copied exactly from the list. ' +
  'Reply with JSON only: {"san": "<move from list>" | null}.';
const normSan = (x) => String(x).replace(/[+#!?]/g, '').replace(/0/g, 'O');
app.post('/api/move', async (req, res) => {
  const t0 = Date.now();
  const transcript = String(req.body?.transcript ?? '').slice(0, 300);
  const legal = Array.isArray(req.body?.legal) ? req.body.legal.map(String).slice(0, 256) : [];
  if (!transcript.trim() || !legal.length) return res.json({ san: null, ms: 0 });
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 2500);
  try {
    const r = await fetch('https://api.inworld.ai/v1/chat/completions', {
      method: 'POST',
      signal: ctl.signal,
      headers: { Authorization: `Basic ${KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: String(req.body?.model || MOVE_MODEL),
        temperature: 0,
        max_tokens: 40,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: MOVE_SYSTEM },
          { role: 'user', content: `Legal moves: ${JSON.stringify(legal)}\nTranscript: ${JSON.stringify(transcript)}` },
        ],
      }),
    });
    const j = await r.json();
    if (!r.ok) throw new Error(j?.error?.message || `HTTP ${r.status}`);
    const txt = j.choices?.[0]?.message?.content ?? '';
    let san = null;
    try { san = JSON.parse(txt.slice(txt.indexOf('{'), txt.lastIndexOf('}') + 1)).san ?? null; } catch { /* unparsable -> null */ }
    if (san != null) { // must be exactly one of the legal moves (tolerate check marks / zeros for castling)
      const hit = legal.find((m) => m === san) ?? legal.find((m) => normSan(m) === normSan(san));
      san = hit ?? null;
    }
    const ms = Date.now() - t0;
    console.log(`[move] ${JSON.stringify(transcript)} -> ${san} (${ms}ms)${san == null ? ' raw=' + JSON.stringify(txt) : ''}`);
    res.json({ san, ms });
  } catch (e) {
    console.warn('[move] failed', e.name === 'AbortError' ? 'timeout' : e.message);
    res.status(502).json({ san: null, error: e.name === 'AbortError' ? 'timeout' : String(e.message || e) });
  } finally { clearTimeout(timer); }
});
const dist = path.join(__dirname, 'dist');
if (fs.existsSync(path.join(dist, 'index.html'))) {
  app.use(express.static(dist));
  console.log('[server] serving', dist);
}

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (client) => {
  const id = Math.random().toString(36).slice(2, 10);
  const up = new WebSocket(`${UPSTREAM}?key=tc-${id}&protocol=realtime`, { headers: { Authorization: `Basic ${KEY}` } });
  const pending = [];
  let n = 0;
  console.log(`[ws ${id}] client connected`);

  client.on('message', (data, isBinary) => {
    if (up.readyState === WebSocket.OPEN) up.send(data, { binary: isBinary });
    else if (up.readyState === WebSocket.CONNECTING) pending.push([data, isBinary]);
  });
  up.on('open', () => { console.log(`[ws ${id}] upstream open`); for (const [d, b] of pending) up.send(d, { binary: b }); pending.length = 0; });
  up.on('message', (data, isBinary) => {
    if (n++ < 6 || !isBinary) {
      try { const t = JSON.parse(data.toString()).type; if (!/audio\.delta|transcript\.delta/.test(t)) console.log(`[ws ${id}] <- ${t}`); } catch {}
    }
    if (client.readyState === WebSocket.OPEN) client.send(data, { binary: isBinary });
  });
  up.on('unexpected-response', (_req, res) => {
    console.error(`[ws ${id}] upstream HTTP ${res.statusCode}`);
    if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify({ type: 'error', error: { message: `upstream HTTP ${res.statusCode}` } }));
    client.close();
  });
  up.on('error', (e) => console.error(`[ws ${id}] upstream error`, e.message));
  up.on('close', () => { console.log(`[ws ${id}] upstream closed`); client.close(); });
  client.on('close', () => { console.log(`[ws ${id}] client closed`); if (up.readyState <= WebSocket.OPEN) up.close(); });
  client.on('error', () => up.close());
});

server.listen(PORT, () => console.log(`[server] http://localhost:${PORT}  (ws relay at /ws)`));
