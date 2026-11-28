// Theatre Chess robot v2: a tiny humanoid stagehand (screen face, cap/vest or top hat + bow tie)
// that walks, hops, skips, flips and lugs the chess pieces around. Procedural, driven only by onTick.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import type { Mode, RobotApi, Square } from './types';

/** Tweakable before calling createRobot (read once at creation, except graveyard values). */
export const ROBOT_CONFIG = {
  home: new THREE.Vector3(5, 0, 1),
  homeYaw: -0.45, // radians about +Y; 0 = facing the camera (+Z)
  scale: 1.0, // robot is built ~0.72 tall
  graveX: -5.7, // captured pieces are tossed here (left of the board)
  graveZ0: -3.0,
  graveY: 0, // surface height of the graveyard floor
};

type FaceMood = 'idle' | 'smug' | 'sigh' | 'shock' | 'bow' | 'strain';
type PublicMood = Exclude<FaceMood, 'strain'>;
type Trick = 'run' | 'walk' | 'hop' | 'skip' | 'moon' | 'flip' | 'cart' | 'head' | 'bowdown';

const E = {
  lin: (k: number) => k,
  inOut: (k: number) => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2),
  sine: (k: number) => -(Math.cos(Math.PI * k) - 1) / 2,
  out: (k: number) => 1 - Math.pow(1 - k, 3),
  in: (k: number) => k * k * k,
  back: (k: number) => {
    const c1 = 1.70158, c3 = c1 + 1;
    return 1 + c3 * Math.pow(k - 1, 3) + c1 * Math.pow(k - 1, 2);
  },
  elastic: (k: number) =>
    k === 0 || k === 1 ? k : Math.pow(2, -10 * k) * Math.sin((k * 10 - 0.75) * ((2 * Math.PI) / 3)) + 1,
};
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const wrapPi = (a: number) => {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
};
const TAU = Math.PI * 2;

const PAL = {
  classic: { body: 0xf3efe4, acc: 0xff8a2b, dark: 0x3a3228, glow: 0xffa24a, eye: '#68f2ff', bg: '#031219' },
  noir: { body: 0xb4b4b4, acc: 0x3a3a3a, dark: 0x141414, glow: 0xffffff, eye: '#ffffff', bg: '#050505' },
};

export function createRobot(
  scene: THREE.Scene,
  squareToWorld: (sq: string) => THREE.Vector3,
  onTick: (fn: (dt: number) => void) => void,
): RobotApi & { resetGraveyard(): void } {
  const CFG = ROBOT_CONFIG;
  const SC = CFG.scale;
  const HOLD_Z = 0.4; // piece centre ahead of robot when hugged
  const HOLD_Y = 0.2; // piece base above robot feet while hugged
  const HEAD_Y = 0.74; // piece base height when balanced on the head

  // ------------------------------------------------------------ materials
  const bodyM = new THREE.MeshStandardMaterial({ color: PAL.classic.body, roughness: 0.45, metalness: 0.05 });
  const accM = new THREE.MeshStandardMaterial({ color: PAL.classic.acc, roughness: 0.5 });
  const darkM = new THREE.MeshStandardMaterial({ color: PAL.classic.dark, roughness: 0.6, metalness: 0.15 });
  const glowM = new THREE.MeshBasicMaterial({ color: PAL.classic.glow, toneMapped: false });

  const rb = (w: number, h: number, d: number, r = 0.04) => new RoundedBoxGeometry(w, h, d, 3, r);
  const cyl = (r0: number, r1: number, h: number) => new THREE.CylinderGeometry(r0, r1, h, 12);
  const add = (g: THREE.BufferGeometry, m: THREE.Material, parent: THREE.Object3D, x = 0, y = 0, z = 0) => {
    const o = new THREE.Mesh(g, m);
    o.position.set(x, y, z);
    o.castShadow = true;
    parent.add(o);
    return o;
  };

  // ------------------------------------------------------------ rig
  const root = new THREE.Group(); // x,z,yaw
  root.name = 'robot';
  const air = new THREE.Group(); // y offset
  const scaler = new THREE.Group();
  scaler.scale.setScalar(SC);
  const squashG = new THREE.Group(); // squash & stretch about the feet
  const flipG = new THREE.Group(); // flips/cartwheels about the body centre
  flipG.position.y = 0.36;
  const rig = new THREE.Group();
  rig.position.y = -0.36;
  root.add(air);
  air.add(scaler);
  scaler.add(squashG);
  squashG.add(flipG);
  flipG.add(rig);
  scene.add(root);

  const blobCanvas = document.createElement('canvas');
  blobCanvas.width = blobCanvas.height = 64;
  {
    const c = blobCanvas.getContext('2d')!;
    const g = c.createRadialGradient(32, 32, 2, 32, 32, 32);
    g.addColorStop(0, 'rgba(0,0,0,0.55)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    c.fillStyle = g;
    c.fillRect(0, 0, 64, 64);
  }
  const blob = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 1),
    new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(blobCanvas), transparent: true, depthWrite: false }),
  );
  blob.rotation.x = -Math.PI / 2;
  blob.position.y = 0.014;
  blob.renderOrder = 1;
  root.add(blob);

  // legs: hip pivot -> thigh -> knee -> shin -> foot
  interface Leg { hip: THREE.Group; knee: THREE.Group }
  const legs: Leg[] = [];
  const HIP_Y = 0.205;
  for (const sx of [-1, 1]) {
    const hip = new THREE.Group();
    hip.position.set(sx * 0.065, HIP_Y, 0);
    rig.add(hip);
    add(cyl(0.035, 0.032, 0.09), darkM, hip, 0, -0.045, 0);
    const knee = new THREE.Group();
    knee.position.y = -0.09;
    hip.add(knee);
    add(new THREE.SphereGeometry(0.034, 10, 8), darkM, knee);
    add(cyl(0.03, 0.028, 0.08), darkM, knee, 0, -0.04, 0);
    add(rb(0.08, 0.04, 0.125, 0.018), accM, knee, 0, -0.1, 0.02); // boot
    legs.push({ hip, knee });
  }

  // torso pivots at the waist
  const waist = new THREE.Group();
  waist.position.y = HIP_Y;
  rig.add(waist);
  add(rb(0.22, 0.2, 0.16, 0.05), bodyM, waist, 0, 0.1, 0);
  add(rb(0.235, 0.14, 0.17, 0.045), accM, waist, 0, 0.085, 0); // vest
  add(rb(0.24, 0.03, 0.175, 0.012), darkM, waist, 0, 0.012, 0); // belt
  const btn = add(new THREE.SphereGeometry(0.014, 8, 6), glowM, waist, 0.05, 0.1, 0.087);
  btn.castShadow = false;
  add(cyl(0.04, 0.045, 0.03), darkM, waist, 0, 0.205, 0); // neck
  const tie = new THREE.Group();
  tie.position.set(0, 0.19, 0.085);
  for (const s of [-1, 1]) {
    const w = add(new THREE.ConeGeometry(0.03, 0.06, 4), darkM, tie, s * 0.035, 0, 0);
    w.rotation.z = s * Math.PI / 2;
  }
  add(new THREE.SphereGeometry(0.018, 8, 6), accM, tie);
  tie.visible = false;
  waist.add(tie);

  // head
  const head = new THREE.Group();
  head.position.y = 0.215;
  waist.add(head);
  add(rb(0.36, 0.29, 0.28, 0.09), bodyM, head, 0, 0.15, 0);
  add(rb(0.3, 0.19, 0.03, 0.03), darkM, head, 0, 0.15, 0.145);
  for (const s of [-1, 1]) {
    const ear = add(cyl(0.05, 0.05, 0.04), accM, head, s * 0.19, 0.15, 0);
    ear.rotation.z = Math.PI / 2;
  }
  const FW = 256, FH = 160;
  const faceCanvas = document.createElement('canvas');
  faceCanvas.width = FW;
  faceCanvas.height = FH;
  const fctx = faceCanvas.getContext('2d')!;
  const faceTex = new THREE.CanvasTexture(faceCanvas);
  faceTex.colorSpace = THREE.SRGBColorSpace;
  faceTex.anisotropy = 4;
  const face = new THREE.Mesh(
    new THREE.PlaneGeometry(0.265, 0.166),
    new THREE.MeshBasicMaterial({ map: faceTex, toneMapped: false }),
  );
  face.position.set(0, 0.15, 0.162);
  head.add(face);
  const antenna = new THREE.Group();
  antenna.position.set(0.1, 0.29, -0.03);
  head.add(antenna);
  add(cyl(0.007, 0.007, 0.12), darkM, antenna, 0, 0.06, 0);
  const tip = add(new THREE.SphereGeometry(0.028, 12, 10), glowM, antenna, 0, 0.14, 0);
  // classic: stagehand flat cap
  const cap = new THREE.Group();
  cap.position.set(-0.02, 0.275, 0.01);
  const dome = add(new THREE.SphereGeometry(0.18, 18, 10, 0, TAU, 0, Math.PI / 2), accM, cap);
  dome.scale.set(1, 0.55, 0.85);
  const brim = add(rb(0.2, 0.014, 0.1, 0.006), darkM, cap, 0, 0.0, 0.14);
  brim.rotation.x = 0.12;
  head.add(cap);
  // noir: top hat
  const hat = new THREE.Group();
  hat.position.set(-0.06, 0.29, 0);
  hat.rotation.z = 0.14;
  const hatM = new THREE.MeshStandardMaterial({ color: 0x0a0a0a, roughness: 0.25, metalness: 0.3 });
  add(cyl(0.125, 0.125, 0.016), hatM, hat, 0, 0.008, 0);
  add(cyl(0.077, 0.08, 0.12), hatM, hat, 0, 0.07, 0);
  add(cyl(0.082, 0.082, 0.022), accM, hat, 0, 0.04, 0);
  hat.visible = false;
  head.add(hat);
  const sweat = new THREE.Mesh(
    new THREE.SphereGeometry(0.025, 10, 8),
    new THREE.MeshBasicMaterial({ color: 0x7fd8ff, transparent: true, toneMapped: false }),
  );
  sweat.scale.set(0.8, 1.25, 0.8);
  sweat.visible = false;
  head.add(sweat);

  // arms: shoulder(splay) -> yawG(in/out) -> swing(pitch) -> elbow -> forearm -> mitt
  interface Arm { shoulder: THREE.Group; yawG: THREE.Group; swing: THREE.Group; elbow: THREE.Group; side: number }
  const arms: Arm[] = [];
  for (const side of [-1, 1]) {
    const shoulder = new THREE.Group();
    shoulder.position.set(side * 0.145, 0.165, 0);
    waist.add(shoulder);
    add(new THREE.SphereGeometry(0.04, 10, 8), accM, shoulder);
    const yawG = new THREE.Group();
    shoulder.add(yawG);
    const swing = new THREE.Group();
    yawG.add(swing);
    add(cyl(0.028, 0.026, 0.09), bodyM, swing, 0, -0.045, 0);
    const elbow = new THREE.Group();
    elbow.position.y = -0.09;
    swing.add(elbow);
    add(new THREE.SphereGeometry(0.027, 8, 6), bodyM, elbow);
    add(cyl(0.025, 0.022, 0.085), bodyM, elbow, 0, -0.0425, 0);
    add(new THREE.SphereGeometry(0.04, 12, 10), accM, elbow, 0, -0.1, 0.005); // mitt
    add(new THREE.SphereGeometry(0.017, 8, 6), accM, elbow, side * -0.03, -0.095, 0.03); // thumb
    arms.push({ shoulder, yawG, swing, elbow, side });
  }

  root.position.set(CFG.home.x, 0, CFG.home.z);
  root.rotation.y = CFG.homeYaw;

  // ------------------------------------------------------------ face painting
  let mode: Mode = 'classic';
  let faceMood: FaceMood = 'idle';
  let faceKey = '';
  let blink = 0;
  let eyeX = 0;
  let talk = 0;
  let talkTarget = 0;

  function drawFace() {
    const c = fctx;
    const pal = PAL[mode];
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.globalAlpha = 1;
    c.shadowBlur = 0;
    c.fillStyle = pal.bg;
    c.fillRect(0, 0, FW, FH);
    c.fillStyle = pal.eye;
    c.strokeStyle = pal.eye;
    c.shadowColor = pal.eye;
    c.shadowBlur = 16 + talk * 14;
    c.lineCap = 'round';
    c.lineJoin = 'round';
    const lx = eyeX * 9;
    const pulse = 1 + 0.12 * talk;
    const ex = [86, 170];
    let cy = 64;
    const eyeW = 46 * pulse, eyeH = 62 * pulse;
    const open = clamp(1 - blink, 0.08, 1);
    const eye = (cx: number, y: number, w: number, h: number) => {
      c.beginPath();
      c.roundRect(cx - w / 2, y - h / 2, w, h, Math.min(w / 2, h / 2, 22));
      c.fill();
    };
    let mouth: 'smile' | 'smirk' | 'frown' | 'o' | 'grit' | 'bigsmile' = 'smile';
    switch (faceMood) {
      case 'idle':
        ex.forEach((x) => eye(x + lx, cy, eyeW, eyeH * open));
        break;
      case 'smug': {
        ex.forEach((x, i) => {
          c.save();
          c.beginPath();
          const cx = x + lx, dir = i === 0 ? 1 : -1;
          const lid = (px: number) => cy - eyeH * 0.1 + ((px - cx) / eyeW) * dir * eyeH * 0.16;
          c.moveTo(cx - 40, lid(cx - 40));
          c.lineTo(cx + 40, lid(cx + 40));
          c.lineTo(cx + 40, FH);
          c.lineTo(cx - 40, FH);
          c.closePath();
          c.clip();
          eye(cx, cy, eyeW, eyeH * open);
          c.restore();
        });
        c.lineWidth = 8;
        c.beginPath();
        c.moveTo(146, 14);
        c.lineTo(194, 8);
        c.stroke();
        mouth = 'smirk';
        break;
      }
      case 'sigh': {
        cy = 76;
        ex.forEach((x, i) => {
          c.save();
          c.beginPath();
          const cx = x + lx * 0.5, dir = i === 0 ? 1 : -1;
          const lid = (px: number) => cy - eyeH * 0.12 - ((px - cx) / eyeW) * dir * eyeH * 0.32;
          c.moveTo(cx - 40, lid(cx - 40));
          c.lineTo(cx + 40, lid(cx + 40));
          c.lineTo(cx + 40, FH);
          c.lineTo(cx - 40, FH);
          c.closePath();
          c.clip();
          eye(cx, cy, eyeW, eyeH * open);
          c.restore();
        });
        mouth = 'frown';
        break;
      }
      case 'shock':
        c.lineWidth = 9;
        ex.forEach((x) => {
          c.beginPath();
          c.arc(x, 62, 29, 0, TAU);
          c.stroke();
          c.beginPath();
          c.arc(x + lx * 0.8, 62, 8, 0, TAU);
          c.fill();
        });
        mouth = 'o';
        break;
      case 'bow':
        c.lineWidth = 11;
        ex.forEach((x) => {
          c.beginPath();
          c.moveTo(x - 24, 78);
          c.quadraticCurveTo(x, 34, x + 24, 78);
          c.stroke();
        });
        mouth = 'bigsmile';
        break;
      case 'strain':
        c.lineWidth = 11;
        c.beginPath();
        c.moveTo(ex[0] - 18, 38);
        c.lineTo(ex[0] + 16, 62);
        c.lineTo(ex[0] - 18, 88);
        c.stroke();
        c.beginPath();
        c.moveTo(ex[1] + 18, 38);
        c.lineTo(ex[1] - 16, 62);
        c.lineTo(ex[1] + 18, 88);
        c.stroke();
        mouth = 'grit';
        break;
    }
    c.lineWidth = 6;
    if (talk > 0.04 && faceMood !== 'bow') {
      const w = 34 + 40 * talk, h = 6 + 30 * talk;
      c.beginPath();
      c.roundRect(128 - w / 2, 126 - h / 2 + 4, w, h, Math.min(h / 2, 14));
      c.fill();
    } else {
      c.beginPath();
      switch (mouth) {
        case 'smile': c.moveTo(110, 122); c.quadraticCurveTo(128, 136, 146, 122); c.stroke(); break;
        case 'bigsmile': c.moveTo(100, 118); c.quadraticCurveTo(128, 150, 156, 118); c.stroke(); break;
        case 'smirk': c.moveTo(104, 128); c.quadraticCurveTo(142, 140, 164, 112); c.stroke(); break;
        case 'frown': c.moveTo(108, 138); c.quadraticCurveTo(128, 120, 148, 138); c.stroke(); break;
        case 'o': c.arc(128, 128, 11, 0, TAU); c.stroke(); break;
        case 'grit':
          c.moveTo(98, 132);
          for (let i = 1; i <= 6; i++) c.lineTo(98 + i * 10, 132 + (i % 2 ? -9 : 0));
          c.stroke();
          break;
      }
    }
    faceTex.needsUpdate = true;
  }

  // ------------------------------------------------------------ state + tweens
  const S = {
    x: CFG.home.x, z: CFG.home.z, yaw: CFG.homeYaw,
    arc: 0, flip: 0, roll: 0, tuck: 0,
    lean: 0, bow: 0, crouch: 0, sq: 1,
    armL: 0.1, armR: 0.1, elb: 0, armIn: 0,
    kF: 0, kK: 0, // right-leg kick (hip fwd, knee)
    strain: 0, holdBlend: 0,
    // mood-layer additive fields
    mLean: 0, mBow: 0, mHop: 0, mSq: 1, mNod: 0, mArmL: 0, mArmR: 0, mElb: 0, mIn: 0, mTilt: 0, mKnee: 0,
  };
  type K = keyof typeof S;
  const M0: Partial<Record<K, number>> = {
    mLean: 0, mBow: 0, mHop: 0, mSq: 1, mNod: 0, mArmL: 0, mArmR: 0, mElb: 0, mIn: 0, mTilt: 0, mKnee: 0,
  };
  // gait parameters (set per trick)
  const G = { stride: 0.9, legAmp: 0.7, kneeAmp: 0.9, hopAmp: 0.02, together: 0, armSwing: 0.7, sway: 0 };
  const setGait = (g: Partial<typeof G>) => Object.assign(G, { stride: 0.9, legAmp: 0.7, kneeAmp: 0.9, hopAmp: 0.02, together: 0, armSwing: 0.7, sway: 0 }, g);

  interface Tw { t: number; dur: number; upd: (k: number) => void; ease: (k: number) => number; res: () => void; tag: string }
  let tws: Tw[] = [];
  const tw = (dur: number, upd: (k: number) => void, ease: (k: number) => number = E.inOut, tag = 'act') =>
    new Promise<void>((res) => { tws.push({ t: 0, dur: Math.max(dur, 1e-4), upd, ease, res, tag }); });
  const to = (vals: Partial<Record<K, number>>, dur: number, ease: (k: number) => number = E.inOut, tag = 'act') => {
    const keys = Object.keys(vals) as K[];
    const from = keys.map((k) => S[k]);
    return tw(dur, (k) => keys.forEach((key, i) => { S[key] = from[i] + ((vals[key] as number) - from[i]) * k; }), ease, tag);
  };
  const wait = (s: number, tag = 'act') => tw(s, () => {}, E.lin, tag);
  const killTag = (tag: string) => {
    const dead = tws.filter((t) => t.tag === tag);
    tws = tws.filter((t) => t.tag !== tag);
    dead.forEach((t) => t.res());
  };
  const stepTweens = (dt: number) => {
    for (const t of tws.slice()) {
      t.t += dt;
      const k = Math.min(1, t.t / t.dur);
      t.upd(t.ease(k));
      if (k >= 1) {
        tws = tws.filter((x) => x !== t);
        t.res();
      }
    }
  };

  let T = 0;
  let busy = 0;
  let homeTok = 0;
  let moodTok = 0;
  let revertAt = Infinity;
  let graveN = 0;
  let holding: THREE.Object3D | null = null;
  let holdMode: 'front' | 'head' = 'front';
  const holdAnchor = new THREE.Vector3();
  let gph = 0; // gait phase in cycles
  let lastApproach: Trick | '' = '';
  let lastCarry: Trick | '' = '';
  const pick = <T2 extends string>(arr: T2[], last: string): T2 => {
    const o = arr.filter((a) => a !== last);
    return o[Math.floor(Math.random() * o.length)];
  };

  // ------------------------------------------------------------ movement
  const turnTo = (yaw: number, tag = 'act') => {
    const d = wrapPi(yaw - S.yaw);
    if (Math.abs(d) < 0.02) return Promise.resolve();
    const y0 = S.yaw;
    return tw(0.07 + 0.13 * (Math.abs(d) / Math.PI), (k) => { S.yaw = y0 + d * k; }, E.back, tag);
  };

  async function travel(x: number, z: number, kind: Trick, tag = 'act') {
    const dx = x - S.x, dz = z - S.z, d = Math.hypot(dx, dz);
    if (d < 0.03) return;
    let yaw = Math.atan2(dx, dz);
    if (kind === 'moon') yaw += Math.PI;
    if (kind === 'cart') yaw = Math.atan2(-dz, dx);
    await turnTo(yaw, tag);
    const x0 = S.x, z0 = S.z;
    const carrying = holding !== null;
    let dur = 0.5;
    let ease = E.sine;
    gph = 0;
    switch (kind) {
      case 'run': {
        const sp = carrying ? 4.2 : 7.5;
        dur = d / sp;
        setGait({ stride: sp * 0.36, legAmp: carrying ? 0.5 : 0.95, kneeAmp: 1.1, hopAmp: 0.03, armSwing: carrying ? 0 : 1 });
        break;
      }
      case 'walk': case 'bowdown': case 'head':
        dur = d / 4.4;
        setGait({ stride: 1.2, legAmp: 0.55, kneeAmp: 0.8, hopAmp: 0.03, armSwing: 0 });
        break;
      case 'hop': {
        const n = Math.max(1, Math.round(d));
        dur = n * (carrying ? 0.24 : 0.2) + 0.08;
        ease = E.lin;
        setGait({ stride: d / n, hopAmp: carrying ? 0.2 : 0.3, together: 1, armSwing: 0 });
        break;
      }
      case 'skip':
        dur = d / (carrying ? 4.2 : 6);
        setGait({ stride: 1.0, legAmp: 0.85, kneeAmp: 1.3, hopAmp: 0.1, armSwing: carrying ? 0 : 1.2, sway: 0.14 });
        break;
      case 'moon':
        dur = d / 5;
        setGait({ stride: 0.7, legAmp: 0.35, kneeAmp: 0.2, hopAmp: 0, armSwing: 0.4, sway: 0.05 });
        setFaceMood('smug');
        break;
      case 'flip':
        dur = clamp(d / 8, 0.55, 0.85);
        setGait({ legAmp: 0.3, hopAmp: 0, armSwing: 0 });
        break;
      case 'cart':
        dur = clamp(d / 8, 0.6, 0.9);
        setGait({ legAmp: 0, hopAmp: 0, armSwing: 0 });
        break;
    }
    const run = tw(dur, (k) => {
      S.x = x0 + dx * k;
      S.z = z0 + dz * k;
      if (kind === 'flip') {
        const f = clamp((k - 0.2) / 0.6, 0, 1);
        S.flip = TAU * E.inOut(f);
        S.arc = 0.5 * 4 * f * (1 - f);
        S.tuck = Math.sin(f * Math.PI);
      } else if (kind === 'cart') {
        const f = clamp((k - 0.1) / 0.8, 0, 1);
        S.roll = -TAU * E.sine(f);
        S.arc = 0.14 * Math.sin(f * Math.PI);
      }
    }, ease, tag);
    if (kind === 'cart') to({ armL: 3.0, armR: 3.0, elb: 0 }, 0.12, E.out, tag);
    await run;
    S.flip = 0; S.roll = 0; S.arc = 0; S.tuck = 0;
    setGait({});
    if (kind === 'moon' && faceMood === 'smug') setFaceMood('idle');
    if (kind === 'cart') S.armL = S.armR = 0.1;
  }

  async function approach(tx: number, tz: number, ax: number, az: number, kind: Trick) {
    const px = S.x, pz = S.z, dx = tx - px, dz = tz - pz, L2 = dx * dx + dz * dz;
    const r = 0.55;
    if (L2 > 0.01 && kind !== 'hop' && kind !== 'flip' && kind !== 'cart') {
      const t = clamp(((ax - px) * dx + (az - pz) * dz) / L2, 0, 1);
      const cx = px + dx * t, cz = pz + dz * t;
      if (Math.hypot(ax - cx, az - cz) < r && t > 0.02 && t < 0.98) {
        const L = Math.sqrt(L2), nx = -dz / L, nz = dx / L;
        const sgn = (ax - px) * nx + (az - pz) * nz >= 0 ? 1 : -1;
        await travel(ax - nx * sgn * (r + 0.15), az - nz * sgn * (r + 0.15), 'run');
      }
    }
    await travel(tx, tz, kind);
  }
  function approachKind(d: number): Trick {
    const pool: Trick[] = ['run', 'hop'];
    if (d < 4.5) pool.push('skip');
    if (d > 1.5 && d < 4.5) pool.push('moon');
    if (d > 2.5) pool.push('flip', 'cart');
    const k = pick(pool, lastApproach);
    lastApproach = k;
    return k;
  }

  // ------------------------------------------------------------ puffs
  const puffGeo = new THREE.SphereGeometry(0.07, 8, 6);
  function puff(x: number, z: number, n = 4) {
    for (let i = 0; i < n; i++) {
      const m = new THREE.Mesh(
        puffGeo,
        new THREE.MeshBasicMaterial({ color: mode === 'noir' ? 0xbbbbbb : 0xf5ecd8, transparent: true, opacity: 0.8, depthWrite: false }),
      );
      const a = (i / n) * TAU + Math.random();
      m.position.set(x, 0.06, z);
      scene.add(m);
      tw(0.4, (k) => {
        m.position.set(x + Math.cos(a) * 0.35 * k, 0.06 + 0.18 * k, z + Math.sin(a) * 0.35 * k);
        m.scale.setScalar(0.6 + k * 1.3);
        (m.material as THREE.MeshBasicMaterial).opacity = 0.8 * (1 - k);
      }, E.out, 'fx').then(() => {
        scene.remove(m);
        (m.material as THREE.Material).dispose();
      });
    }
  }

  // ------------------------------------------------------------ captures
  function nextGraveSlot() {
    const n = graveN++;
    const col = Math.floor(n / 8), row = n % 8;
    return new THREE.Vector3(CFG.graveX - col * 0.95, CFG.graveY, CFG.graveZ0 + row * 0.85 + (col % 2) * 0.4);
  }

  function flingToGrave(piece: THREE.Object3D, startP: THREE.Vector3, gp: THREE.Vector3) {
    const dist = Math.hypot(gp.x - startP.x, gp.z - startP.z);
    const dur = 0.7 + dist * 0.03;
    const peak = 1.9 + dist * 0.12;
    const sgn = Math.random() < 0.5 ? -1 : 1;
    const rz = Math.PI * 4 + sgn * Math.PI * 0.48;
    const restY = gp.y + 0.3;
    return tw(dur, (k) => {
      piece.position.set(
        startP.x + (gp.x - startP.x) * k,
        startP.y + (restY - startP.y) * k + peak * 4 * k * (1 - k),
        startP.z + (gp.z - startP.z) * k,
      );
      piece.rotation.x = TAU * k;
      piece.rotation.z = rz * k;
    }, E.lin, 'fx').then(async () => {
      puff(gp.x, gp.z, 4);
      await tw(0.2, (k) => { piece.position.set(gp.x, restY + 0.3 * 4 * k * (1 - k), gp.z + 0.12 * k); }, E.lin, 'fx');
      await tw(0.12, (k) => { piece.position.y = restY + 0.1 * 4 * k * (1 - k); }, E.lin, 'fx');
      piece.position.set(gp.x, restY, gp.z + 0.12);
    });
  }

  async function doCapture(captured: THREE.Object3D, toP: THREE.Vector3): Promise<{ flight: Promise<void> }> {
    if (captured.parent !== scene) scene.attach(captured);
    const gp = nextGraveSlot();
    const g = new THREE.Vector3(gp.x - toP.x, 0, gp.z - toP.z).normalize();
    const sx = toP.x - g.x * 0.62, sz = toP.z - g.z * 0.62;
    await approach(sx, sz, toP.x, toP.z, approachKind(Math.hypot(sx - S.x, sz - S.z)));
    await turnTo(Math.atan2(g.x, g.z));
    // wind-up: right leg back, arms back, lean back (anticipation)
    await to({ kF: -0.9, kK: 1.3, lean: -0.12, armL: 0.9, armR: -0.7, elb: 0.3, sq: 0.95 }, 0.16, E.out);
    const x0 = S.x, z0 = S.z;
    const lunge = tw(0.1, (k) => { S.x = x0 + g.x * 0.14 * k; S.z = z0 + g.z * 0.14 * k; }, E.in);
    await Promise.all([to({ kF: 1.7, kK: 0.05, lean: 0.2, armL: -0.5, armR: 1.0, sq: 1.05 }, 0.1, E.in), lunge]);
    const flight = flingToGrave(captured, toP.clone(), gp);
    puff(toP.x, toP.z, 4);
    setMoodInternal('smug');
    await to({ kF: 0, kK: 0, lean: 0, armL: 0.1, armR: 0.1, elb: 0, sq: 1 }, 0.2, E.out);
    return { flight };
  }

  // ------------------------------------------------------------ the main act
  let queue: Promise<void> = Promise.resolve();

  async function carryImpl(piece: THREE.Object3D, from: Square, toSq: Square, captured?: THREE.Object3D | null) {
    homeTok++;
    killTag('home');
    busy++;
    try {
      if (piece.parent !== scene) scene.attach(piece);
      const origScale = piece.scale.clone();
      const origRot = piece.rotation.clone();
      const fromP = squareToWorld(from).clone();
      const toP = squareToWorld(toSq).clone();
      const dir = new THREE.Vector3(toP.x - fromP.x, 0, toP.z - fromP.z);
      if (dir.lengthSq() < 1e-6) dir.set(1, 0, 0);
      dir.normalize();
      const yawDir = Math.atan2(dir.x, dir.z);
      const trick = pick<Trick>(['walk', 'hop', 'skip', 'head', 'bowdown'], lastCarry);
      lastCarry = trick;

      // normalise any interrupted pose
      S.flip = 0; S.roll = 0; S.arc = 0; S.tuck = 0;
      setGait({});
      await to({ lean: 0, bow: 0, crouch: 0, sq: 1, strain: 0, armL: 0.1, armR: 0.1, elb: 0, armIn: 0, kF: 0, kK: 0 }, 0.06, E.out);

      let flight: Promise<void> = Promise.resolve();
      if (captured) flight = (await doCapture(captured, toP)).flight;
      setMoodInternal('idle');

      // stand behind the piece (relative to travel direction)
      const standX = fromP.x - dir.x * (HOLD_Z + 0.02), standZ = fromP.z - dir.z * (HOLD_Z + 0.02);
      await approach(standX, standZ, fromP.x, fromP.z, approachKind(Math.hypot(standX - S.x, standZ - S.z)));
      await turnTo(yawDir);

      // reach: crouch, arms wide, squeeze
      holdMode = trick === 'head' ? 'head' : 'front';
      await to({ crouch: 0.85, bow: 0.5, armL: 0.9, armR: 0.9, elb: 0.15, armIn: -0.75, sq: 0.95 }, 0.1, E.out);
      await to({ armIn: -0.3 }, 0.05, E.out);
      puff(fromP.x, fromP.z, 2);

      // lift
      holding = piece;
      holdAnchor.copy(fromP);
      setFaceMood('strain');
      to({ strain: 1 }, 0.3, E.out);
      if (holdMode === 'head') {
        await Promise.all([
          tw(0.3, (k) => { S.holdBlend = k; }, E.out),
          to({ crouch: 0, bow: 0, armL: 2.6, armR: 2.6, elb: 0.5, armIn: -0.15, sq: 1.05, lean: -0.05 }, 0.3, E.out),
        ]);
      } else {
        await Promise.all([
          tw(0.18, (k) => { S.holdBlend = k; }, E.back),
          to({ crouch: 0.15, bow: 0, armL: 1.15, armR: 1.15, elb: 0.5, armIn: -0.35, sq: 1.0, lean: -0.12 }, 0.18, E.out),
        ]);
      }
      S.holdBlend = 1;

      // carry along the line, piece ends on toP
      const endX = toP.x - dir.x * HOLD_Z, endZ = toP.z - dir.z * HOLD_Z;
      await travel(endX, endZ, trick);
      setGait({});

      // set down
      holdAnchor.copy(toP);
      if (trick === 'bowdown') {
        // gentleman's bow lowers the piece onto the square
        await Promise.all([
          tw(0.18, (k) => { S.holdBlend = 1 - k; }, E.in),
          to({ bow: 0.85, crouch: 0.2, armL: 1.0, armR: 1.0, elb: 0.2, lean: 0, strain: 0 }, 0.18, E.in),
        ]);
      } else {
        await Promise.all([
          tw(0.22, (k) => { S.holdBlend = 1 - k; }, E.in),
          to({ crouch: 0.8, bow: 0.4, armL: 0.9, armR: 0.9, elb: 0.15, lean: 0, strain: 0 }, 0.22, E.in),
        ]);
      }
      S.holdBlend = 0;
      piece.position.copy(toP);
      holding = null;
      piece.rotation.copy(origRot);
      piece.scale.copy(origScale);
      tw(0.26, (k) => {
        const s = 1 - 0.16 * (1 - k) * Math.cos(k * Math.PI * 2.5);
        piece.scale.set(origScale.x / Math.sqrt(s), origScale.y * s, origScale.z / Math.sqrt(s));
      }, E.lin, 'fx').then(() => piece.scale.copy(origScale));
      puff(toP.x, toP.z, 4);
      if (faceMood === 'strain') setFaceMood('idle');
      // release + stand up (proud little hop)
      await to({ crouch: 0, bow: 0, armL: 0.1, armR: 0.1, elb: 0, armIn: 0, sq: 0.92 }, 0.08, E.out);
      to({ sq: 1 }, 0.25, E.elastic);
      await flight;
      piece.position.copy(toP);
    } finally {
      busy = Math.max(0, busy - 1);
      holding = null;
      S.holdBlend = 0;
      S.strain = 0;
      goHome();
    }
  }

  async function goHome() {
    const tok = ++homeTok;
    const live = () => tok === homeTok && busy === 0;
    S.flip = 0; S.roll = 0; S.arc = 0; S.tuck = 0;
    await to({ armL: 0.1, armR: 0.1, elb: 0, armIn: 0, crouch: 0, bow: 0, lean: 0, sq: 1, strain: 0, kF: 0, kK: 0 }, 0.2, E.out, 'home');
    if (!live()) return;
    const d = Math.hypot(CFG.home.x - S.x, CFG.home.z - S.z);
    const kind = approachKind(d);
    await travel(CFG.home.x, CFG.home.z, kind === 'moon' ? 'run' : kind, 'home');
    if (!live()) return;
    setGait({});
    await turnTo(CFG.homeYaw, 'home');
  }

  // ------------------------------------------------------------ moods
  function setFaceMood(m: FaceMood) {
    faceMood = m;
    faceKey = '';
  }

  function setMoodInternal(m: PublicMood) {
    moodTok++;
    killTag('mood');
    const tok = moodTok;
    setFaceMood(holding && m === 'idle' ? 'strain' : m);
    revertAt = T + ({ idle: Infinity, smug: 5, sigh: 3, shock: 1.8, bow: 2.2 } as const)[m];
    void moodAnim(m, tok);
  }

  async function moodAnim(m: PublicMood, tok: number) {
    const ok = () => tok === moodTok;
    const G2 = 'mood';
    switch (m) {
      case 'idle':
        await to(M0, 0.35, E.out, G2);
        break;
      case 'smug': // lean back, arms folded
        await to({ ...M0, mLean: -0.15, mNod: -0.12, mTilt: 0.1, mSq: 1.02, mArmL: 0.3, mArmR: 0.3, mElb: 2.1, mIn: 0.9 }, 0.4, E.back, G2);
        break;
      case 'sigh':
        await to({ ...M0, mSq: 1.05, mNod: -0.08, mLean: -0.06 }, 0.45, E.sine, G2);
        if (!ok()) return;
        await to({ ...M0, mSq: 0.94, mNod: 0.32, mLean: 0.22, mArmL: -0.15, mArmR: -0.15, mKnee: 0.25 }, 0.95, E.out, G2);
        break;
      case 'shock': {
        await to({ ...M0, mSq: 0.8, mKnee: 0.6, mLean: 0.1 }, 0.09, E.out, G2);
        if (!ok()) return;
        const up = to({ mArmL: 2.6, mArmR: 2.6, mElb: 0.3, mSq: 1.15, mKnee: 1.0, mLean: -0.1, mNod: -0.15 }, 0.18, E.out, G2);
        await tw(0.46, (k) => { S.mHop = 0.4 * 4 * k * (1 - k); }, E.lin, G2);
        await up;
        if (!ok()) return;
        S.mHop = 0;
        await to({ mSq: 0.8, mKnee: 0.7, mArmL: 1.0, mArmR: 1.0, mLean: 0.1 }, 0.07, E.out, G2);
        if (!ok()) return;
        await to({ mSq: 1, mKnee: 0, mLean: 0, mNod: 0, mArmL: 0.9, mArmR: 0.9, mElb: 0.6 }, 0.6, E.elastic, G2);
        break;
      }
      case 'bow': // proper waist bow, one arm across the belly, one behind the back
        await to({ ...M0, mLean: -0.1, mSq: 1.02 }, 0.14, E.out, G2);
        if (!ok()) return;
        await to({ ...M0, mBow: 1.15, mNod: 0.1, mArmR: 0.35, mElb: 1.9, mArmL: -0.7, mIn: 0.8 }, 0.4, E.out, G2);
        if (!ok()) return;
        await wait(0.8, G2);
        if (!ok()) return;
        await to(M0, 0.5, E.back, G2);
        break;
    }
  }

  // ------------------------------------------------------------ per-frame
  let blinkT = 2.5;
  let blinkPhase = -1;
  let lookT = 2;
  let headTarget = 0;
  let headCur = 0;
  let eyeTarget = 0;
  let prevX = S.x, prevZ = S.z, prevYaw = S.yaw, vFwd = 0, prevV = 0, fade = 0;
  let antX = 0, antZ = 0, antVX = 0, antVZ = 0;
  const tmp = new THREE.Vector3();
  const tipBase = new THREE.Color();
  const WHITE = new THREE.Color(1, 1, 1);

  function tick(rawDt: number) {
    const dt = clamp(rawDt, 0.0001, 0.05);
    T += dt;
    stepTweens(dt);

    if (T >= revertAt) {
      revertAt = Infinity;
      if (holding) setFaceMood('strain');
      else setMoodInternal('idle');
    }
    talk += (talkTarget - talk) * (1 - Math.exp(-dt * (talkTarget > talk ? 30 : 12)));
    if (talk < 0.005 && talkTarget === 0) talk = 0;

    blinkT -= dt;
    if (blinkPhase < 0 && blinkT <= 0 && faceMood !== 'shock' && faceMood !== 'bow' && faceMood !== 'strain') {
      blinkPhase = 0;
      blinkT = 2 + Math.random() * 3.5;
    }
    if (blinkPhase >= 0) {
      blinkPhase += dt / 0.2;
      blink = blinkPhase < 1 ? Math.sin(blinkPhase * Math.PI) : 0;
      if (blinkPhase >= 1) { blinkPhase = -1; blink = 0; }
    }

    const idleW = busy === 0 ? 1 : 0;
    lookT -= dt;
    if (lookT <= 0) {
      lookT = 2.2 + Math.random() * 3.5;
      const r = Math.random();
      if (r < 0.45) headTarget = clamp(wrapPi(0 - S.yaw), -0.8, 0.8);
      else if (r < 0.75) headTarget = clamp(wrapPi(-Math.PI / 2 - S.yaw), -0.75, 0.75);
      else headTarget = 0;
      eyeTarget = (Math.random() - 0.5) * 1.4;
    }
    headCur += ((busy ? 0 : headTarget) - headCur) * (1 - Math.exp(-dt * 7));
    eyeX += ((busy ? 0 : eyeTarget) - eyeX) * (1 - Math.exp(-dt * 12));

    // motion
    const dx = S.x - prevX, dz = S.z - prevZ;
    const fwdDist = dx * Math.sin(S.yaw) + dz * Math.cos(S.yaw);
    const dist = Math.hypot(dx, dz);
    const speed = dist / dt;
    vFwd += (fwdDist / dt - vFwd) * (1 - Math.exp(-dt * 14));
    const acc = (vFwd - prevV) / dt;
    prevV = vFwd;
    const yawRate = wrapPi(S.yaw - prevYaw) / dt;
    prevX = S.x; prevZ = S.z; prevYaw = S.yaw;
    gph += dist / G.stride;
    fade += (clamp(speed / 0.8, 0, 1) - fade) * (1 - Math.exp(-dt * 20));

    // gait
    const lf: number[] = [0, 0], lk: number[] = [0, 0];
    const u = Math.abs(Math.sin(Math.PI * gph)); // hop curve
    for (let i = 0; i < 2; i++) {
      const a = TAU * (gph + i * 0.5);
      const wf = Math.sin(a) * G.legAmp * fade, wk = Math.max(0, Math.cos(a)) * G.kneeAmp * fade;
      const hf = 0.5 * u * fade, hk = 1.3 * u * fade;
      lf[i] = wf + (hf - wf) * G.together;
      lk[i] = wk + (hk - wk) * G.together;
    }
    const gaitHop = (G.together ? u : Math.abs(Math.sin(TAU * gph))) * G.hopAmp * fade;
    const landSq = G.together ? Math.pow(1 - u, 6) * 0.5 * fade : 0;
    const walkS = Math.sin(TAU * gph) * fade;

    // antenna spring
    antVX += (-90 * (antX - clamp(-acc * 0.008, -0.7, 0.7)) - 7 * antVX) * dt;
    antVZ += (-90 * (antZ - clamp(yawRate * 0.04, -0.7, 0.7)) - 7 * antVZ) * dt;
    antX += antVX * dt;
    antZ += antVZ * dt;

    const bob = Math.sin(T * 2.1) * 0.006 * idleW;
    const breath = 1 + Math.sin(T * 1.7) * 0.01;

    // crouch: bend hips & knees together, lower the body to match
    const cr = clamp(S.crouch + landSq, 0, 1.2) + S.mKnee * 0.5;
    const cf = 0.8 * cr, ck = 1.6 * cr;
    const drop = 0.09 * (1 - Math.cos(cf)) + 0.08 * (1 - Math.cos(cf - ck));
    const tuckF = 1.3 * S.tuck, tuckK = 2.3 * S.tuck;
    for (let i = 0; i < 2; i++) {
      const kick = i === 1 ? S.kF : 0, kickK = i === 1 ? S.kK : 0;
      legs[i].hip.rotation.x = -(lf[i] + cf + tuckF + kick + (i === 1 ? 0 : 0));
      legs[i].knee.rotation.x = lk[i] + ck + tuckK + kickK + 0.02;
      legs[i].hip.rotation.z = (i === 0 ? 1 : -1) * 0.04 + (S.roll ? (i === 0 ? 0.5 : -0.5) : 0);
    }

    // root
    root.position.set(S.x, 0, S.z);
    root.rotation.y = S.yaw + Math.sin(T * 5) * 0.03 * S.strain;
    if (heldAt) { // picked up by the player: dangle + wobble
      root.position.copy(heldAt);
      root.rotation.z = Math.sin(T * 7) * 0.3;
      root.rotation.x = Math.sin(T * 5.3) * 0.18;
    } else if (root.rotation.z || root.rotation.x) { root.rotation.z *= 0.8; root.rotation.x *= 0.8; if (Math.abs(root.rotation.z) < 1e-3) root.rotation.z = root.rotation.x = 0; }
    const airY = Math.max(-0.05, S.arc + gaitHop + S.mHop + bob - drop);
    air.position.y = airY;
    blob.scale.setScalar((0.55 - clamp(airY, 0, 1) * 0.3) * SC);
    (blob.material as THREE.MeshBasicMaterial).opacity = 1 - clamp(airY, 0, 1) * 0.6;
    const sqT = clamp(S.sq * S.mSq * breath, 0.5, 1.5);
    squashG.scale.set(1 / Math.sqrt(sqT), sqT, 1 / Math.sqrt(sqT));
    flipG.rotation.x = S.flip;
    flipG.rotation.z = S.roll;

    // torso (pivots at waist)
    const leanV = clamp(vFwd * 0.025, -0.12, 0.2);
    const bowT = S.bow + S.mBow;
    waist.rotation.x = S.lean + S.mLean + bowT + leanV + Math.sin(T * 1.3) * 0.01 * idleW;
    waist.rotation.z = Math.sin(T * 37) * 0.018 * S.strain + Math.sin(T * 5.2) * 0.03 * S.strain + G.sway * walkS;
    waist.rotation.y = -walkS * 0.12 * G.legAmp * 0.8;

    head.rotation.y = headCur + walkS * 0.1;
    head.rotation.x = S.mNod - waist.rotation.x * 0.45 + Math.sin(T * 13) * 0.035 * talk + Math.sin(T * 5.3) * 0.03 * talk;
    head.rotation.z = S.mTilt + Math.sin(T * 0.9) * 0.025 * idleW - waist.rotation.z * 0.5;
    antenna.rotation.x = antX + Math.sin(T * 2.4) * 0.05;
    antenna.rotation.z = antZ + Math.sin(T * 1.9) * 0.05 + 0.08;

    const pal = PAL[mode];
    tipBase.setHex(pal.glow);
    glowM.color.copy(tipBase).lerp(WHITE, talk * 0.8).multiplyScalar(1 + 0.25 * Math.sin(T * 3));
    tip.scale.setScalar(1 + 0.1 * Math.sin(T * 3) + 0.8 * talk);

    // arms
    arms.forEach((a, i) => {
      const legOpp = lf[1 - i] / Math.max(0.0001, G.legAmp || 1);
      const swing = G.together ? 0 : -legOpp * 0.6 * G.armSwing * fade;
      const base = i === 0 ? S.armL + S.mArmL : S.armR + S.mArmR;
      const th = base + swing + Math.sin(T * 1.8 + i * 1.6) * 0.04 * idleW + Math.sin(T * 33 + i) * 0.025 * S.strain +
        (talk > 0.2 ? Math.sin(T * 9 + i * 2) * 0.08 * talk : 0) + (S.tuck > 0 ? 1.2 * S.tuck : 0);
      a.swing.rotation.x = -th;
      a.elbow.rotation.x = -(S.elb + S.mElb + 0.12 + (G.armSwing > 0 ? 0.55 * fade * G.armSwing : 0) + 2.1 * S.tuck);
      a.shoulder.rotation.z = a.side * 0.12 * (1 - clamp(th / 1.2, 0, 1)) + (S.roll ? a.side * 0.3 : 0);
    });
    arms[0].yawG.rotation.y = S.armIn + S.mIn;
    arms[1].yawG.rotation.y = -(S.armIn + S.mIn);

    sweat.visible = S.strain > 0.5;
    if (sweat.visible) {
      const w = (T * 1.3) % 1;
      sweat.position.set(0.2, 0.28 - w * 0.14, 0.1);
      (sweat.material as THREE.MeshBasicMaterial).opacity = 1 - w * w;
    }

    // held piece follows the hands (or the head)
    if (holding) {
      if (holdMode === 'front') {
        const s = Math.sin(S.yaw), c = Math.cos(S.yaw);
        tmp.set(S.x + s * HOLD_Z, airY + HOLD_Y + Math.sin(T * 30) * 0.006 * S.strain, S.z + c * HOLD_Z);
        holding.position.copy(holdAnchor).lerp(tmp, S.holdBlend);
      } else {
        tmp.set(S.x, airY + HEAD_Y + Math.sin(T * 24) * 0.004 * S.strain, S.z);
        holding.position.copy(holdAnchor).lerp(tmp, S.holdBlend);
        holding.position.y += Math.sin(S.holdBlend * Math.PI) * 0.35;
      }
      const w = S.strain * S.holdBlend;
      holding.rotation.z = Math.sin(T * 7) * (holdMode === 'head' ? 0.08 : 0.05) * w;
      holding.rotation.x = Math.sin(T * 5.5) * 0.04 * w;
    }

    const key = `${mode}|${faceMood}|${Math.round(blink * 8)}|${Math.round(talk * 14)}|${Math.round(eyeX * 6)}`;
    if (key !== faceKey) {
      faceKey = key;
      drawFace();
    }
  }
  onTick(tick);
  drawFace();

  function applyMode(m: Mode) {
    mode = m;
    const p = PAL[m];
    bodyM.color.setHex(p.body);
    accM.color.setHex(p.acc);
    darkM.color.setHex(p.dark);
    tie.visible = m === 'noir';
    hat.visible = m === 'noir';
    cap.visible = m !== 'noir';
    faceKey = '';
  }

  let heldAt: THREE.Vector3 | null = null;
  return {
    root,
    isBusy: () => busy > 0,
    hold(p: THREE.Vector3 | null) {
      if (p) { heldAt = (heldAt ?? new THREE.Vector3()).copy(p); return; }
      if (heldAt) { S.x = heldAt.x; S.z = heldAt.z; heldAt = null; }
    },
    carry(piece, from, toSq, captured) {
      const run = queue.then(() => carryImpl(piece, from, toSq, captured));
      queue = run.catch(() => {});
      return run;
    },
    setMood(m) {
      if (busy && m === 'idle' && holding) return;
      setMoodInternal(m);
    },
    setTalking(level) {
      talkTarget = clamp(level, 0, 1);
    },
    setMode: applyMode,
    resetGraveyard() {
      graveN = 0;
    },
  };
}
