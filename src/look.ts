// World units are board squares. The board top is Y=0 and White sits at +Z.
type XYZ = [number, number, number];
type Profile = [radius: number, height: number][];
type Outline = [forward: number, height: number][];

const camera = {
  /** Vertical field of view in degrees. */
  fov: 44,
  /** World-space eye. */
  position: [0.95, 9.3, 12.2] as XYZ,
  /** World-space look-at point. */
  target: [0, 0.94, 0.12] as XYZ,
  /** Peak yaw applied around the target, in degrees. */
  swayDeg: 0.75,
  /** Seconds per idle yaw cycle. */
  swayPeriod: 15,
};
const board = {
  /** Classic light and dark tile colors. */
  light: '#ebecd0',
  dark: '#779556',
  /** Wood frame color and width outside the tiles. */
  frame: '#3b2a1e',
  frameWidth: 0.26,
  /** Board slab depth below Y=0. */
  depth: 0.23,
  /** Classic tabletop color, center and dimensions (X, Y, Z). */
  table: '#30251f',
  tablePosition: [0, -0.41, 0] as XYZ,
  tableSize: [12, 0.36, 10.2] as XYZ,
};
const pieces = {
  /** Classic White and Black piece colors. */
  white: '#f0e6d2',
  black: '#5a3a22',
  /** Standard material roughness and metalness. */
  roughness: 0.44,
  metalness: 0.02,
  /** Radial segments passed to LatheGeometry. */
  latheSegments: 48,
  /** Lathe points in [radius, height] order, from bottom to top. */
  profiles: {
    /** Round head over a narrow neck. */
    pawn: [[0,0],[.27,0],[.32,.045],[.32,.085],[.28,.118],[.22,.142],[.16,.17],[.13,.24],[.11,.32],[.16,.34],[.16,.38],[.115,.397],[.133,.428],[.126,.48],[.096,.53],[.05,.553],[0,.56]] as Profile,
    /** Flat turret with a recessed top; battlements are separate. */
    rook: [[0,0],[.31,0],[.36,.043],[.36,.09],[.31,.13],[.25,.155],[.215,.20],[.194,.46],[.22,.49],[.275,.52],[.275,.62],[.218,.62],[.218,.566],[0,.566]] as Profile,
    /** Pedestal under the extruded horse. */
    knight: [[0,0],[.31,0],[.36,.045],[.36,.09],[.30,.132],[.245,.155],[.21,.19],[.20,.265],[0,.265]] as Profile,
    /** Pointed mitre above a collar. */
    bishop: [[0,0],[.3,0],[.35,.045],[.35,.09],[.30,.125],[.23,.154],[.165,.21],[.12,.41],[.125,.47],[.205,.49],[.205,.53],[.13,.55],[.17,.61],[.155,.67],[.11,.727],[.048,.786],[0,.805]] as Profile,
    /** Flared coronet with a central finial. */
    queen: [[0,0],[.33,0],[.38,.049],[.38,.095],[.32,.132],[.245,.163],[.18,.22],[.125,.50],[.16,.58],[.218,.602],[.218,.637],[.161,.66],[.244,.78],[.209,.798],[.143,.766],[.078,.771],[.064,.821],[.085,.848],[.078,.889],[.041,.92],[0,.926]] as Profile,
    /** Rounded crown under the cross. */
    king: [[0,0],[.35,0],[.40,.052],[.40,.098],[.34,.135],[.26,.169],[.19,.235],[.135,.52],[.172,.60],[.23,.625],[.23,.67],[.16,.69],[.21,.74],[.193,.79],[.125,.832],[.068,.85],[0,.85]] as Profile,
  },
  /** Shape points in [forward, height]. Close the path, extrude, then center its depth. */
  knightShape: [[-.171,.24],[.161,.24],[.173,.351],[.109,.428],[.082,.51],[.149,.486],[.261,.50],[.326,.56],[.292,.609],[.191,.651],[.088,.736],[.042,.787],[.004,.838],[-.054,.752],[-.112,.805],[-.147,.704],[-.219,.649],[-.254,.563],[-.25,.446],[-.216,.331]] as Outline,
  /** Extrude settings. Shape +X maps to world -Z for White and +Z for Black. */
  knightExtrude: { depth: 0.21, bevelEnabled: true, bevelSize: 0.016, bevelThickness: 0.016, bevelSegments: 2, steps: 1 },
  /** Box sizes and Y centers for a cross facing the White side. */
  kingCross: { stemSize: [0.072, 0.174, 0.076] as XYZ, stemY: 0.916, barSize: [0.195, 0.055, 0.076] as XYZ, barY: 0.954 },
  /** Paint a raised dark slash on the near mitre face using these surface endpoints. */
  bishopSlit: { start: [-0.056, 0.677, 0.147] as XYZ, end: [0.038, 0.752, 0.083] as XYZ, width: 0.026, color: '#252525' },
  /** Small finials spaced evenly around the queen's coronet. */
  queenCrown: { count: 8, ringRadius: 0.212, centerY: 0.804, beadRadius: 0.032 },
  /** Blocks spaced evenly around the rook turret with local +Z pointing outward. */
  rookBattlements: { count: 6, ringRadius: 0.245, centerY: 0.636, size: [0.092, 0.068, 0.064] as XYZ },
};

/** Shadow map dimensions, camera range and bias in Three.js units. */
const shadows = { mapSize: 2048, near: 0.5, far: 28, bias: -0.00025, normalBias: 0.022, radius: 2 };

/** Scene settings. Mode-level camera, board and pieces take precedence over classic defaults. */
export const LOOK = {
  /** Backwards-compatible classic camera. */
  camera,
  /** Backwards-compatible classic board. */
  board,
  /** Backwards-compatible classic materials and shared geometry. */
  pieces,
  classic: {
    /** Clear color and linear fog settings. */
    bg: '#1b1d22',
    fog: { color: '#1b1d22', near: 19, far: 44 },
    /** Renderer tone mapping and exposure. */
    toneMapping: 'ACESFilmic',
    exposure: 1.12,
    /** Classic framing and materials. */
    camera,
    board,
    pieces,
    /** Numeric aliases for existing consumers. */
    ambient: 0.44,
    spot: 100,
    /** Ambient fill and warm inverse-square spotlight. Angle is a half-angle in radians. */
    lights: {
      fill: { type: 'ambient', color: '#dce6ff', intensity: 0.44 },
      key: { type: 'spot', color: '#ffe0b0', intensity: 100, position: [-3.2, 10.5, 3.6] as XYZ, target: [0, 0, 0] as XYZ, angle: 0.57, penumbra: 0.53, distance: 28, decay: 2, castShadow: true, shadow: shadows },
    },
    /** Screen-overlay grain opacity and vignette edge opacity. */
    grain: 0,
    vignette: 0,
  },
  noir: {
    /** Clear color and linear fog settings. */
    bg: '#090909',
    fog: { color: '#090909', near: 23, far: 38 },
    /** Renderer tone mapping and exposure. */
    toneMapping: 'ACESFilmic',
    exposure: 1.0,
    /** Lower and farther box-seat shot, keeping White and the robot in frame. */
    camera: { ...camera, position: [0.95, 9.3, 12.2] as XYZ, target: [0, 0.94, 0.12] as XYZ, fov: 44, swayDeg: 0.55, swayPeriod: 19 },
    /** Monochrome tile, frame and table overrides. */
    board: { ...board, light: '#d6d6d6', dark: '#626262', frame: '#303030', table: '#222222' },
    /** Ivory and ebony material overrides with shared geometry. */
    pieces: { ...pieces, white: '#efefef', black: '#282828', roughness: 0.34, metalness: 0.06 },
    /** Numeric aliases for existing consumers. */
    ambient: 0.06,
    spot: 230,
    /** Curtain color alias for existing consumers. */
    curtain: '#303030',
    /** Restrained neutral fill and one hard key. */
    lights: {
      fill: { type: 'ambient', color: '#ffffff', intensity: 0.06 },
      key: { type: 'spot', color: '#ffffff', intensity: 230, position: [-3.4, 10, 2.4] as XYZ, target: [0, 0, 0] as XYZ, angle: 0.45, penumbra: 0.16, distance: 28, decay: 2, castShadow: true, shadow: { ...shadows, radius: 1 } },
    },
    /** Beam shell follows the key axis and half-angle. Truncate just before the board. */
    beam: { color: '#e8e8e8', opacity: 0.12, length: 10.68, segments: 48 },
    /** Board, table and robot sit on this stage deck. */
    stage: { color: '#262626', position: [0, -0.75, -0.15] as XYZ, size: [17, 0.32, 13.4] as XYZ },
    /** Portal boxes. Opening spans X ±5.65, from the deck to Y=6.65. */
    proscenium: {
      color: '#414141',
      /** Left/right pier centers and shared dimensions. */
      pierPositions: [[-6.04, 3.03, 5.05], [6.04, 3.03, 5.05]] as XYZ[],
      pierSize: [0.78, 7.24, 0.53] as XYZ,
      /** Lintel center and dimensions. */
      lintelPosition: [0, 7.02, 5.05] as XYZ,
      lintelSize: [12.86, 0.74, 0.53] as XYZ,
    },
    /** Corrugate vertical curtain panels along X with sinusoidal Z folds. */
    curtains: {
      color: '#303030',
      /** Panel centers and width/height in world units. */
      sidePositions: [[-6.52, 2.93, 5.39], [6.52, 2.93, 5.39]] as XYZ[],
      sideWidth: 1.86,
      sideHeight: 7.04,
      /** Number of folds per panel and peak Z deviation. */
      folds: 9,
      foldDepth: 0.145,
      /** Valance center, width and hanging depth. */
      valancePosition: [0, 6.88, 5.40] as XYZ,
      valanceWidth: 12.95,
      valanceHeight: 0.62,
    },
    /** Emissive footlights along the stage lip. Spacing is center to center. */
    footlights: { count: 9, firstPosition: [-5.2, -0.33, 5.72] as XYZ, spacing: 1.3, radius: 0.083, color: '#eeeeee', emissiveIntensity: 2.0 },
    /** Optional slow drifting particles, restricted to the beam volume. */
    dust: { count: 32, color: '#dddddd', opacity: 0.20, size: 0.021, driftSpeed: 0.07 },
    /** Screen-overlay opacity, with the vignette fading in outside its inner radius. */
    grain: 0.055,
    vignette: 0.51,
    vignetteStart: 0.54,
  },
};
