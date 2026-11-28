// Theatre Chess 3D scene: board, procedural Staunton pieces, classic + noir opera-theatre looks.
// Board top is y=0, a1 = (-3.5,0,3.5), h8 = (3.5,0,-3.5). White is nearest the camera (+Z).
import * as THREE from 'three';
import { mergeGeometries, toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { LOOK } from './look';
import type { SceneApi, Mode, Square } from './types';

type V3 = readonly [number, number, number];
const PI = Math.PI;
const SKIP_SHADOW = false;
// extra Y rotation applied to the sculpted knight so white faces black (-Z) and black faces +Z
const MODEL_KNIGHT_ROT: Record<'w' | 'b', number> = { w: 0, b: 0 };

// ---------------------------------------------------------------- mode parameters
interface Params {
  bg: THREE.Color; fogColor: THREE.Color; fogNear: number; fogFar: number; exposure: number;
  ambColor: THREE.Color; ambI: number;
  keyColor: THREE.Color; keyI: number; keyPos: THREE.Vector3; keyTarget: THREE.Vector3;
  angle: number; penumbra: number; distance: number; env: number;
  camPos: THREE.Vector3; camTarget: THREE.Vector3; fov: number; swayDeg: number; swayPeriod: number;
  tileLight: THREE.Color; tileDark: THREE.Color; frame: THREE.Color; table: THREE.Color;
  white: THREE.Color; black: THREE.Color; rough: number; metal: number;
  noir: number; // 0 classic .. 1 noir
}

const v3 = (a: V3) => new THREE.Vector3(a[0], a[1], a[2]);
const col = (c: string) => new THREE.Color(c);

function paramsFor(mode: Mode): Params {
  const m = LOOK[mode];
  const k = m.lights.key;
  const noir = mode === 'noir';
  return {
    bg: col(m.bg), fogColor: col(m.fog.color), fogNear: m.fog.near, fogFar: m.fog.far, exposure: m.exposure,
    ambColor: col(m.lights.fill.color), ambI: m.lights.fill.intensity,
    keyColor: col(k.color), keyI: k.intensity, keyPos: v3(k.position), keyTarget: v3(k.target),
    angle: k.angle, penumbra: k.penumbra, distance: k.distance, env: noir ? 0.04 : 0.22,
    camPos: v3(m.camera.position), camTarget: v3(m.camera.target), fov: m.camera.fov,
    swayDeg: m.camera.swayDeg, swayPeriod: m.camera.swayPeriod,
    tileLight: col(m.board.light), tileDark: col(m.board.dark), frame: col(m.board.frame), table: col(m.board.table),
    white: col(m.pieces.white), black: col(m.pieces.black), rough: m.pieces.roughness, metal: m.pieces.metalness,
    noir: noir ? 1 : 0,
  };
}

function lerpParams(cur: Params, tgt: Params, k: number): void {
  const c = cur as unknown as Record<string, number | THREE.Color | THREE.Vector3>;
  const t = tgt as unknown as Record<string, number | THREE.Color | THREE.Vector3>;
  for (const key of Object.keys(c)) {
    const a = c[key], b = t[key];
    if (typeof a === 'number') c[key] = a + ((b as number) - a) * k;
    else if (a instanceof THREE.Color) a.lerp(b as THREE.Color, k);
    else (a as THREE.Vector3).lerp(b as THREE.Vector3, k);
  }
}

// ---------------------------------------------------------------- textures
function woodTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 512;
  const g = c.getContext('2d')!;
  g.fillStyle = '#d4d4d4';
  g.fillRect(0, 0, 512, 512);
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 260; i++) {
    const x = rnd() * 512, w = 0.6 + rnd() * 3.2, l = 140 + rnd() * 372, y = rnd() * 512;
    const v = 150 + rnd() * 80;
    g.fillStyle = `rgba(${v},${v},${v},${0.1 + rnd() * 0.25})`;
    g.fillRect(x, y, w, l);
    if (y + l > 512) g.fillRect(x, y - 512, w, l);
  }
  for (let i = 0; i < 30; i++) { // plank seams
    g.fillStyle = `rgba(60,60,60,${0.1 + rnd() * 0.12})`;
    g.fillRect(i * 17.07, 0, 1.5, 512);
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

/** White-on-transparent rank/file labels drawn into the corners of the chosen square colour. */
function labelTexture(onDark: boolean): THREE.CanvasTexture {
  const S = 1024, q = S / 8;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d')!;
  g.fillStyle = '#fff';
  g.font = `700 ${q * 0.2}px system-ui, -apple-system, "Segoe UI", sans-serif`;
  for (let f = 0; f < 8; f++) {
    for (let r = 0; r < 8; r++) {
      const dark = (f + r) % 2 === 0; // a1 is dark
      if (dark !== onDark) continue;
      const px = f * q, py = (7 - r) * q;
      if (f === 0) { g.textAlign = 'left'; g.textBaseline = 'top'; g.fillText(String(r + 1), px + q * 0.06, py + q * 0.05); }
      if (r === 0) { g.textAlign = 'right'; g.textBaseline = 'bottom'; g.fillText('abcdefgh'[f], px + q * 0.95, py + q * 0.97); }
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

// ---------------------------------------------------------------- piece geometry
const PL = LOOK.pieces;
const LATHE_SEG = PL.latheSegments;

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv1' as never);
  return n;
}
function lathe(profile: readonly (readonly number[])[]): THREE.BufferGeometry {
  return flat(new THREE.LatheGeometry(profile.map(([r, h]) => new THREE.Vector2(r, h)), LATHE_SEG));
}
function sphere(r: number, x: number, y: number, z: number): THREE.BufferGeometry {
  return flat(new THREE.SphereGeometry(r, 14, 10).translate(x, y, z));
}
function box(size: V3, x: number, y: number, z: number): THREE.BufferGeometry {
  return flat(new THREE.BoxGeometry(size[0], size[1], size[2]).translate(x, y, z));
}
function finish(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const merged = mergeGeometries(parts, false)!;
  return toCreasedNormals(merged, 0.8);
}

type PieceType = 'p' | 'r' | 'n' | 'b' | 'q' | 'k';
const PROFILE_KEY: Record<PieceType, keyof typeof PL.profiles> = { p: 'pawn', r: 'rook', n: 'knight', b: 'bishop', q: 'queen', k: 'king' };

const geoCache = new Map<string, THREE.BufferGeometry>();
function pieceGeometry(type: PieceType, color: 'w' | 'b'): THREE.BufferGeometry {
  const key = type === 'n' ? `n${color}` : type;
  const hit = geoCache.get(key);
  if (hit) return hit;
  const parts: THREE.BufferGeometry[] = [lathe(PL.profiles[PROFILE_KEY[type]])];
  if (type === 'r') {
    const b = PL.rookBattlements;
    for (let i = 0; i < b.count; i++) {
      const a = (i / b.count) * PI * 2;
      const g = new THREE.BoxGeometry(b.size[0], b.size[1], b.size[2]);
      g.rotateY(a);
      g.translate(Math.sin(a) * b.ringRadius, b.centerY, Math.cos(a) * b.ringRadius);
      parts.push(flat(g));
    }
  } else if (type === 'q') {
    const c = PL.queenCrown;
    for (let i = 0; i < c.count; i++) {
      const a = (i / c.count) * PI * 2;
      parts.push(sphere(c.beadRadius, Math.sin(a) * c.ringRadius, c.centerY, Math.cos(a) * c.ringRadius));
    }
  } else if (type === 'k') {
    const c = PL.kingCross;
    parts.push(box(c.stemSize, 0, c.stemY, 0), box(c.barSize, 0, c.barY, 0));
  } else if (type === 'n') {
    const shape = new THREE.Shape(PL.knightShape.map(([f, h]) => new THREE.Vector2(f, h)));
    const ex = new THREE.ExtrudeGeometry(shape, { ...PL.knightExtrude, curveSegments: 8 });
    ex.translate(0, 0, -PL.knightExtrude.depth / 2);
    ex.rotateY(color === 'w' ? PI / 2 : -PI / 2); // shape +X -> world -Z for white, +Z for black
    ex.deleteAttribute('uv1' as never);
    parts.push(flat(ex));
  }
  const g = finish(parts);
  geoCache.set(key, g);
  return g;
}

function slitGeometry(): THREE.BufferGeometry {
  const s = PL.bishopSlit;
  const a = new THREE.Vector3(...s.start), b = new THREE.Vector3(...s.end);
  const mid = a.clone().add(b).multiplyScalar(0.5);
  const len = a.distanceTo(b);
  const y = b.clone().sub(a).normalize();
  const out = new THREE.Vector3(mid.x, 0, mid.z).normalize();
  const z = out.sub(y.clone().multiplyScalar(out.dot(y))).normalize();
  const x = new THREE.Vector3().crossVectors(y, z);
  const g = new THREE.BoxGeometry(s.width, len, 0.03);
  g.applyMatrix4(new THREE.Matrix4().makeBasis(x, y, z).setPosition(mid));
  return g;
}

// ---------------------------------------------------------------- scene
export function createScene(container: HTMLElement): SceneApi {
  if (getComputedStyle(container).position === 'static') container.style.position = 'relative';

  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.shadowMap.enabled = !SKIP_SHADOW;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.domElement.style.cssText = 'display:block;width:100%;height:100%;';
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog('#000', 10, 40);
  const camera = new THREE.PerspectiveCamera(LOOK.camera.fov, 1.6, 0.1, 80);

  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;

  const cur = paramsFor('classic');
  let tgt = paramsFor('classic');
  let mode: Mode = 'classic';

  // ---- lights
  const amb = new THREE.AmbientLight('#fff', 0.4);
  scene.add(amb);
  const key = new THREE.SpotLight('#fff', 100);
  const sh = LOOK.classic.lights.key.shadow;
  key.castShadow = true;
  key.shadow.mapSize.set(sh.mapSize, sh.mapSize);
  key.shadow.camera.near = sh.near;
  key.shadow.camera.far = sh.far;
  key.shadow.bias = sh.bias;
  key.shadow.normalBias = sh.normalBias;
  key.shadow.radius = sh.radius;
  key.decay = 2;
  scene.add(key, key.target);
  // noir side rim lights: grazing light across the stage mouth so curtain folds catch highlights
  const accent = new THREE.SpotLight('#ffffff', 0, 40, 0.5, 0.8, 2);
  accent.position.set(9.5, 7.5, 8); accent.target.position.set(6.2, 0.8, 0.6);
  scene.add(accent, accent.target);
  const rims = [-1, 1].map((sgn) => {
    const l = new THREE.SpotLight('#ffffff', 0, 40, 0.3, 0.7, 2);
    l.position.set(-sgn * 13, 4.6, 7.2);
    l.target.position.set(sgn * 7.4, 3.2, 5.5);
    scene.add(l, l.target);
    return l;
  });

  // ---- materials
  const wood = woodTexture();
  const woodMat = (repeat: number) => {
    const t = wood.clone();
    t.needsUpdate = true;
    t.repeat.set(repeat, repeat);
    return new THREE.MeshStandardMaterial({ map: t, roughness: 0.62, metalness: 0.0 });
  };
  const frameMat = woodMat(1.2);
  const tableMat = woodMat(2.5);
  const lightMat = new THREE.MeshStandardMaterial({ roughness: 0.55, metalness: 0 });
  const darkMat = new THREE.MeshStandardMaterial({ roughness: 0.55, metalness: 0 });
  const mkPiece = () => new THREE.MeshPhysicalMaterial({ roughness: 0.4, metalness: 0, clearcoat: 0.35, clearcoatRoughness: 0.28 });
  const whiteMat = mkPiece(), blackMat = mkPiece();
  const slitMat = new THREE.MeshStandardMaterial({ color: LOOK.pieces.bishopSlit.color, roughness: 0.5 });

  // ---- board
  const B = LOOK.board;
  const board = new THREE.Group();
  scene.add(board);
  const tileGeo = new THREE.BoxGeometry(1, B.depth, 1);
  const lightTiles = new THREE.InstancedMesh(tileGeo, lightMat, 32);
  const darkTiles = new THREE.InstancedMesh(tileGeo, darkMat, 32);
  let li = 0, di = 0;
  const mtx = new THREE.Matrix4();
  for (let f = 0; f < 8; f++) {
    for (let r = 0; r < 8; r++) {
      mtx.makeTranslation(-3.5 + f, -B.depth / 2, 3.5 - r);
      if ((f + r) % 2 === 0) darkTiles.setMatrixAt(di++, mtx); else lightTiles.setMatrixAt(li++, mtx);
    }
  }
  lightTiles.receiveShadow = darkTiles.receiveShadow = true;
  board.add(lightTiles, darkTiles);

  // frame ring (top slightly proud of the tiles)
  {
    const o = 4 + B.frameWidth, h = 3.995;
    const s = new THREE.Shape();
    s.moveTo(-o, -o); s.lineTo(o, -o); s.lineTo(o, o); s.lineTo(-o, o); s.closePath();
    const hole = new THREE.Path();
    hole.moveTo(-h, -h); hole.lineTo(-h, h); hole.lineTo(h, h); hole.lineTo(h, -h); hole.closePath();
    s.holes.push(hole);
    const depth = B.depth + 0.02;
    const g = new THREE.ExtrudeGeometry(s, { depth, bevelEnabled: true, bevelSize: 0.03, bevelThickness: 0.025, bevelSegments: 2 });
    g.rotateX(-PI / 2);
    g.translate(0, -B.depth + 0.0, 0);
    // UVs from extrude are in shape space (units); scale into 0..1-ish for the wood map
    const frame = new THREE.Mesh(g, frameMat);
    frame.receiveShadow = true; frame.castShadow = true;
    board.add(frame);
  }
  // coordinate labels in tile corners
  const labelMats = [true, false].map((onDark) => new THREE.MeshBasicMaterial({
    map: labelTexture(onDark), transparent: true, depthWrite: false, toneMapped: false, opacity: 0.9,
  }));
  const labelDark = new THREE.Mesh(new THREE.PlaneGeometry(8, 8).rotateX(-PI / 2), labelMats[0]);
  const labelLight = new THREE.Mesh(new THREE.PlaneGeometry(8, 8).rotateX(-PI / 2), labelMats[1]);
  labelDark.position.y = labelLight.position.y = 0.003;
  labelDark.renderOrder = labelLight.renderOrder = 1;
  board.add(labelDark, labelLight);

  // table (classic wood; noir dark deck top)
  const table = new THREE.Mesh(new THREE.BoxGeometry(...B.tableSize), tableMat);
  table.position.set(...B.tablePosition);
  table.receiveShadow = true;
  scene.add(table);

  // ---- noir stage set
  const N = LOOK.noir;
  const stageSet = new THREE.Group();
  const palettes: { target: THREE.Color; theatre: THREE.Color; noir: THREE.Color }[] = [];
  function palette(target: THREE.Color, theatre: string, noir: string) {
    palettes.push({ target, theatre: col(theatre), noir: col(noir) });
  }
  scene.add(stageSet);
  {
    const deckMat = woodMat(3);
    palette(deckMat.color, '#573428', N.stage.color);
    deckMat.roughness = 0.55;
    const deck = new THREE.Mesh(new THREE.BoxGeometry(...N.stage.size), deckMat);
    deck.position.set(...N.stage.position);
    deck.receiveShadow = true;
    stageSet.add(deck);

    const PX = 0.55; const LIFT = 0.95; // centre the portal on the camera axis (camera sits at x~1)
    const portal = new THREE.Group();
    portal.position.x = PX;
    stageSet.add(portal);
    const P = N.proscenium;
    const stone = new THREE.MeshStandardMaterial({ color: '#5c5c5c', roughness: 0.6, metalness: 0.15, emissive: '#101010' });
    const OPEN = 4.5, PIER_W = 0.8, PZ = P.pierPositions[0][2];
    palette(stone.color, '#a17a44', '#636363');
    const shaft = new THREE.CylinderGeometry(.32, .38, 7.48, 192, 12, true);
    const positions = shaft.attributes.position;
    for (let i = 0; i < positions.count; i++) {
      const x = positions.getX(i), z = positions.getZ(i);
      const scale = 1 - .085 * Math.cos(16 * Math.atan2(x,z));
      positions.setXYZ(i, x * scale, positions.getY(i), z * scale);
    }
    shaft.computeVertexNormals();
    for (const sign of [-1, 1]) {
      const column = new THREE.Mesh(shaft, stone);
      column.position.set(sign * (OPEN + PIER_W / 2), 3.55, PZ);
      portal.add(column);
    }
    const lintelW = 2 * (OPEN + PIER_W) + 0.3;
    const lintel = new THREE.Mesh(new THREE.BoxGeometry(lintelW, P.lintelSize[1] + 0.2, P.lintelSize[2]), stone);
    lintel.position.set(0, P.lintelPosition[1] + LIFT, PZ); portal.add(lintel);
    const trim = new THREE.MeshStandardMaterial({ color: '#8a8a8a', roughness: 0.35, metalness: 0.4, emissive: '#151515' });
    const cornice = new THREE.Mesh(new THREE.BoxGeometry(lintelW + 0.5, 0.18, P.lintelSize[2] + 0.3), trim);
    cornice.position.set(0, P.lintelPosition[1] + LIFT + P.lintelSize[1] / 2 + 0.2, PZ); portal.add(cornice);
    const lip = new THREE.Mesh(new THREE.BoxGeometry(2 * OPEN + 0.2, 0.1, 0.12), trim);
    lip.position.set(0, P.lintelPosition[1] + LIFT - P.lintelSize[1] / 2 - 0.12, PZ + P.lintelSize[2] / 2 + 0.03); portal.add(lip);
    palette(trim.color, '#d9a750', '#929292');
    const collar = lathe([[.49,0],[.50,.04],[.48,.09],[.42,.11],[.45,.15],[.46,.19],[.43,.23],[.38,.27],[.36,.35],[.38,.38]]);
    for (const sign of [-1, 1]) {
      const x = sign * (OPEN + PIER_W / 2);
      for (const top of [false,true]) {
        const moulding = new THREE.Mesh(collar, trim);
        moulding.rotation.z = top ? PI : 0;
        moulding.position.set(x, top ? 7.56 : -.56, PZ);
        portal.add(moulding);
      }
    }

    // curtains: heavy corrugated folds, vertex-shaded crest/valley, tied back toward the outside at the bottom
    const C = N.curtains;
    const curtainMat = new THREE.MeshPhysicalMaterial({ sheen: .65, sheenRoughness: .85, color: '#6a6a6a', roughness: 0.88, metalness: 0, side: THREE.DoubleSide, vertexColors: true, emissive: '#0c0c0c' });
    palette(curtainMat.color, '#83112b', '#464646');
    palette(curtainMat.sheenColor, '#9e4b57', '#686868');
    const curtain = (w: number, h: number, folds: number, depth: number, cols: number, side: number) => {
      const g = new THREE.PlaneGeometry(w, h, cols, 64);
      const pos = g.attributes.position;
      const colors = new Float32Array(pos.count * 3);
      for (let i = 0; i < pos.count; i++) {
        const u = pos.getX(i) / w + 0.5, v = g.attributes.uv.getY(i);
        const ph = u * folds * PI * 2 + (1 - v) * 0.6 * side;
        const s = Math.sin(ph);
        pos.setZ(i, s * depth * (0.8 + 0.5 * (1 - v)) + Math.sin(u * folds * PI * 5.3 + v * 3) * depth * 0.12);
        const inner = side < 0 ? u : 1 - u;
        pos.setX(i, pos.getX(i) + side * (0.28 + 1.52 * Math.exp(-((v - .28) ** 2) / .09)) * inner);
        pos.setY(i, pos.getY(i) - (1-v) ** 5 * (.10 + .09 * s));
        const shade = 0.45 + 0.55 * (0.5 + 0.5 * s) * (0.75 + 0.25 * v);
        colors[i * 3] = colors[i * 3 + 1] = colors[i * 3 + 2] = shade;
      }
      g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      g.computeVertexNormals();
      return g;
    };
    const CW = 2.6, CH = C.sideHeight + 0.4 + LIFT;
    for (const sgn of [-1, 1]) {
      const m = new THREE.Mesh(curtain(CW, CH, 7, 0.17, 160, sgn), curtainMat);
      m.position.set(sgn * (OPEN + CW / 2 - 0.1), C.sidePositions[0][1] + 0.1 + LIFT / 2, C.sidePositions[0][2] + 0.1);
      portal.add(m);
    }
    // valance with scalloped hem
    {
      const VW = 2 * (OPEN + PIER_W) + 0.6, VH = 1.0;
      const g = new THREE.PlaneGeometry(VW, VH, 240, 32);
      const pos = g.attributes.position;
      const colors = new Float32Array(pos.count * 3);
      for (let i = 0; i < pos.count; i++) {
        const u = pos.getX(i) / VW + 0.5, v = pos.getY(i) / VH + 0.5;
        const swag = Math.sin(u * PI * 5) ** 2;
        const s = Math.sin(PI * (v * 3.5 + swag * 1.6));
        pos.setZ(i, s * 0.16);
        pos.setY(i, pos.getY(i) - (1 - v) * 0.48 * swag);
        const sh = 0.45 + 0.55 * (0.5 + 0.5 * s);
        colors[i * 3] = colors[i * 3 + 1] = colors[i * 3 + 2] = sh;
      }
      g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      g.computeVertexNormals();
      const m = new THREE.Mesh(g, curtainMat);
      m.position.set(0, 6.25 + LIFT, C.valancePosition[2] + 0.25); portal.add(m);
      const edge = Array.from({length: 241}, (_, i) =>
        new THREE.Vector3().fromBufferAttribute(pos, 32 * 241 + i).add(m.position));
      const hem = new THREE.CatmullRomCurve3(edge);
      portal.add(new THREE.Mesh(new THREE.TubeGeometry(hem, 240, .028, 8, false), trim));
      const fringe = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 8, 8), trim, 145);
      const tassel = new THREE.Object3D();
      for (let i = 0; i < fringe.count; i++) {
        tassel.position.copy(hem.getPoint(i / (fringe.count - 1)));
        tassel.position.y -= .072;
        tassel.scale.set(.017, .082, .017);
        tassel.updateMatrix();
        fringe.setMatrixAt(i, tassel.matrix);
      }
      portal.add(fringe);
    }

    // footlights: slim glowing strip behind a dark hooded lip at the stage edge
    {
      const F = N.footlights;
      const len = 11.5, cx = 1.05, z = F.firstPosition[2] + 0.05;
      const hood = new THREE.Mesh(new THREE.BoxGeometry(len, 0.12, 0.06), new THREE.MeshStandardMaterial({ color: '#151515', roughness: 0.5, metalness: 0.4 }));
      hood.position.set(cx, -0.42, z + 0.07);
      const strip = new THREE.Mesh(new THREE.BoxGeometry(len, 0.03, 0.05), new THREE.MeshStandardMaterial({ color: F.color, emissive: F.color, emissiveIntensity: 2.4 }));
      palette(strip.material.emissive, '#ffb467', F.color);
      strip.position.set(cx, -0.355, z);
      stageSet.add(hood, strip);
    }
  }

  // ---- volumetric beam + dust (noir)
  const beamGroup = new THREE.Group();
  scene.add(beamGroup);
  const beamU = { uOpacity: { value: 0 }, uColor: { value: new THREE.Color(N.beam.color) } };
  const beamLen = N.beam.length;
  const noirKey = N.lights.key;
  const beamRadius = Math.tan(noirKey.angle) * beamLen;
  {
    const g = new THREE.ConeGeometry(beamRadius, beamLen, N.beam.segments, 1, true);
    g.translate(0, -beamLen / 2, 0); // apex at origin, base at y=-len
    g.rotateX(-PI / 2);              // axis -> +Z (Object3D.lookAt aims +Z at target)
    const mat = new THREE.ShaderMaterial({
      uniforms: beamU, transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
      vertexShader: `varying vec3 vN; varying vec3 vV; varying float vH;
        void main(){ vN = normalize(normalMatrix*normal); vec4 mv = modelViewMatrix*vec4(position,1.0);
          vV = normalize(-mv.xyz); vH = uv.y; gl_Position = projectionMatrix*mv; }`,
      fragmentShader: `uniform float uOpacity; uniform vec3 uColor; varying vec3 vN; varying vec3 vV; varying float vH;
        void main(){ float f = pow(abs(dot(normalize(vN), normalize(vV))), 1.6);
          float a = f * (0.25 + 0.75*vH) * smoothstep(0.0, 0.18, 1.0 - vH) * uOpacity;
          gl_FragColor = vec4(uColor*a, a); }`,
    });
    const cone = new THREE.Mesh(g, mat);
    cone.frustumCulled = false;
    cone.renderOrder = 2;
    beamGroup.add(cone);
  }
  const D = N.dust;
  const dustSeeds = Array.from({ length: D.count }, () => ({
    u: 0.1 + Math.random() * 0.9, th: Math.random() * PI * 2, r: Math.sqrt(Math.random()) * 0.92, ph: Math.random() * 10, sp: 0.5 + Math.random(),
  }));
  const dustGeo = new THREE.BufferGeometry();
  dustGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(D.count * 3), 3));
  const dustMat = new THREE.PointsMaterial({ color: D.color, size: D.size * 5, transparent: true, opacity: 0, depthWrite: false, sizeAttenuation: true, blending: THREE.AdditiveBlending });
  const dust = new THREE.Points(dustGeo, dustMat);
  dust.frustumCulled = false;
  beamGroup.add(dust);

  // ---- noir film overlay (grain + vignette), DOM only, behind the HUD
  const overlay = document.createElement('div');
  overlay.style.cssText = 'position:absolute;inset:0;pointer-events:none;opacity:0;visibility:hidden;transition:opacity .8s ease;z-index:0;overflow:hidden;';
  const vig = document.createElement('div');
  vig.style.cssText = `position:absolute;inset:0;background:radial-gradient(ellipse farthest-corner at 50% 50%, rgba(0,0,0,0) ${N.vignetteStart * 100}%, rgba(0,0,0,${N.vignette}) 100%);`;
  const grain = document.createElement('canvas');
  grain.width = 480; grain.height = 270;
  grain.style.cssText = `position:absolute;inset:0;width:100%;height:100%;opacity:${Math.min(1, N.grain * 1.2)};mix-blend-mode:overlay;`;
  overlay.append(grain, vig);
  container.appendChild(overlay);
  const gctx = grain.getContext('2d')!;
  const gimg = gctx.createImageData(480, 270);
  let grainClock = 0;
  const drawGrain = () => {
    const d = gimg.data;
    for (let i = 0; i < d.length; i += 4) { const v = Math.random() * 255; d[i] = d[i + 1] = d[i + 2] = v; d[i + 3] = 255; }
    gctx.putImageData(gimg, 0, 0);
    grain.style.transform = `translate(${(Math.random() * 6 - 3) | 0}px,${(Math.random() * 6 - 3) | 0}px) scale(1.03)`;
  };
  drawGrain();

  // ---- pieces
  const pieceMap = new Map<Square, THREE.Group>();
  const detached = new Set<THREE.Object3D>();
  const piecesGroup = new THREE.Group();
  scene.add(piecesGroup);

  const squareToWorld = (sq: Square) => {
    const f = sq.charCodeAt(0) - 97, r = Number(sq[1]) - 1;
    return new THREE.Vector3(-3.5 + f, 0, 3.5 - r);
  };

  // ---- sculpted model pieces (Poly Haven chess_set, CC0), loaded lazily for style 'model'
  let modelTpl: Map<string, THREE.Object3D> | null = null;
  let modelLoading: Promise<boolean> | null = null;
  let useModel = false;
  const modelMats = new Set<THREE.Material>();
  const NAME_TYPE: Record<string, PieceType> = { pawn: 'p', rook: 'r', knight: 'n', bishop: 'b', queen: 'q', king: 'k' };
  function loadModels(): Promise<boolean> {
    if (modelTpl) return Promise.resolve(true);
    if (modelLoading) return modelLoading;
    modelLoading = new GLTFLoader().loadAsync('/models/chess_set_1k.gltf').then((gltf) => {
      const tpl = new Map<string, THREE.Object3D>();
      const heights = new Map<string, number>();
      gltf.scene.traverse((o) => {
        const m = /^piece_(pawn|rook|knight|bishop|queen|king)_(white|black)/.exec(o.name);
        if (!m) return;
        const type = NAME_TYPE[m[1]], color: 'w' | 'b' = m[2] === 'white' ? 'w' : 'b';
        const key = type + color;
        if (tpl.has(key)) return;
        const inner = o.clone(true);
        inner.position.set(0, 0, 0); inner.quaternion.identity(); inner.scale.set(1, 1, 1);
        inner.updateMatrixWorld(true);
        const box = new THREE.Box3().setFromObject(inner);
        const size = box.getSize(new THREE.Vector3());
        let want = heights.get(type);
        if (!want) {
          const gb = pieceGeometry(type, color).boundingBox ?? (pieceGeometry(type, color).computeBoundingBox(), pieceGeometry(type, color).boundingBox!);
          want = gb.max.y; heights.set(type, want);
        }
        const k = Math.min(want / size.y, 0.8 / Math.max(size.x, size.z));
        const wrap = new THREE.Group();
        inner.position.set(-(box.min.x + box.max.x) / 2 * k, -box.min.y * k, -(box.min.z + box.max.z) / 2 * k);
        inner.scale.setScalar(k);
        wrap.add(inner);
        wrap.traverse((c) => {
          const mesh = c as THREE.Mesh;
          if (!mesh.isMesh) return;
          mesh.castShadow = true; mesh.receiveShadow = true;
          for (const mat of ([] as THREE.Material[]).concat(mesh.material)) modelMats.add(mat);
        });
        tpl.set(key, wrap);
      });
      if (tpl.size < 12) throw new Error('chess model: only ' + tpl.size + ' piece templates');
      modelTpl = tpl;
      return true;
    }).catch((e) => { console.warn('[scene] model pieces failed to load; staying procedural', e); modelLoading = null; return false; });
    return modelLoading;
  }

  function visuals(lower: PieceType, color: 'w' | 'b'): THREE.Object3D[] {
    if (useModel && modelTpl) {
      const t = modelTpl.get(lower + color);
      if (t) {
        const c = t.clone(true);
        c.name = 'vis';
        if (lower === 'n') c.rotation.y = MODEL_KNIGHT_ROT[color];
        return [c];
      }
    }
    const out: THREE.Object3D[] = [];
    const mesh = new THREE.Mesh(pieceGeometry(lower, color), color === 'w' ? whiteMat : blackMat);
    mesh.castShadow = true; mesh.receiveShadow = true; mesh.name = 'vis';
    out.push(mesh);
    if (lower === 'b') {
      const slit = new THREE.Mesh(slitGeo, slitMat);
      slit.castShadow = false; slit.name = 'vis';
      out.push(slit);
    }
    return out;
  }
  function rebuildVisuals(): void {
    for (const g of [...pieceMap.values(), ...detached]) {
      const grp = g as THREE.Group;
      if (!grp.userData?.type) continue;
      for (const c of grp.children.filter((x) => x.name === 'vis')) grp.remove(c);
      for (const v of visuals(grp.userData.type, grp.userData.color)) grp.add(v);
    }
  }

  function makePiece(ch: string, sq: Square): THREE.Group {
    const lower = ch.toLowerCase() as PieceType;
    const color: 'w' | 'b' = ch === lower ? 'b' : 'w';
    const g = new THREE.Group();
    for (const v of visuals(lower, color)) g.add(v);
    g.userData = { type: lower, color, piece: ch, square: sq };
    g.position.copy(squareToWorld(sq));
    return g;
  }
  const slitGeo = slitGeometry();

  function setFen(fen: string): void {
    for (const p of pieceMap.values()) piecesGroup.remove(p);
    for (const p of detached) p.parent?.remove(p);
    pieceMap.clear();
    detached.clear();
    const rows = fen.trim().split(/\s+/)[0].split('/');
    rows.forEach((row, i) => {
      let f = 0;
      for (const ch of row) {
        if (/\d/.test(ch)) { f += Number(ch); continue; }
        const sq = ('abcdefgh'[f] + (8 - i)) as Square;
        const p = makePiece(ch, sq);
        piecesGroup.add(p);
        pieceMap.set(sq, p);
        f++;
      }
    });
  }

  // ---- resize
  function resize(): void {
    const w = container.clientWidth || window.innerWidth, h = container.clientHeight || window.innerHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / Math.max(1, h);
  }
  resize();
  const ro = new ResizeObserver(resize);
  ro.observe(container);

  // ---- loop
  const ticks: ((dt: number) => void)[] = [];
  const clock = new THREE.Clock();
  let time = 0;
  const tmp = new THREE.Vector3();
  const RIM_I = 1700;
  const matBlack = blackMat;
  // ---- piece style variations (material overlays; noir desaturates them) ----
  type PS = { w: string; b: string; wr: number; br: number; wm: number; bm: number; cc: number };
  const PIECE_STYLES: Record<string, PS | null> = {
    classic: null,
    marble: { w: '#f3f0ea', b: '#1c1e23', wr: 0.12, br: 0.1, wm: 0, bm: 0, cc: 1 },
    gold: { w: '#e2b84f', b: '#2a2a2e', wr: 0.26, br: 0.2, wm: 1, bm: 0.85, cc: 0.6 },
  };
  let pieceStyle: PS | null = null;
  let wantModel = false;
  const styleW = new THREE.Color(), styleB = new THREE.Color(), grey = new THREE.Color();
  const desat = (c: THREE.Color, k: number) => { const l = c.r * 0.299 + c.g * 0.587 + c.b * 0.114; grey.setRGB(l, l, l); return c.lerp(grey, k); };

  function applyParams(dt: number): void {
    const p = cur;
    renderer.toneMappingExposure = p.exposure;
    (scene.background as THREE.Color | null) ? (scene.background as THREE.Color).copy(p.bg) : (scene.background = p.bg.clone());
    const fog = scene.fog as THREE.Fog;
    fog.color.copy(p.fogColor); fog.near = p.fogNear; fog.far = p.fogFar;
    amb.color.copy(p.ambColor); amb.intensity = p.ambI;
    const flick = 1 + p.noir * 0.012 * Math.sin(time * 37) * Math.sin(time * 11.3);
    key.color.copy(p.keyColor); key.intensity = p.keyI * flick;
    key.position.copy(p.keyPos); key.target.position.copy(p.keyTarget);
    key.target.updateMatrixWorld();
    key.angle = p.angle; key.penumbra = p.penumbra; key.distance = p.distance;
    scene.environmentIntensity = p.env;
    lightMat.color.copy(p.tileLight); darkMat.color.copy(p.tileDark);
    frameMat.color.copy(p.frame); tableMat.color.copy(p.table);
    whiteMat.color.copy(p.white); matBlack.color.copy(p.black);
    whiteMat.roughness = matBlack.roughness = p.rough;
    whiteMat.metalness = matBlack.metalness = p.metal;
    if (useModel) {
      const dim = 1 - 0.5 * p.noir;
      for (const m of modelMats) (m as THREE.MeshStandardMaterial).color?.setScalar(dim);
    }
    if (pieceStyle) {
      const st = pieceStyle;
      whiteMat.color.copy(desat(styleW.set(st.w), p.noir)); matBlack.color.copy(desat(styleB.set(st.b), p.noir));
      whiteMat.roughness = st.wr; matBlack.roughness = st.br;
      whiteMat.metalness = st.wm; matBlack.metalness = st.bm;
      whiteMat.clearcoat = matBlack.clearcoat = st.cc;
    } else { whiteMat.clearcoat = matBlack.clearcoat = 0.35; }
    labelMats[0].color.copy(p.tileLight); // labels sitting on dark tiles use the light tile colour
    labelMats[1].color.copy(p.tileDark);
    for (const entry of palettes) entry.target.lerpColors(entry.theatre, entry.noir, p.noir);
    // beam follows the key axis
    beamGroup.position.copy(p.keyPos);
    beamGroup.lookAt(p.keyTarget);
    const nm = Math.max(0, (p.noir - 0.4) / 0.6);
    beamU.uOpacity.value = N.beam.opacity * (4 + 5 * p.noir); // shader attenuates; scale so opacity ~ visible strength
    dustMat.opacity = D.opacity * nm;
    beamU.uColor.value.copy(p.keyColor);
    for (const r of rims) r.intensity = RIM_I * (.55 + .45 * p.noir);
    accent.intensity = 160 + 100 * p.noir;
    if (nm > 0.01) {
      const pos = dustGeo.attributes.position as THREE.BufferAttribute;
      const tanA = Math.tan(noirKey.angle);
      for (let i = 0; i < dustSeeds.length; i++) {
        const s = dustSeeds[i];
        s.th += dt * D.driftSpeed * s.sp;
        const u = s.u + Math.sin(time * D.driftSpeed * s.sp + s.ph) * 0.06;
        const len = u * beamLen, rad = s.r * len * tanA;
        // beam-local: axis +Z
        pos.setXYZ(i, Math.cos(s.th) * rad, Math.sin(s.th) * rad, len);
      }
      pos.needsUpdate = true;
    }
    // overlay
    const wantOverlay = tgt.noir > 0.5;
    overlay.style.visibility = wantOverlay || p.noir > 0.02 ? 'visible' : 'hidden';
    overlay.style.opacity = wantOverlay ? '1' : '0';
  }

  // ---- user camera ----
  const sph = new THREE.Spherical();
  const user = { yaw: 0, pitch: 0, zoom: 1 };
  const userT = { yaw: 0, pitch: 0, zoom: 1 };
  const VIEWS: Record<string, { yaw: number; pitch: number; zoom: number }> = {
    gallery: { yaw: 0, pitch: 0, zoom: 1 },
    closeup: { yaw: 0.12, pitch: -0.18, zoom: 0.62 },
    overhead: { yaw: 0, pitch: 0.75, zoom: 0.95 },
    robot: { yaw: -0.55, pitch: -0.12, zoom: 0.7 },
  };
  const el = renderer.domElement;
  let drag: { x: number; y: number } | null = null;
  el.style.touchAction = 'none';
  el.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY }; el.setPointerCapture(e.pointerId); el.style.cursor = 'grabbing'; });
  el.addEventListener('pointermove', (e) => {
    if (!drag) return;
    userT.yaw = THREE.MathUtils.clamp(userT.yaw - (e.clientX - drag.x) * 0.005, -1.4, 1.4);
    userT.pitch = THREE.MathUtils.clamp(userT.pitch + (e.clientY - drag.y) * 0.004, -0.5, 0.9);
    drag = { x: e.clientX, y: e.clientY };
  });
  const endDrag = () => { drag = null; el.style.cursor = 'grab'; };
  el.addEventListener('pointerup', endDrag); el.addEventListener('pointercancel', endDrag);
  el.style.cursor = 'grab';
  el.addEventListener('wheel', (e) => { e.preventDefault(); userT.zoom = THREE.MathUtils.clamp(userT.zoom * Math.exp(e.deltaY * 0.001), 0.45, 1.3); }, { passive: false });
  function setView(name: string) { const v = VIEWS[name]; if (v) Object.assign(userT, v); }

  function frame(): void {
    requestAnimationFrame(frame);
    const dt = Math.min(clock.getDelta(), 0.1);
    time += dt;
    lerpParams(cur, tgt, 1 - Math.exp(-dt * 4.5));
    applyParams(dt);

    // camera: eased pose + idle sway (yaw around the look-at point)
    const yaw = THREE.MathUtils.degToRad(cur.swayDeg) * Math.sin((time / Math.max(1, cur.swayPeriod)) * PI * 2);
    // user camera (drag to orbit, wheel to zoom, presets) eased on top of the designed shot
    const ue = 1 - Math.exp(-dt * 5);
    user.yaw += (userT.yaw - user.yaw) * ue; user.pitch += (userT.pitch - user.pitch) * ue; user.zoom += (userT.zoom - user.zoom) * ue;
    sph.setFromVector3(tmp.copy(cur.camPos).sub(cur.camTarget));
    sph.theta += yaw + user.yaw;
    sph.phi = THREE.MathUtils.clamp(sph.phi - user.pitch, 0.08, 1.42);
    sph.radius *= user.zoom;
    tmp.setFromSpherical(sph);
    camera.position.copy(cur.camTarget).add(tmp);
    camera.position.y += Math.sin(time * 0.4) * 0.04;
    camera.lookAt(cur.camTarget);
    // keep the framing on narrow windows: widen vertical fov below the design aspect
    const k = Math.max(1, 1.7 / camera.aspect);
    camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(cur.fov) / 2) * k));
    camera.updateProjectionMatrix();

    if (overlay.style.visibility === 'visible' && (grainClock += dt) > 0.07) { grainClock = 0; drawGrain(); }
    for (const fn of ticks) fn(dt);
    renderer.render(scene, camera);
  }

  // initial state
  applyParams(0);
  camera.position.copy(cur.camPos);
  camera.lookAt(cur.camTarget);
  requestAnimationFrame(frame);

  return {
    scene,
    camera,
    setFen,
    pieceAt: (sq) => pieceMap.get(sq) ?? null,
    squareToWorld,
    movePieceRecord(from, to) {
      const p = pieceMap.get(from);
      if (!p) return;
      pieceMap.delete(from);
      pieceMap.set(to, p);
      p.userData.square = to;
    },
    removePiece(sq) {
      const p = pieceMap.get(sq);
      if (!p) return null;
      pieceMap.delete(sq);
      detached.add(p);
      return p;
    },
    setMode(m) {
      if (m === mode) return;
      mode = m;
      tgt = paramsFor(m);
      if (time === 0) lerpParams(cur, tgt, 1); // before the first frame: snap instead of easing
      const s = LOOK[m].lights.key.shadow;
      key.shadow.radius = s.radius;
    },
    onTick(fn) { ticks.push(fn); },
    setView,
    setPieceStyle(name: string) {
      pieceStyle = PIECE_STYLES[name] ?? null;
      wantModel = name === 'model';
      if (!wantModel) { if (useModel) { useModel = false; rebuildVisuals(); } return; }
      void loadModels().then((ok) => { if (ok && wantModel && !useModel) { useModel = true; rebuildVisuals(); } });
    },
  } as SceneApi;
}
