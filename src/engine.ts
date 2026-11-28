import { Chess } from 'chess.js';
import type { EngineApi, Square } from './types';

const WORKER_URL = '/stockfish/stockfish-19-lite-single.js';

export function createEngine(): EngineApi {
  let worker: Worker | null = null;
  let ready: Promise<void> | null = null;
  let failed = false;
  let listener: ((line: string) => void) | null = null;
  let chain: Promise<unknown> = Promise.resolve();

  const send = (cmd: string) => worker!.postMessage(cmd);

  function waitLine(pred: (l: string) => boolean, ms: number): Promise<string> {
    return new Promise((res, rej) => {
      const t = setTimeout(() => { listener = null; rej(new Error('engine timeout')); }, ms);
      listener = (l) => { if (pred(l)) { clearTimeout(t); listener = null; res(l); } };
    });
  }

  function init(): Promise<void> {
    if (failed) return Promise.reject(new Error('engine unavailable'));
    if (ready) return ready;
    ready = (async () => {
      worker = new Worker(WORKER_URL);
      worker.addEventListener('message', (e) => listener?.(String(e.data).trim()));
      worker.addEventListener('error', (e) => { console.warn('[engine] worker error', e.message); });
      let p = waitLine((l) => l === 'uciok', 15000);
      send('uci');
      await p;
      send('setoption name Hash value 16');
      p = waitLine((l) => l === 'readyok', 15000);
      send('isready');
      await p;
    })();
    ready.catch((err) => {
      failed = true;
      console.warn('[engine] stockfish failed to load, using random-move fallback', err);
      try { worker?.terminate(); } catch { /* ignore */ }
    });
    return ready;
  }

  // Serialize all searches; each job runs after the previous settles.
  function enqueue<T>(job: () => Promise<T>): Promise<T> {
    const run = chain.then(job, job);
    chain = run.catch(() => undefined);
    return run;
  }

  // Runs one search, returns last score (side-to-move POV) and bestmove.
  async function search(fen: string, skill: number, go: string, ms: number) {
    await init();
    let score: { cp?: number; mate?: number } = {};
    send(`setoption name Skill Level value ${skill}`);
    send(`position fen ${fen}`);
    const done = new Promise<string>((res, rej) => {
      const t = setTimeout(() => { listener = null; send('stop'); rej(new Error('engine timeout')); }, ms);
      listener = (l) => {
        if (l.startsWith('info ') && l.includes(' score ') && !/ (lower|upper)bound/.test(l)) {
          const m = / score (cp|mate) (-?\d+)/.exec(l);
          if (m) score = m[1] === 'cp' ? { cp: +m[2] } : { mate: +m[2] };
        } else if (l.startsWith('bestmove')) {
          clearTimeout(t); listener = null; res(l.split(/\s+/)[1] ?? '');
        }
      };
    });
    send(go);
    const best = await done;
    return { best, score };
  }

  function randomMove(fen: string) {
    const moves = new Chess(fen).moves({ verbose: true });
    if (!moves.length) throw new Error('no legal moves');
    const m = moves[Math.floor(Math.random() * moves.length)];
    return { from: m.from as Square, to: m.to as Square, promotion: m.promotion };
  }

  return {
    bestMove(fen) {
      return enqueue(async () => {
        try {
          const { best } = await search(fen, 3, 'go movetime 400', 4000);
          if (!best || best === '(none)') throw new Error('no bestmove');
          return { from: best.slice(0, 2) as Square, to: best.slice(2, 4) as Square, promotion: best[4] || undefined };
        } catch (err) {
          console.warn('[engine] bestMove fallback to random', err);
          return randomMove(fen);
        }
      });
    },
    evaluate(fen) {
      return enqueue(async () => {
        try {
          const { score } = await search(fen, 20, 'go movetime 250', 3000);
          const k = fen.split(' ')[1] === 'b' ? -1 : 1;
          if (score.mate !== undefined) return score.mate === 0 ? -10000 * k : (score.mate > 0 ? 10000 : -10000) * k;
          return (score.cp ?? 0) * k;
        } catch (err) {
          console.warn('[engine] evaluate fallback to 0', err);
          return 0;
        }
      });
    },
  };
}
