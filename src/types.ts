// Shared contracts. Do not change signatures without telling the orchestrator.
import type * as THREE from 'three';
export type Square = string; // 'e4'
export type Mode = 'classic' | 'noir';
export type Personality = 'sassy' | 'butler';

export interface SceneApi {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  setFen(fen: string): void;               // rebuild pieces to match FEN
  pieceAt(sq: Square): THREE.Object3D | null;
  squareToWorld(sq: Square): THREE.Vector3; // centre of square at board-top height
  movePieceRecord(from: Square, to: Square): void; // update internal sq->mesh map after robot carried it
  removePiece(sq: Square): THREE.Object3D | null;  // detach from map (mesh stays in scene for robot to shove)
  setMode(mode: Mode): void;               // classic green/cream vs noir opera theatre
  onTick(fn: (dt: number) => void): void;  // per-frame hooks (robot uses this)
  setPieceStyle?(name: string): void;
  setView?(name: 'gallery' | 'closeup' | 'overhead' | 'robot'): void; // user camera preset
}

export interface RobotApi {
  carry(piece: THREE.Object3D, from: Square, to: Square, captured?: THREE.Object3D | null): Promise<void>;
  setMood(m: 'idle' | 'smug' | 'sigh' | 'shock' | 'bow'): void;
  setTalking(level: number): void; // 0..1 mouth/screen pulse
  setMode(mode: Mode): void;
  root?: THREE.Object3D;
  isBusy?(): boolean;
  hold?(p: THREE.Vector3 | null): void; // player picked the robot up (world pos) / dropped it (null)
}

export interface EngineApi {
  bestMove(fen: string): Promise<{ from: Square; to: Square; promotion?: string }>;
  evaluate(fen: string): Promise<number>; // centipawns from White's view; mate = ±10000
}

export interface VoiceApi {
  say(contextText: string): void;           // inject a context note and ask robot to speak (e.g. after engine move)
  setPersonality(p: Personality): void;     // session.update instructions/voice
  close(): void;
}
export interface VoiceHandlers {
  onMove(san: string): Promise<string>;     // returns tool result text (legal/illegal + eval facts)
  onAudioLevel(level: number): void;
  onLatency(ms: number): void;
  onTranscript(role: 'user' | 'robot', text: string): void;
  getLegalMoves?(): string[];             // SAN list for the side to move (for LLM move parsing)
  onHeard?(transcript: string, san: string | null): void; // what STT heard + the move we resolved (null = no move)
  /** Voice command for a UI setting; returns a short result line, or null if it wasn't a settings request. */
  onSetting?(text: string): string | null;
  onStatus(s: 'connecting' | 'listening' | 'thinking' | 'speaking' | 'error', detail?: string): void;
}
