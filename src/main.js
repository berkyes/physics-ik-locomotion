import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { createPanel } from './panel.js';
import { Rig } from './ik.js';
import { Walker, W } from './walker.js';
import RAPIER from '@dimforge/rapier3d-compat';
import { K, LV, GROUP, buildLevel, Items, ITEMS, BodyColliders } from './level.js';
import { devTexture, faceUV } from './devtex.js';
import { createJoystick } from './joystick.js';

const params = new URLSearchParams(location.search);
const THUMB = params.has('thumb'); // ?thumb: the portfolio-thumbnail layout (see the end of this file)
const THUMB_SHIFT = +(params.get('thumbshift') || 0.345); // (how far right the scene is moved, as a share of the width)

// ------------------------------------------------------------------ tunables
// quality (shadows only): 'low' = 1024 px plain-PCF shadows, on every device (the user's choice; the panel switch is
// gone); 'high' = 2048 px soft shadows, only with ?quality=high. Phones also render at a lower pixel density (isPhone).
const isPhone = matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 820;
const Q = { level: params.get('quality') === 'high' ? 'high' : 'low' };
// sun position relative to the character (Cloth_Sim's SUN_OFFSET) + environment strength
const L = { x: 2.5, y: 5, z: 3.5, intensity: 5, hemi: 1.25, envIntensity: 0.63 };
// the board: where it is held and how it is driven. It is a physics body pushed toward its target with a limited
// force, so a pile of items it cannot move holds it back (and the character with it).
const BD = {
  grip: 0.16,      // m, where the hands hold the board: along its face from the centre (+ = toward the top)
  tilt: 32.6,      // ° the top leans back over the character (32.6°: the face is square to the slope of the stairs)
  size: 1,         // board height x its normal height (1 = 1.73 m)
  gap: 0.03,       // m, the board's lowest corners stay this far above the line through the step noses
  gripZ: 0.22,     // m, each hand from the board's centre line
  maxSpeed: 1.6,   // m/s the board's speed with the stick fully over
  accel: 6,        // m/s², how quickly the drag changes the board's speed (it is heavy)
  force: 4500,     // N, the most the drag can push or pull the board with
  mass: 40,        // kg
};
// view / playback
const V = { auto: 'off', autoRange: 1.2, autoPeriod: 8, timeScale: 1, targets: 'on', skeleton: 'off', frontWall: 'on', follow: true };
const FACING = Math.PI / 2; // the character faces +X: dragging left / right on screen pushes and pulls the board

// asset paths (the single-file build swaps this for the embedded data)
const asset = (f) => f;

// ------------------------------------------------------------------ renderer / scene (same setup as Cloth_Sim)
// MSAA: off on phones (it costs a phone's GPU much), on elsewhere; ?aa=1 / ?aa=0 forces it
const MSAA = params.has('aa') ? params.get('aa') !== '0' : !isPhone;
const renderer = new THREE.WebGLRenderer({ antialias: MSAA, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, isPhone ? 1.25 : 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
document.body.appendChild(renderer.domElement);

const BG = 0x1b1e2b;
const scene = new THREE.Scene();
scene.background = new THREE.Color(BG);
scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = L.envIntensity;
const hemi = new THREE.HemisphereLight(0xdfe6ff, 0x2a2d3a, L.hemi);
scene.add(hemi);
const sun = new THREE.DirectionalLight(0xffffff, L.intensity);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
// shadow box around the character and the board (it moves with them, see placeSun)
Object.assign(sun.shadow.camera, { left: -3.5, right: 3.5, top: 3.5, bottom: -2, near: 0.5, far: 20 });
sun.shadow.bias = -0.0003;
sun.shadow.normalBias = 0.02;
scene.add(sun, sun.target);
function placeSun(x, y = 0) {
  sun.target.position.set(x + 0.8, y + 0.8, 0.4);
  sun.position.set(L.x, L.y, L.z).add(sun.target.position);
}
function applyLight() {
  sun.intensity = L.intensity;
  hemi.intensity = L.hemi;
  scene.environmentIntensity = L.envIntensity;
}
applyLight();

const camera = new THREE.PerspectiveCamera(35, 1, 0.05, 50);
const orbit = new OrbitControls(camera, renderer.domElement);
orbit.enableDamping = true;
orbit.dampingFactor = 0.1;
orbit.minDistance = 0.5;
orbit.maxDistance = 16;
orbit.maxPolarAngle = Math.PI * 0.495;
// the view the scene opens with: the camera's offset from the point it looks at (which follows the character)
// (the "save view" button is gone, and so is any view it stored in this browser: CAM_DEFAULT always applies)
const CAM_DEFAULT = [-1, 0.37, 6.27];
try { localStorage.removeItem('ik-bones-view'); } catch { /* no storage */ }
const CAM_OFFSET = new THREE.Vector3(...CAM_DEFAULT);
orbit.target.set(LV.startX + 0.6, 1.0, LV.boardZ); // (moved onto the character after the warm-up: snapView)
camera.position.copy(orbit.target).add(CAM_OFFSET);
orbit.update();

const hud = document.getElementById('hud');

// ------------------------------------------------------------------ assets
const gltfLoader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
const [charGltf, blockGltf, mapGltf] = await Promise.all([
  gltfLoader.loadAsync(asset('assets/character.glb')),
  gltfLoader.loadAsync(asset('assets/block.glb')),
  gltfLoader.loadAsync(asset('assets/map.glb')),
  RAPIER.init(),
]);
// (the "loading…" note stays up through the warm-up below: the scene opens with the pile already down)

// ------------------------------------------------------------------ physics + the level (stairs, room, shaft)
const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
const level = buildLevel(mapGltf, world, scene, renderer);
level.showFront(V.frontWall === 'on');
const items = new Items(world, scene, renderer, { lowPoly: isPhone }); // (phones: lighter ball meshes)
const _gr = { y: 0, n: new THREE.Vector3() };
const groundY = (x, z, yFrom) => level.ground(x, z, yFrom, _gr).y;

// ------------------------------------------------------------------ character (Cloth_Sim's Y Bot, no clips)
const charRoot = new THREE.Group();
charRoot.add(charGltf.scene);
scene.add(charRoot);
let skinned = null;
charGltf.scene.traverse((o) => {
  if (o.isSkinnedMesh) { o.castShadow = o.receiveShadow = true; o.frustumCulled = false; skinned ??= o; }
});
const rig = new Rig(charRoot, skinned.skeleton.bones); // records the T-pose while the root is still at the origin
const walker = new Walker(rig, FACING, level.ground);
walker.minAlong = LV.minFootX; // behind this the stairs end in a pit (the spikes)
walker.maxAlong = LV.shaft[0] - 0.25; // and no foot goes past the top of the stairs, into the shaft the objects fall down
const bodyCols = new BodyColliders(world, rig);
const skelHelper = new THREE.SkeletonHelper(charGltf.scene);
skelHelper.visible = V.skeleton === 'on';
scene.add(skelHelper);

// ------------------------------------------------------------------ the board (block.glb)
// `board` (unscaled: its matrix maps metres) holds the block model, scaled by the level scale and BD.size in height
const board = new THREE.Group();
board.add(blockGltf.scene);
scene.add(board);
blockGltf.scene.scale.setScalar(K);
// the plank wears a development grid too (lighter than the room, so it reads as the thing to drag). In the game, like
// the balls: the panel layout as a checkerboard of one colour (BOARD.color), its own line colour (game and thumbnail).
const BOARD = { color: '#545c80',  // (the original grid's main tone)
  lineColor: '#3c4262' };          // its gap lines (the original grid's line colour)
const boardMat = new THREE.MeshStandardMaterial({ roughness: 0.85, metalness: 0,
  map: devTexture('panelGrid', { fill: new THREE.Color(BOARD.color).getHex(), lineColor: new THREE.Color(BOARD.lineColor).getHex(), renderer }) });
blockGltf.scene.traverse((o) => { if (o.isMesh) { o.castShadow = o.receiveShadow = true; faceUV(o, 0.86, 4); o.material = boardMat; } });
const boardSize0 = new THREE.Box3().setFromObject(blockGltf.scene).getSize(new THREE.Vector3()); // x = thickness
const halfThick = boardSize0.x / 2, halfD = boardSize0.z / 2;
let halfH = boardSize0.y / 2;
// how far the board can go: not into the gate on the right, not so far left that the character walks onto the spikes
const SUB = 1 / 120; // simulation substep (physics and walker)
const BX = {
  min: LV.minBodyX + 0.43, // (the body stands about 0.43 m behind the board's centre)
  // the board's lower corner (the right-most point when tilted) stops before the gate
  // and the board stays under the stair ceiling: past it (under the open shaft) items roll over its top
  get max() { const a = THREE.MathUtils.degToRad(BD.tilt); return Math.min(LV.shaft[0] - 0.05, LV.gateX - halfThick * Math.cos(a) - halfH * Math.abs(Math.sin(a)) - 0.02); },
};
// board state: x is the physics body's, target is where the drag wants it; y follows the floor (see boardHeight)
const BS = { x: 0, target: 0, vel: 0, vy: 0, y: 0, lo: -Infinity, hi: Infinity, want: 0, push: 0, ext: 0 };
const boardBody = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic()
  .lockRotations().setGravityScale(0).enabledTranslations(true, false, false).setCcdEnabled(true));
let boardCol = null;
const SKIRT = 0.5;
function setBoardSize() {
  halfH = (boardSize0.y / 2) * BD.size;
  blockGltf.scene.scale.set(K, K * BD.size, K);
  if (boardCol) world.removeCollider(boardCol, true);
  // (the collider reaches SKIRT below the visible bottom edge: riding on the step noses, the board leaves a gap
  // over the inner corner of every step, and items must not slip through it; it only touches items)
  boardCol = world.createCollider(RAPIER.ColliderDesc.cuboid(halfThick, halfH + SKIRT / 2, halfD).setTranslation(0, -SKIRT / 2, 0)
    .setMass(BD.mass).setFriction(0).setFrictionCombineRule(RAPIER.CoefficientCombineRule.Min)
    .setCollisionGroups(GROUP.BOARD), boardBody);
}
setBoardSize();
// The board's height: as low as it goes with its lowest corners still BD.gap above the steps under them (it slides
// along just above the stairs; tilted, its bottom edge is toward the items, its top over the character).
// The board slides up and down the stairs like a plank resting on the step noses: its lowest corners stay BD.gap
// above the straight line through them (walker.env: the floor's smooth upper line along the travel axis, which is
// world X here). So it never hops over a riser, and neither do the hands on it.
function boardHeight(x = BS.x) {
  const a = THREE.MathUtils.degToRad(BD.tilt), c = Math.cos(a), sn = Math.sin(a);
  let y = -Infinity;
  for (const [lx, ly] of [[-halfThick, -halfH], [halfThick, -halfH], [0, -halfH]]) {
    // the corner relative to the centre, rotated by the tilt: (lx c - ly sn, lx sn + ly c)
    y = Math.max(y, walker.env(x + lx * c - ly * sn) + BD.gap - (lx * sn + ly * c));
  }
  return y;
}
const grip = {
  face: new THREE.Vector3(), grips: [new THREE.Vector3(), new THREE.Vector3()],
  normal: new THREE.Vector3(), up: new THREE.Vector3(), vel: new THREE.Vector3(), bob: 0, push: 0,
};
function placeBoard() {
  const a = THREE.MathUtils.degToRad(BD.tilt);
  board.position.set(BS.x, BS.y, LV.boardZ);
  board.rotation.set(0, 0, a); // positive tilt: the top leans back toward the character (-X)
  board.updateMatrixWorld(true);
  // the hands hold fixed spots on the near face (BD.grip along the face from the centre, BD.gripZ to each side)
  const ly = THREE.MathUtils.clamp(BD.grip, -halfH + 0.12, halfH - 0.12);
  // the character's left hand is on world -Z (it faces +X)
  grip.grips[0].set(-halfThick, ly, -BD.gripZ).applyMatrix4(board.matrixWorld);
  grip.grips[1].set(-halfThick, ly, BD.gripZ).applyMatrix4(board.matrixWorld);
  grip.face.set(-halfThick, ly, 0).applyMatrix4(board.matrixWorld);
  grip.normal.set(1, 0, 0).applyQuaternion(board.quaternion);
  grip.up.set(0, 1, 0).applyQuaternion(board.quaternion);
  grip.vel.set(BS.vel, BS.vy, 0);
  grip.push = BS.push;
}
// Start: the board starts at START_BOARD and is held there while the items fall (the warm-up near the loop); the
// character settles behind it, feet braced on two steps.
// (0.10: one stair step, 0.65 m, below 0.75. The tests keep the old start, 0.75: their scripted drags and recorded
// numbers are built around it)
const TESTING = ['selftest', 'trace', 'sheet'].some((k) => params.has(k));
const START_BOARD = LV.startX + 0.75 - (TESTING ? 0 : 0.65);
walker.place(new THREE.Vector3(START_BOARD - 0.75, 0.8, LV.boardZ)); // (the body 0.75 behind the board; y: where the floor ray starts)
BS.x = BS.target = START_BOARD;
BS.y = boardHeight();
boardBody.setTranslation({ x: BS.x, y: BS.y, z: LV.boardZ }, true);
placeBoard();
walker.simulate(1 / 60, grip);
walker.pose(grip);
items.drop(ITEMS.count);

// ------------------------------------------------------------------ the control: a 2D joystick (joystick.js)
// The knob's sideways deflection is the board's speed: full left / right = BD.maxSpeed that way (the board still
// only goes as fast as the character can follow). The arrow on the side it is being moved to lights up. Before
// the first use a hand (#tutor) shows the gesture on the knob.
// The tutorial comes back whenever the stick has been left alone for TUTOR_IDLE seconds.
const HV = { used: false, tutT: 0, idle: 0, was: false, cmd: 0 };
const DEAD = 0.14;    // the knob's dead zone around the middle
const TUTOR_IDLE = 1.5; // s without input (the stick or the A / D keys) before the tutorial shows again
function firstUse() {
  HV.used = true;
  if (V.auto === 'on') setAuto('off');
}
const stick = createJoystick();
const tutor = document.getElementById('tutor');
const hint = document.getElementById('hint');
// keyboard: A / D (physical keys, so any layout) and the left / right arrows push the board left / right at full
// speed, like the stick held all the way over (the hint only mentions A / D). Not while typing in a field or with a
// modifier held (Ctrl+D etc. stay the browser's); the arrows also leave a focused panel slider alone.
const KEYS = { KeyA: false, KeyD: false, ArrowLeft: false, ArrowRight: false };
const keyField = (t, arrow) => t instanceof HTMLElement && (t.isContentEditable || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA' || (t.tagName === 'INPUT' && (arrow || t.type !== 'range')));
addEventListener('keydown', (e) => {
  if (!(e.code in KEYS) || e.ctrlKey || e.metaKey || e.altKey || keyField(e.target, e.code.startsWith('Arrow'))) return;
  KEYS[e.code] = true; e.preventDefault();
});
addEventListener('keyup', (e) => { if (e.code in KEYS) KEYS[e.code] = false; });
addEventListener('blur', () => { for (const k in KEYS) KEYS[k] = false; }); // (a key let go in another window)
// desktops (a mouse and, presumably, a keyboard) are told about the keys in the hint; phones and tablets are not
if (hint && matchMedia('(hover: hover) and (pointer: fine)').matches) hint.innerHTML = '◀ move the stick or press <kbd>A</kbd> / <kbd>D</kbd> ▶';
function updateControls(dt) {
  const kb = (KEYS.KeyD || KEYS.ArrowRight ? 1 : 0) - (KEYS.KeyA || KEYS.ArrowLeft ? 1 : 0); // (both ways held: they cancel)
  const input = stick.active || kb !== 0;
  HV.idle = input ? 0 : HV.idle + dt;
  // the stick: deflection past the dead zone -> speed. The board is asked to be a little ahead of where it is,
  // by as much as gives that speed (the drive turns distance into speed, 8 /s).
  let cmd = 0;
  if (input) {
    if (!HV.used) firstUse();
    const m = Math.abs(stick.x);
    // (the stick, while it is held, wins over the keys)
    cmd = !stick.active ? kb : m > DEAD ? Math.sign(stick.x) * (m - DEAD) / (1 - DEAD) : 0;
    // (in the dead zone the board is held where it stopped, not left to drift under the pile's weight)
    if (cmd) BS.target = THREE.MathUtils.clamp(BS.x + cmd * BD.maxSpeed * 0.15, BX.min, BX.max);
    else if (HV.cmd) BS.target = THREE.MathUtils.clamp(BS.x, BX.min, BX.max);
    HV.cmd = cmd; HV.was = true;
  } else if (HV.was) { HV.was = false; if (HV.cmd) BS.target = THREE.MathUtils.clamp(BS.x, BX.min, BX.max); HV.cmd = 0; } // let go: it stops
  // which arrow is lit
  // (before the first use, and again after TUTOR_IDLE s without input; its clock restarts each time, so the hand
  // always sets off from the middle of the ring)
  const showTutor = (!HV.used || HV.idle >= TUTOR_IDLE) && V.auto !== 'on';
  HV.tutT = showTutor ? HV.tutT + dt : 0;
  const ph = HV.tutT * 2.1;
  hint?.classList.toggle('gone', !showTutor);
  const dir = showTutor ? (Math.cos(ph) > 0 ? 1 : -1) : input ? Math.sign(cmd) : 0;
  stick.setDir(dir, !showTutor && dir !== 0);
  // tutorial: the knob slides left and right under a hand, until the first real use
  // keys: the knob slides over to the side being pressed (and lights up, as when it is held)
  stick.show = showTutor ? [0.85 * Math.sin(ph), 0] : kb && !stick.active ? [kb, 0] : null;
  stick.pressed = kb !== 0;
  stick.update(dt);
  if (tutor) {
    tutor.classList.toggle('gone', !showTutor);
    if (showTutor) { const [x, y] = stick.knobAt(); tutor.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`; }
  }
}

// ------------------------------------------------------------------ debug markers (IK targets)
const markers = new THREE.Group();
scene.add(markers);
const mk = (color, r) => {
  const m = new THREE.Mesh(new THREE.SphereGeometry(r, 12, 8), new THREE.MeshBasicMaterial({ color, depthTest: false, transparent: true, opacity: 0.85 }));
  m.renderOrder = 10; markers.add(m); return m;
};
const mGrip = [mk(0xffd34d, 0.018), mk(0xffd34d, 0.018)];
const mFoot = [mk(0xff7a3d, 0.022), mk(0xff7a3d, 0.022)];
const mHome = [mk(0x5aa9ff, 0.014), mk(0x5aa9ff, 0.014)];
const mBody = mk(0xffffff, 0.016);
function updateMarkers() {
  markers.visible = V.targets === 'on';
  if (!markers.visible) return;
  for (let i = 0; i < 2; i++) {
    mGrip[i].position.copy(walker.debug.grips[i]);
    mFoot[i].position.copy(walker.feet[i].pos);
    mHome[i].position.copy(walker.debug.homes[i]);
  }
  mBody.position.copy(walker.body.pos).setY(walker.gBody);
}

// ------------------------------------------------------------------ the board's drive
// board drive (before each physics step): the velocity it should have (toward the target, at most maxSpeed) is
// reached with at most BD.force; whatever the items push back with is the physics' business. Height and tilt are
// set directly (the body only moves along X).
const Z_AXIS = new THREE.Vector3(0, 0, 1), _bq = new THREE.Quaternion();
function driveBoard(dt) {
  if (V.auto === 'on') {
    autoT += dt;
    BS.target = THREE.MathUtils.clamp(autoCentre + V.autoRange * Math.sin((2 * Math.PI * autoT) / V.autoPeriod), BX.min, BX.max);
  }
  const p = boardBody.translation(), v = boardBody.linvel().x;
  // the speed the drag asks for; its own change of pace is gentle (the board is heavy)
  const raw = THREE.MathUtils.clamp((BS.target - p.x) * 8, -BD.maxSpeed, BD.maxSpeed);
  BS.want += THREE.MathUtils.clamp(raw - BS.want, -BD.accel * dt, BD.accel * dt);
  // The character carries the board: it stays between the nearest and the furthest the arms hold it at (BS.lo /
  // BS.hi, from the walker). Its speed closes in on the body's toward those limits, so it never hits them hard.
  const vb = walker.body.vel.x;
  const want = Math.max(Math.min(BS.want, vb + 10 * (BS.hi - p.x)), vb + 10 * (BS.lo - p.x));
  // what those limits took away: the character feels it and comes along (see the walker). The asked speed does not
  // run far ahead of what is allowed, so the board picks up gently when the limit lets go.
  BS.push = BS.want - want;
  BS.want = THREE.MathUtils.clamp(BS.want, want - 0.4, want + 0.4);
  // The push it takes to reach that speed: the board's own inertia plus whatever held it back a moment ago
  // (BS.ext: the pile's push on it, measured after each physics step). Without the second part a slow command
  // would only ever push weakly, and a heavy pile would hold the board however long it was asked to move.
  const imp = THREE.MathUtils.clamp(BD.mass * (want - v) - 0.85 * BS.ext * dt, -BD.force * dt, BD.force * dt);
  boardBody.applyImpulse({ x: imp, y: 0, z: 0 }, true);
  BS.imp = imp; BS.v0 = v;
  const bx = THREE.MathUtils.clamp(p.x, BX.min, BX.max);
  const y0 = BS.y;
  BS.y = boardHeight(bx);
  BS.vy = (BS.y - y0) / dt;
  boardBody.setTranslation({ x: bx, y: BS.y, z: LV.boardZ }, true);
  boardBody.setRotation(_bq.setFromAxisAngle(Z_AXIS, THREE.MathUtils.degToRad(BD.tilt)), true);
}
// after the physics step: read the board back
// effort: the horizontal force the items put on the board (what the hands have to hold against), relative to the
// most the drag can push with; also some effort while the board lags far behind its target
const EF = { force: 0 };
function readBoard() {
  const p = boardBody.translation();
  const ext = (BD.mass * (boardBody.linvel().x - BS.v0) - BS.imp) / SUB; // N from everything but the drag
  EF.force += (Math.abs(ext) - EF.force) * (1 - Math.exp(-8 * SUB));
  BS.ext += (ext - BS.ext) * (1 - Math.exp(-18 * SUB)); // (signed, lightly smoothed: fed back into the drive)
  walker.effortIn = Math.max(EF.force / (0.6 * BD.force), Math.min(1, Math.abs(BS.target - p.x) / 0.8) * 0.6);
  if (p.x <= BX.min || p.x >= BX.max) boardBody.setLinvel({ x: 0, y: 0, z: 0 }, true);
  // The character holds the board: it stays within the distances the walker allows (BS.lo .. BS.hi: the hold
  // distances, bent arms, room for the head). The drive already slows it toward those limits; this is the stop
  // behind them (the pile can shove the board too). It is put back gently, never in one jump.
  const lo = Math.max(Math.min(BS.lo, BS.hi), BX.min), hi = Math.min(Math.max(BS.hi, BS.lo), BX.max);
  let x = THREE.MathUtils.clamp(p.x, BX.min, BX.max);
  const vb = walker.body.vel.x;
  if (x > hi + 0.002 || x < lo - 0.002) {
    const v = boardBody.linvel().x, to = THREE.MathUtils.clamp(x, Math.min(lo, hi), Math.max(lo, hi));
    x += THREE.MathUtils.clamp(to - x, -0.6 * SUB, 0.6 * SUB);
    boardBody.setTranslation({ x, y: p.y, z: p.z }, true);
    if ((to < x + 1e-6 && v > vb) || (to > x - 1e-6 && v < vb)) boardBody.setLinvel({ x: vb, y: 0, z: 0 }, true); // (it goes on with the body)
  }
  // its speed as the character feels it: how far it actually moved (the body's own velocity is jittery while the
  // pile and the drive fight over it), lightly smoothed
  BS.vel += ((x - BS.x) / SUB - BS.vel) * (1 - Math.exp(-40 * SUB));
  BS.x = x;
}
let autoT = 0, autoCentre = 0;
function setAuto(v) {
  V.auto = v;
  if (v === 'on') { autoT = 0; autoCentre = THREE.MathUtils.clamp(BS.x, BX.min + V.autoRange, BX.max - V.autoRange); }
}

// ------------------------------------------------------------------ quality
function applyQuality() {
  const low = Q.level === 'low', size = low ? 1024 : 2048, type = low ? THREE.PCFShadowMap : THREE.PCFSoftShadowMap;
  if (sun.shadow.mapSize.x !== size) { sun.shadow.mapSize.set(size, size); sun.shadow.map?.dispose(); sun.shadow.map = null; }
  if (renderer.shadowMap.type !== type) { renderer.shadowMap.type = type; scene.traverse((o) => { if (o.material) o.material.needsUpdate = true; }); }
}
applyQuality();

// (the top-right box with auto drag / auto range / auto period / speed is gone, at the user's request; auto drag is
// still there for ?auto=on and the stress test, playback speed for ?freeze)

// ------------------------------------------------------------------ panel (Cloth_Sim style)
const S = (key, label, min, max, step, title, obj = W) => ({ key, label, min, max, step, value: obj[key], title, _obj: obj });
const applyTo = (sec) => (key, v) => { const p = sec.params.find((q) => q.key === key); (p._obj || W)[key] = v; };
const sections = [
  // (the View section is gone: the skeleton is the "skeleton view" button top right. The IK targets and front wall
  // switches and the whole Light section were removed earlier: the targets and the facade stay on, the light keeps
  // the values in L)
  {
    label: 'Pushed Board', desc: 'Move the stick left / right to push or pull the board. The hands stay on it; the body and feet follow.',
    params: [
      S('maxSpeed', 'drag speed m/s', 0.2, 5, 0.1, 'Board speed with the stick fully over (it also never outruns the character)', BD),
      S('accel', 'drag accel m/s²', 1, 40, 0.5, 'How quickly the drag changes the board’s speed: lower = heavier, smoother', BD),
      S('force', 'push force N', 50, 8000, 10, 'The most the drag pushes or pulls the board with: a pile heavier than this holds it back', BD),
      S('tilt', 'tilt °', -10, 60, 0.5, 'How far the top of the board leans back over the character. At 32.6° its face is square to the slope of the stairs', BD),
      S('size', 'board height ×', 0.6, 1.5, 0.01, 'Board height as a multiple of its normal height (1 = 1.73 m)', BD),
      S('grip', 'hands on board m', -0.7, 0.7, 0.01, 'Where on the board the hands hold it: along its face from the centre (+ = toward the top)', BD),
      S('gripZ', 'hand spacing m', 0.08, 0.4, 0.01, 'Each hand from the board centre line', BD),
      S('hold', 'hold distance m', 0, 0.6, 0.01, 'Body to board face, measured at head height (the board leans over the head), when relaxed'),
    ],
  },
  {
    label: 'Balls', desc: `The ${ITEMS.count} balls that fall down the shaft. "ReDrop Balls" (top right) clears them and drops them again.`,
    params: [ // (the count slider was removed: always ITEMS.count)
      S('mass', 'mass kg', 0.5, 30, 0.5, 'Mass of each ball: heavier balls push back harder on the board', ITEMS),
      S('friction', 'friction', 0, 1.5, 0.01, 'How much the balls grip each other, the walls, the board and the character (0 = slippery)', ITEMS),
      S('backDark', 'back darkening', 0, 6, 0.05, 'How much darker the balls at the back of the pile are than the front ones, so the front ones pop (0 = none; 3 = about a twentieth of the brightness at the back; 6 = nearly black)', ITEMS),
    ],
  },
  {
    // how the character moves: following the board, when / where / how the feet step, the hips in a stride, and how
    // it reacts to the board
    label: 'Animation Behaviors', desc: 'How the character moves: how it follows the board, how its steps are timed and how far they reach, the hips during a stride, and how far the arms may stretch before the board waits for it.',
    params: [
      // following the board
      S('follow', 'follow rate /s', 0.5, 10, 0.1, 'How fast the body closes the gap back to the relaxed hold distance'),
      S('accel', 'body accel m/s²', 0.5, 20, 0.1, 'How quickly the body speeds up or slows down: lower = smoother, the arms stretch and fold more'),
      // step timing
      S('stepTime', 'step time s', 0.25, 0.9, 0.01, 'Duration of an ordinary step on the flat. A small correction takes about half of it, a step onto another stair step about a third more; under load, pushing slowly and steadily, steps get slower'),
      S('stepEase', 'step ease', 0, 0.9, 0.05, 'How front-loaded a step is: 0 = an even swing, higher = the foot leaves fast and slows down as it nears its spot'),
      // where the feet go
      S('frontReach', 'front foot reach m', 0.2, 0.7, 0.01, 'How far ahead of the body a foot may stand (the leading foot up on the next stair step)'),
      // a foot in the air
      S('stepHeight', 'step height m', 0, 0.25, 0.005, 'How high a foot lifts at mid-step'),
      // the hips during a stride
      S('sway', 'hip sway m', 0, 0.1, 0.002, 'Pelvis shift toward the support foot'),
      // reacting to the board
      S('armBend', 'arm stretch limit', 0.6, 1, 0.01, 'The arms never stretch past this share of their length: the board waits for the body instead (1 = they may go straight)'),
    ],
  },
  {
    // the posture and how the load shows on it
    label: 'Body', desc: 'The character’s posture and how the load shows on it: effort, shake, turn, lean, crouch, stance, heels and elbows.',
    params: [
      S('struggle', 'struggle', 0, 4, 0.05, 'Strength of the effort pose when the pile pushes back: lean, crouch, shrug, bowed head, heavier steps (0 = none)'),
      S('tremble', 'shake', 0, 2, 0.05, 'How much the body shakes under load (0 = none)'),
      S('turn', 'body turn °', -30, 60, 1, 'How far the body faces away from the board, toward the camera'),
      S('leanBase', 'lean °', -10, 45, 0.5, 'Forward lean of the spine when standing: how much it puts its weight into the board (its head staying clear of the board limits it)'),
      S('crouch', 'crouch m', 0, 0.3, 0.005, 'Pelvis below its standing height: more = more bent knees, and the rear foot stays behind longer'),
      S('stanceWidth', 'stance width m', 0.05, 0.25, 0.005, 'Centre line to each foot'),
      S('heelLift', 'heel lift °', 0, 75, 1, 'A foot trailing behind the hip rises onto its toes by up to this'),
      S('elbowOut', 'elbows out m', 0, 0.8, 0.01, 'How far out to the side the elbows point'),
    ],
  },
];
for (const sec of sections) {
  const base = applyTo(sec);
  sec.apply = (key, v) => {
    base(key, v);
    if (sec.label === 'Balls') items.setMaterial();
    else if (sec.label === 'Pushed Board' && key === 'size') setBoardSize();
  };
}
const panel = createPanel({ title: 'IK settings', methods: [], sections, onSelect() {} });

// top-right buttons
const followBtn = document.createElement('button');
followBtn.id = 'follow'; followBtn.className = 'on'; followBtn.textContent = 'follow cam';
followBtn.title = 'Camera follows the character';
document.getElementById('ui').prepend(followBtn);
followBtn.onclick = () => { V.follow = !V.follow; followBtn.classList.toggle('on', V.follow); };
// skeleton on / off (yellow while on, like follow cam), between follow cam and reset
const skelBtn = document.createElement('button');
skelBtn.title = 'Draw the bones over the character';
const showSkel = () => { skelHelper.visible = V.skeleton === 'on'; skelBtn.textContent = `skeleton ${V.skeleton}`; skelBtn.classList.toggle('on', V.skeleton === 'on'); };
showSkel();
document.getElementById('reset').before(skelBtn);
skelBtn.onclick = () => { V.skeleton = V.skeleton === 'on' ? 'off' : 'on'; showSkel(); };
const dropBtn = document.createElement('button');
dropBtn.textContent = 'ReDrop Balls';
dropBtn.title = 'Clear the balls and drop them down the shaft again';
document.getElementById('ui').prepend(dropBtn);
dropBtn.onclick = () => items.drop(ITEMS.count);
// reset: a clean reload is the one way that is guaranteed to put every value back
document.getElementById('reset').onclick = () => { location.href = location.pathname; };

// ------------------------------------------------------------------ layout
// when the settings panel is not docked it opens below the top-right buttons, so they never overlap
function placePanel() {
  const bottom = document.getElementById('ui').getBoundingClientRect().bottom;
  document.documentElement.style.setProperty('--panel-top', `${Math.round(bottom + 8)}px`);
}
document.querySelector('.ms-toggle')?.addEventListener('click', placePanel);
function resize() {
  const w = innerWidth, h = innerHeight, docked = w >= 900;
  renderer.setSize(w, h);
  camera.aspect = w / h;
  camera.fov = w < h ? 50 : 35; // narrow screens: wider lens
  // dock the panel FIRST (before that it is hidden and its width reads 0), then centre the picture in the free area
  // right of it (a shifted lens)
  panel.layout(docked);
  if (THUMB) camera.setViewOffset(w, h, -w * THUMB_SHIFT, 0, w, h); // thumbnail: the scene on the right, the title on the left
  else if (docked) camera.setViewOffset(w, h, -(panel.el.offsetWidth + 10) / 2, 0, w, h); else camera.clearViewOffset();
  camera.updateProjectionMatrix();
  placePanel();
  // the joystick (and its hint) at the bottom centre of the free area
  const leftEdge = docked ? panel.el.offsetWidth + 10 : 0;
  document.documentElement.style.setProperty('--stick-x', `${Math.round(leftEdge + (w - leftEdge) / 2)}px`);
}
addEventListener('resize', resize);
resize();

// ------------------------------------------------------------------ loop
// follow cam: the camera slides with the character along X and with the floor height (orbiting still works around
// the moving target)
const _cw = new THREE.Vector3();
function followCam(dt) {
  if (!V.follow) return;
  _cw.set(walker.body.pos.x + 0.6, walker.gBody + 1.0, orbit.target.z).sub(orbit.target).multiplyScalar(1 - Math.exp(-4 * dt));
  orbit.target.add(_cw); camera.position.add(_cw);
}
// (SUB, the simulation substep, is declared near the top)
world.timestep = SUB;
let acc = 0;
function tick(dt) {
  acc += dt;
  while (acc >= SUB) {
    items.step(SUB);
    driveBoard(SUB);
    world.step();
    readBoard();
    placeBoard();
    walker.simulate(SUB, grip);
    BS.lo = BS.x + walker.bandLo; BS.hi = BS.x + walker.bandHi; // how far the board may be from the body
    acc -= SUB;
  }
  walker.pose(grip);
  bodyCols.update();
  items.sync();
}
// the camera, sun and markers straight onto the character (after simulating ahead, without drawing)
function snapView() { followCam(10); placeSun(walker.body.pos.x, walker.gBody); updateMarkers(); updateControls(0); orbit.update(); }

// Warm-up: before the first frame the items are dropped and the character settles, unseen (behind "loading…"), so
// the scene opens ready to push: the pile resting against the board, the character braced halfway up the stairs.
// It runs until every item has been dropped and come to rest and the character has stood still for a moment
// (about 7 s of simulation, a fraction of a second to compute), at most 12 s. The tests keep the old start (the
// items still to fall), so their numbers stay comparable; ?nowarm does the same by hand.
if (!TESTING && !params.has('nowarm')) {
  const still = () => items.queue === 0 && items.list.every((it) => { const v = it.body.linvel(); return v.x * v.x + v.y * v.y + v.z * v.z < 0.05 * 0.05; })
    && walker.rest > 1 && !walker.feet.some((f) => f.stepping);
  for (let t = 0; t < 12 && !(t > 6 && still()); t += 1 / 60) tick(1 / 60);
  snapView();
}
document.getElementById('loading').remove();
const clock = new THREE.Clock();
let fpsT = 0, frames = 0, fps = 0;
renderer.setAnimationLoop(() => {
  // (the simulation steps at most 1/30 s a frame; the fps counter uses the real time, or below 30 fps it would read
  // too high: a phone at 10 fps showed about 30)
  const raw = clock.getDelta(), dt = Math.min(raw, 1 / 30);
  tick(dt * V.timeScale);
  followCam(dt);
  placeSun(walker.body.pos.x, walker.gBody);
  updateMarkers();
  orbit.update();
  updateControls(dt);
  items.updateDepth(camera); // (the balls' depth shading: nearest to furthest ball, as seen now)
  renderer.render(scene, camera);
  frames++; fpsT += raw;
  if (fpsT < 0.5) return;
  fps = frames / fpsT; frames = 0; fpsT = 0;
  // The HUD text, twice a second (rewriting it every frame makes the browser lay the page out again every frame):
  // fps, speed, steps, balls, effort; ?debug adds hand error, board lag, load, the quality, the camera's view offset
  // (the numbers CAM_DEFAULT takes) and the walker's internals
  hud.textContent = `${fps.toFixed(0)} fps\nspeed ${walker.body.vel.length().toFixed(2)} m/s  ·  steps ${walker.steps}\n${items.list.length} balls  ·  effort ${walker.effort.toFixed(2)}` + (params.has('debug') ? `
hand error ${(walker.handErr * 1000).toFixed(1)} mm  ·  board lag ${Math.abs(BS.target - BS.x).toFixed(2)} m  ·  load ${EF.force.toFixed(0)} N
${Q.level}  ·  view ${camera.position.clone().sub(orbit.target).toArray().map((v) => v.toFixed(2)).join(', ')}
gap ${walker.D.toFixed(2)} sag ${walker.sag.toFixed(2)} duck ${walker.duck.toFixed(2)} headD ${walker.headD.toFixed(2)} range ${(walker.lo - walker.body.pos.x).toFixed(2)}..${(walker.hi - walker.body.pos.x).toFixed(2)} des ${walker.des} feet ${walker.feet.map((f) => (f.pos.x - walker.body.pos.x).toFixed(2) + (f.stepping ? '*' : ''))} bob ${grip.bob.toFixed(2)}` : '');
});

// ------------------------------------------------------------------ test hooks
window.dbg = { THREE, scene, camera, orbit, renderer, rig, walker, W, BD, BS, BX, V, board, grip, tick, setAuto, world, items, level, LV, EF, stick };

// ?auto=on starts the auto drag; ?advance=S simulates S seconds before the first frame; ?freeze stops time there
// (for headless stills); ?cam=x,y,z sets the camera offset from the look-at point
if (params.get('auto') === 'on') setAuto('on');
if (params.has('advance')) { const s = +params.get('advance'); for (let i = 0; i < s * 60; i++) tick(1 / 60); snapView(); }
if (params.has('freeze')) V.timeScale = 0;
if (params.has('cam')) { const [x, y, z] = params.get('cam').split(',').map(Number); camera.position.copy(orbit.target).add(new THREE.Vector3(x, y, z)); orbit.update(); }

// ?selftest: run 40 s of auto drag plus a few hard yanks without rendering and report what went wrong (if anything)
if (params.has('selftest')) {
  const r = { frames: 0, nan: 0, maxHandErrMm: 0, minPelvis: 9, maxPelvis: 0, kneeBack: 0, footBelow: 0, maxBodyBoardGap: 0, minBodyBoardGap: 9, steps0: walker.steps };
  const kneeCheck = () => {
    for (const n of ['Left', 'Right']) {
      const hip = rig.get(n + 'UpLeg').getWorldPosition(new THREE.Vector3()), knee = rig.get(n + 'Leg').getWorldPosition(new THREE.Vector3());
      const ank = rig.get(n + 'Foot').getWorldPosition(new THREE.Vector3());
      const mid = hip.clone().add(ank).multiplyScalar(0.5);
      if (knee.clone().sub(mid).dot(walker.fwd) < -0.005) r.kneeBack++;
    }
  };
  const run = (secs, fn) => { for (let i = 0; i < secs * 60; i++) { fn?.(i / 60); tick(1 / 60); r.frames++;
    const p = walker.pelvis; if (![p.x, p.y, p.z, walker.handErr].every(Number.isFinite)) r.nan++;
    if (walker.handErr * 1000 > (r._gm ?? 0)) r._gm = walker.handErr * 1000, r.atMax = { t: +(r.frames / 60).toFixed(2), vel: +walker.body.vel.x.toFixed(2), gap: +(grip.face.x - walker.body.pos.x).toFixed(3), lean: +THREE.MathUtils.radToDeg(walker.lean).toFixed(1), pelvisY: +walker.pelvis.y.toFixed(3), boardVel: +BS.vel.toFixed(2),
      gBody: +walker.gBody.toFixed(2), gripAboveFloor: +(grip.grips[0].y - walker.gBody).toFixed(2), boardY: +BS.y.toFixed(2), boardX: +BS.x.toFixed(2),
      shoulderToGrip: +rig.get('LeftArm').getWorldPosition(new THREE.Vector3()).distanceTo(grip.grips[0]).toFixed(2), armLen: +walker.armLen.toFixed(2),
      sag: +walker.sag.toFixed(2), duck: +walker.duck.toFixed(2), headD: +walker.headD.toFixed(2), feetY: walker.feet.map((f) => +f.plant.y.toFixed(2)), feetX: walker.feet.map((f) => +f.plant.x.toFixed(2)), stepping: walker.feet.map((f) => f.stepping ? +f.t.toFixed(2) : -1), bodyX: +walker.body.pos.x.toFixed(2), homesX: walker.debug.homes.map((h) => +h.x.toFixed(2)), homesY: walker.debug.homes.map((h) => +h.y.toFixed(2)) };
    r.maxHandErrMm = Math.max(r.maxHandErrMm, walker.handErr * 1000);
    if (walker.handErr > 0.01) r.framesOver10mm = (r.framesOver10mm ?? 0) + 1;
    r.minPelvis = Math.min(r.minPelvis, p.y); r.maxPelvis = Math.max(r.maxPelvis, p.y);
    for (const f of walker.feet) if (!f.stepping && Math.abs(f.pos.y - groundY(f.pos.x, f.pos.z, f.pos.y + 1)) > 0.01) r.footBelow++;
    r.itemsBehind = Math.max(r.itemsBehind ?? 0, items.list.filter((it) => it.body.translation().x < BS.x - halfThick - 0.3).length);
    r.maxBoardLag = Math.max(r.maxBoardLag ?? 0, Math.abs(BS.target - BS.x));
    const gap = grip.face.x - walker.body.pos.x; r.maxBodyBoardGap = Math.max(r.maxBodyBoardGap, gap); r.minBodyBoardGap = Math.min(r.minBodyBoardGap, gap);
    kneeCheck();
    if (walker.kneePen > 0.04) r.kneeInStep = (r.kneeInStep ?? 0) + 1;
    r.maxKneePenMm = Math.max(r.maxKneePenMm ?? 0, Math.round(walker.kneePen * 1000));
    const fy = walker.feet.map((f) => f.plant.y);
    if (!walker.feet[0].stepping && !walker.feet[1].stepping && Math.abs(fy[0] - fy[1]) > 0.2) r.framesSplitLevel = (r.framesSplitLevel ?? 0) + 1; } };
  const phase = (name, secs, fn) => { const e0 = r.maxHandErrMm; r.maxHandErrMm = 0; run(secs, fn); (r.phases ??= {})[name] = +r.maxHandErrMm.toFixed(2); r.maxHandErrMm = Math.max(e0, r.maxHandErrMm); };
  phase('fall', 8);
  setAuto('on'); phase('auto', 30);
  setAuto('off');
  phase('yankFwd', 2, () => { BS.target = BX.max; });
  phase('settle1', 2);
  phase('yankBack', 2, () => { BS.target = BX.min; });
  phase('settle2', 3);
  // standing still at many spots across the stairs: no steps should happen once settled (no up / down dithering)
  r.idleSteps = 0;
  for (let x = 0; x <= 1.9; x += 0.1) {
    run(1.2, () => { BS.target = x; });
    const s0 = walker.steps;
    run(1.5, () => { BS.target = x; });
    r.idleSteps = Math.max(r.idleSteps, walker.steps - s0);
  }
  r.steps = walker.steps - r.steps0; r.skidSubsteps = walker.skids || 0;
  r.final = { body: walker.body.pos.x.toFixed(3), board: BS.x.toFixed(3), handErrMm: (walker.handErr * 1000).toFixed(2) };
  const out = document.createElement('pre');
  out.id = 'selftest';
  out.textContent = JSON.stringify(r);
  document.body.append(out);
  console.log('SELFTEST', JSON.stringify(r));
}

// ?trace / ?sheet: scripted drags with smoothness measurements or a contact sheet of stills (see trace.js)
if (params.has('trace') || params.has('sheet')) {
  const { runTrace } = await import('./trace.js');
  runTrace(params, { walker, W, BD, BS, BX, V, rig, tick, renderer, camera, orbit, scene, LV, level, grip, halfH: () => halfH, halfThick, boardHeight,
    hooks: { beforeRender() { placeSun(walker.body.pos.x, walker.gBody); updateMarkers(); updateControls(0); items.updateDepth(camera); } } });
}

if (params.has('front')) { V.frontWall = params.get('front') || 'on'; level.showFront(V.frontWall === 'on'); }

// ?thumb[=S]: the portfolio-thumbnail layout, like the sibling projects': no UI, IK markers or skeleton, the title
// big on the left, the scene on the right. After the warm-up the character pushes the board up the stairs for S
// seconds (default 0.8: a deep lunge up a step under load, chosen from several), then time stops. The camera offset
// is [-1.05, 0.4, 6.6] (?thumbcam=x,y,z overrides it) and the picture is moved right by THUMB_SHIFT of the width, so
// the character, board and balls sit clear of the title. Rendered at 1920x1080 by headless Chrome into thumbnail/
// (HANDOVER.md, section 13); window.__thumbReady = 'ready' once the title font has loaded.
if (THUMB) {
  document.body.classList.add('thumb');
  const font = document.createElement('link');
  font.rel = 'stylesheet';
  font.href = 'https://fonts.googleapis.com/css2?family=Montserrat:wght@800&display=block';
  document.head.appendChild(font);
  const css = document.createElement('style');
  css.textContent = `body.thumb #hud, body.thumb #ui, body.thumb .ms-panel, body.thumb .ms-toggle, body.thumb #stick, body.thumb #hint,
    body.thumb #tutor, body.thumb #loading { display: none !important; }
    body.thumb::after { content: ''; position: fixed; inset: 0; z-index: 4; pointer-events: none;
      background: radial-gradient(ellipse 52% 85% at 76% 38%, rgba(12, 14, 22, 0) 60%, rgba(12, 14, 22, 0.65) 100%),
        linear-gradient(90deg, rgba(12, 14, 22, 0.8) 0%, rgba(12, 14, 22, 0.5) 38%, rgba(12, 14, 22, 0) 60%); }
    #thumbTitle { position: fixed; left: 2.9vw; top: 50vh; transform: translateY(-50%); z-index: 5; pointer-events: none; color: #fff;
      font: 800 13.9vh/15.3vh 'Montserrat', sans-serif; letter-spacing: -0.01em; white-space: nowrap;
      text-shadow: 0 0.4vh 1.6vh rgba(0, 0, 0, 0.55), 0 0 4vh rgba(0, 0, 0, 0.35); }`;
  document.head.appendChild(css);
  const title = document.createElement('div');
  title.id = 'thumbTitle';
  title.innerHTML = 'Physics Driven<br>IK Locomotion'; // (two lines, as the user wrote it; the siblings' text size)
  document.body.appendChild(title);
  V.targets = 'off'; V.skeleton = 'off'; skelHelper.visible = false;
  // Stylized: only the room changes, so the character, board and balls (left exactly as they are) stand out. The
  // room is darkened (colours x THUMB_DARK), loses most of its reflections, and sinks into a dark depth fog; the fog is
  // switched off for the character, board and balls, so they render as normal. The CSS adds a vignette whose clear
  // middle sits over them. (?thumbdark=k, ?thumbfog=near,far)
  const dark = +(params.get('thumbdark') || 0.22), [fogN, fogF] = (params.get('thumbfog') || '3.5,9').split(',').map(Number);
  const FOG = 0x0c0e16;
  scene.fog = new THREE.Fog(FOG, fogN, fogF);
  scene.background = new THREE.Color(FOG);
  const done = new Set();
  level.group.traverse((o) => {
    if (o.isMesh) for (const m of [].concat(o.material)) if (m?.color && !done.has(m)) { done.add(m); m.color.multiplyScalar(dark); m.envMapIntensity = 0.35; }
  });
  const noFog = (m) => { if (m && m.fog !== false) { m.fog = false; m.needsUpdate = true; } };
  for (const root of [charGltf.scene, blockGltf.scene]) root.traverse((o) => { if (o.isMesh) [].concat(o.material).forEach(noFog); });
  items.mats.forEach(noFog);
  const S = +(params.get('thumb') || 0.8);
  for (let i = 0; i < S * 60; i++) { BS.target = THREE.MathUtils.clamp(BS.x + 0.3, BX.min, BX.max); tick(1 / 60); }
  V.timeScale = 0;
  CAM_OFFSET.fromArray(params.has('thumbcam') ? params.get('thumbcam').split(',').map(Number) : [-1.05, 0.4, 6.6]);
  // the point looked at, from the character: further ahead and up than the game's follow camera (0.6, 1.0), so the ball
  // pile is in frame (?thumbtarget=ahead,up)
  const [tx, ty] = (params.get('thumbtarget') || '0.95,1.2').split(',').map(Number);
  snapView();
  V.follow = false; // (the follow camera would pull the view back onto its own point)
  orbit.target.set(walker.body.pos.x + tx, walker.gBody + ty, orbit.target.z);
  camera.position.copy(orbit.target).add(CAM_OFFSET);
  orbit.update(); resize();
  // The thumbnail's pose, on top of the frozen simulation (the walker code is untouched; time is stopped, so the
  // simulation never sees any of this):
  //  - the right hand (the one nearer the camera) holds the board higher up (?thumbarm=m along the board, default 0.28);
  //  - the head turns toward the camera, the neck taking part of it (?thumblook=0..1, default 0.85).
  grip.grips[1].addScaledVector(grip.up, +(params.get('thumbarm') || 0.28));
  const look = +(params.get('thumblook') || 0.85);
  const _hp = new THREE.Vector3(), _hq = new THREE.Quaternion(), _f = new THREE.Vector3(), _to = new THREE.Vector3(), _dq = new THREE.Quaternion(), _id = new THREE.Quaternion();
  const turnToCamera = (name, k) => {
    const b = rig.get(name);
    b.getWorldPosition(_hp); b.getWorldQuaternion(_hq);
    // where its face points now: the model's forward (+Z), carried by the bone's turn away from its rest pose
    _f.set(0, 0, 1).applyQuaternion(_dq.copy(_hq).multiply(_id.copy(rig.rest.get(b).wq).invert())).normalize();
    _to.subVectors(camera.position, _hp).normalize();
    rig.rotateWorld(b, _dq.setFromUnitVectors(_f, _to).slerp(_id.identity(), 1 - k));
  };
  const pose0 = walker.pose.bind(walker);
  walker.pose = (g) => { pose0(g); turnToCamera('Neck', look * 0.35); turnToCamera('Head', look); };
  walker.pose(grip);
  document.fonts.load("800 100px 'Montserrat'").finally(() => document.fonts.ready).then(() => { window.__thumbReady = 'ready'; });
}
// ?tap=1,-1,0.4,...: hold the joystick's knob at x (-1..1) for 2 s with real pointer events, let go, and report
// where the board went each time
if (params.has('tap')) {
  const rows = [];
  const fire = (type, x, y) => stick.base.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 7, pointerType: 'mouse', button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: x, clientY: y }));
  const run = (secs) => { for (let i = 0; i < secs * 60; i++) { updateControls(1 / 60); tick(1 / 60); } };
  for (const x of params.get('tap').split(',').map(Number)) {
    const x0 = BS.x, r = stick.base.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    fire('pointerdown', cx, cy); fire('pointermove', cx + x * r.width * 0.3, cy + 6);
    run(2);
    const lit = stick.dir, mid = BS.x, tutorHeld = !tutor.classList.contains('gone');
    fire('pointerup', cx, cy); run(1.0);
    const tutorAt1s = !tutor.classList.contains('gone');
    run(0.5); updateControls(0.05); // (just past TUTOR_IDLE)
    rows.push({ stick: x, from: +x0.toFixed(2), after2s: +mid.toFixed(2), afterRelease: +BS.x.toFixed(2), arrowLit: lit, used: HV.used,
      tutorWhileHeld: tutorHeld, tutorAt1s, tutorAfterIdle: !tutor.classList.contains('gone') });
  }
  const out = document.createElement('pre'); out.id = 'tap'; out.textContent = JSON.stringify({ rows }); document.body.append(out);
}

// ?hide=name,name: hide level meshes whose name contains one of these (layout debugging)
if (params.has('hide')) { const names = params.get('hide').split(','); level.group.traverse((o) => { if (o.isMesh && names.some((n) => o.name.includes(n))) o.visible = false; }); }

// ?probe: print floor heights (visible floor and physics colliders) along the level, and where the items are
if (params.has('probe')) {
  const rows = [];
  const yFrom = +(params.get('probe') || 1.2);
  for (let x = -3; x <= 6; x += 0.25) {
    const hit = world.castRay(new RAPIER.Ray({ x, y: yFrom, z: LV.boardZ }, { x: 0, y: -1, z: 0 }), 30, true, undefined, GROUP.ITEM);
    const g = groundY(x, LV.boardZ, yFrom);
    const up = world.castRay(new RAPIER.Ray({ x, y: g + 0.05, z: LV.boardZ }, { x: 0, y: 1, z: 0 }), 30, true, undefined, GROUP.ITEM);
    rows.push([x, +g.toFixed(2), hit ? +(yFrom - hit.timeOfImpact).toFixed(2) : null, up ? +(g + 0.05 + up.timeOfImpact).toFixed(2) : null]);
  }
  const ys = items.list.map((it) => it.body.translation());
  const out = document.createElement('pre');
  out.id = 'probe';
  out.textContent = JSON.stringify({ rows, items: ys.length, itemY: [Math.min(...ys.map((p) => p.y)), Math.max(...ys.map((p) => p.y))].map((v) => +v.toFixed(2)), itemX: [Math.min(...ys.map((p) => p.x)), Math.max(...ys.map((p) => p.x))].map((v) => +v.toFixed(2)), boxes: level.boxes, gBody: walker.gBody });
  document.body.append(out);
}
