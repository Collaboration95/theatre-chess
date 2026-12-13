<h1 align="center">Theatre Chess</h1>

<p align="center"><em>Ever wanted to play chess with class — and have a robot companion begrudgingly move the pieces for you? Now you can.</em></p>

<p align="center">
  <a href="docs/intro-sassy.mp3">▶ hear the robot (sassy)</a> ·
  <a href="docs/intro-butler.mp3">▶ hear the butler</a> ·
  <a href="https://18-139-127-128.sslip.io/arcade/theatre-chess/play/">play with typed moves</a> ·
  <a href="https://18-139-127-128.sslip.io/">full demo</a> ·
  <a href="https://18-139-127-128.sslip.io/arcade/">all games</a> ·
  <a href="https://collaboration95.github.io/theatre-chess/slides.html">Slides ↗</a>
</p>

<p align="center">
  <img src="docs/slide-1-theatre.jpg" alt="Theatre stage, gallery view" width="100%">
  <br><sub><b>The Theatre.</b> Crimson curtains, a spotlit table, and one very put-upon robot.</sub>
</p>

<p align="center">
  <img src="docs/slide-2-noir.jpg" alt="Noir view" width="100%">
  <br><sub><b>Noir.</b> Same stage, black-and-white film grain. Your blunders look better in monochrome.</sub>
</p>

<p align="center">
  <img src="docs/slide-3-closeup.jpg" alt="Close camera with sculpted pieces" width="100%">
  <br><sub><b>Close camera, Sculpted pieces.</b> Real 3D chessmen, with the robot waiting to carry them.</sub>
</p>

<p align="center">
  <img src="docs/slide-4-architecture.png" alt="Architecture: browser → relay → Inworld Realtime; chess.js decides" width="100%">
  <br><sub><b>How the show runs.</b> Voice suggests; the board decides.</sub>
</p>

## The moment

You hold **M** and say *"Knight f3."* The robot sighs, lugs the knight across the board and mutters
*"[sighs] Réti. Bold. Wrong, but bold."* Then it drags Stockfish's reply into place and gloats.
Its commentary uses the real engine eval, so it only calls your move a blunder when it is one.

## How to play

1. Open the app, press **Start** (grants the mic).
2. **Hold `M`** and say a move: *"knight f3"*, *"pawn to e4"*, *"castle kingside"*, *"bishop takes c4"*.
3. You are White. The computer is Black and replies on its own.

Illegal or unclear? The robot refuses and tells you why. Nothing moves.

## Features

- **Inworld Realtime voice**: streaming speech-to-text, LLM and text-to-speech over one session, with live latency on screen.
- **LLM move parsing** via Inworld: the transcript plus the list of legal SAN moves goes to a fast LLM, which can only answer with a legal move or `null`.
- **Two personalities, two Inworld voices**: **Sassy** (Desmond, a gravelly deadpan porter) and **Butler** (Alistair, a "Splendid, sir!" servant with passive-aggressive hints).
- **Two stages**: Theatre (colour opera stage) and Noir (black-and-white film grain).
- **Four piece sets**: Wood, Sculpted (3D models), Marble and Gold.
- **Camera presets** (Gallery, Close, Top, Robot) plus drag-to-orbit, scroll-to-zoom and keys 1-4.
- **Poke or drag the robot.** It has opinions.
- **Legal-move chips**: every spoken move shows up as a chip that resolves to legal or illegal.
- **Reset**: the robot carries every piece back to its start square by hand, and complains about it.
- **Hamburger menu** for personality, stage, pieces and camera, keeping the stage clean.

## Architecture

![Architecture slide](docs/slide-4-architecture.png)

Hosted on AWS Lightsail (Singapore) behind Caddy HTTPS: **https://18-139-127-128.sslip.io/**

```text
 mic ──> browser ──ws──> /ws relay (server.js, holds the key) ──> Inworld Realtime
          │                                                       STT -> LLM -> TTS
          │  transcript                                                │
          ├──────────────> POST /api/move ──> Inworld LLM ──> one SAN  │ voice back
          │                                                            v
          │   chess.js  (validates, the only source of truth)     robot speaks
          │      │ legal move only
          │      v
          │   three.js scene ──> robot carries the piece
          └─> Stockfish WASM (Web Worker) ──> Black's reply ──> robot carries it
```

- The API key never reaches the browser: the Express relay owns it.
- chess.js validates every move. The robot only moves, and only claims, what chess.js accepted.
- Stockfish 19 (lite, single-thread WASM) runs in a worker at a low skill level so you can win.

## Run locally

```bash
git clone https://github.com/Collaboration95/theatre-chess && cd theatre-chess
npm install
cp .env.example .env        # then paste your INWORLD_API_KEY
npm run dev                 # relay on :5111 + Vite on http://localhost:5101
```

`npm run dev` is just these two processes, if you prefer them separate:

```bash
node --env-file=.env server.js     # relay: /ws and /api/*
npx vite --port 5101               # app (proxies /ws and /api to the relay)
```

For a production build: `npm run build && npm start` (the server then serves `dist/` itself).
You need a browser with microphone access, and an Inworld API key from [platform.inworld.ai](https://platform.inworld.ai).

## Credits

- Chess piece models: [**Chess Set** by Poly Haven](https://polyhaven.com/a/chess_set), CC0.
- [Stockfish](https://stockfishchess.org/) (GPL), WASM build via the `stockfish` npm package.
- [chess.js](https://github.com/jhlywa/chess.js), [three.js](https://threejs.org/), Vite.
- [Inworld](https://inworld.ai/) Realtime API, TTS and LLM router.
- Voice clips above were synthesised with Inworld TTS.

Built at the **AI Voice Hackathon, Singapore, 28 Nov 2026**.
