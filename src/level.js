// The level (map.glb: stairs, room, the shaft the objects fall down, spikes, gate) and the falling objects
// (grid-textured spheres), with Rapier physics.
//
//  · The level can be scaled by K; at 1 (as modelled) the Y Bot fits it.
//  · Its "colliders" boxes become static Rapier cuboids (hidden); the visible floor ("concrete") is what the feet
//    stand on (ground(): a ray straight down onto it), because the colliders under the ramp are coarse stair steps.
//  · Items are rigid bodies dropped down the shaft one after another.
//
// Collision groups: the level and the character only touch items; the board only touches items (it never snags
// on the ramp or the walls, its X range is clamped instead); items touch everything.
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { devTexture, faceUV } from './devtex.js';

export const K = 1; // level scale (1 = as modelled, which suits the 1.80 m Y Bot)
// world positions in the level, scaled
export const LV = {
  startX: 0 * K,                 // reference point on the stairs that the start position is measured from
  boardZ: 0.4398 * K,            // the board's (and the character's) centre line, between the back and front walls
  shaft: [1.73 * K, 4.34 * K],   // x range of the shaft the items fall down
  dropY: 7.5 * K,                // items appear here
  zRange: [-0.51 * K, 1.39 * K], // free space between the back and front collider walls
  gateX: 4.35 * K,               // the gate on the right: the board stops before it
  minBodyX: -1.33 * K,           // the lowest the character goes: standing on the bottom step (the spikes are below)
  minFootX: -1.45 * K,           // no foot is put down beyond this (the bottom step ends at -1.52)
};
const G = (member, filter) => (member << 16) | filter;
export const GROUP = { LEVEL: G(1, 2), ITEM: G(2, 0xffff), BOARD: G(4, 2), CHAR: G(8, 2) };

const _o = new THREE.Vector3(), _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _s = new THREE.Vector3();
const _box = new THREE.Box3(), _c = new THREE.Vector3(), _n = new THREE.Vector3(), _m3 = new THREE.Matrix3();
const _m4 = new THREE.Matrix4();
const DOWN = new THREE.Vector3(0, -1, 0);
// seeded random (mulberry32): every drop is the same, so runs and tests are repeatable
let seed = 12345;
const rand = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

// Development-texture materials for the level, by mesh name: [pattern, options, metres per texture repeat, material].
// The stairs keep the vertex colours painted on them (they multiply the grid).
const LOOK = {
  concrete: ['panels', { light: true, size: 1024 }, 1, { vertexColors: true, roughness: 0.95 }],
  back_wall: ['tri', {}, 1.3, { roughness: 1, color: 0xd0d4e8 }],
  front_wall: ['panel', {}, 1.3, { roughness: 1 }],                  // the facade around the stairwell: dark blue
  right_gate: ['panel', { light: true }, 0.65, { roughness: 0.9 }],
};
// The stairs' painted vertex colours run from black to white. Pure black (anything darker than BLACK_BELOW) made
// those surfaces fully black; it becomes VC_DARK instead. It multiplies the light-blue grid, so a nearly neutral grey
// comes out a dark, greyish (low-saturation) blue in the grid's own hue. Linear values. The greys and white are kept,
// and gradients from black now run from this colour.
const VC_DARK = [0.15, 0.155, 0.175], BLACK_BELOW = 0.03;

// The front-facing facade's colour (it multiplies its dark-blue grid; the user's choice, 2026-11-28). The stairs / room /
// ceiling keep their original light grid (tried darker, went back).
const OUTER_COLOR = 0x9ea3b7;

export function buildLevel(gltf, world, scene, renderer = null) {
  const group = new THREE.Group();
  group.scale.setScalar(K);
  group.add(gltf.scene);
  scene.add(group);
  group.updateMatrixWorld(true);
  const walk = [], front = [];
  // the spikes: collars in a muted anodized blue, the cones in steel with a blue tint
  gltf.scene.traverse((o) => {
    const m = o.isMesh && o.material;
    if (!m) return;
    if (m.name === 'spike_gold') { m.color.set(0x4f6088); m.metalness = 1; m.roughness = 0.34; }
    else if (m.name === 'spike') { m.color.set(0xa3abd2); /* (the user's colour, 2026-11-28) */ m.metalness = 0.9; m.roughness = 0.22; }
  });
  // (the loose bricks that stick out of the facade are left out)
  gltf.scene.traverse((o) => { if (o.isMesh && (o.name.includes('bricks') || o.material?.name === 'bricks')) o.visible = false; });
  gltf.scene.traverse((o) => {
    const look = o.isMesh && Object.keys(LOOK).find((k) => o.name.includes(k) || o.material?.name === k);
    if (!look) return;
    const [kind, opt, tile, mat] = LOOK[look];
    faceUV(o, tile, kind === 'panel' || kind === 'tri' ? 2 : 4);
    o.material = new THREE.MeshStandardMaterial({ map: devTexture(kind, { ...opt, renderer }), metalness: 0, side: THREE.DoubleSide, ...mat });
    if (mat.vertexColors && !o.geometry.attributes.color) o.material.vertexColors = false;
    const col = mat.vertexColors && o.geometry.attributes.color;
    if (col) for (let i = 0; i < col.count; i++) {
      if (Math.max(col.getX(i), col.getY(i), col.getZ(i)) < BLACK_BELOW) col.setXYZ(i, ...VC_DARK);
    }
  });
  let boxes = 0;
  gltf.scene.traverse((o) => {
    if (!o.isMesh) return;
    if (/^collider/.test(o.name) || /^collider/.test(o.parent?.name || '')) {
      o.visible = false;
      // the mesh is a box: its bounding box (local) scaled and rotated by its world matrix
      o.geometry.computeBoundingBox();
      _box.copy(o.geometry.boundingBox);
      o.matrixWorld.decompose(_p, _q, _s);
      const size = _box.getSize(_o).multiply(_s).multiplyScalar(0.5);
      _box.getCenter(_c).applyMatrix4(o.matrixWorld);
      world.createCollider(RAPIER.ColliderDesc.cuboid(Math.abs(size.x), Math.abs(size.y), Math.abs(size.z))
        .setTranslation(_c.x, _c.y, _c.z).setRotation(_q).setFriction(0.3).setCollisionGroups(GROUP.LEVEL));
      boxes++;
      return;
    }
    o.receiveShadow = true;
    o.castShadow = !/front_wall|back_wall/.test(o.name); // the facade would shade the whole room from the sun
    if (/concrete/.test(o.name)) walk.push(o);
    if (/front_wall/.test(o.name)) front.push(o);
  });
  // ground under (x, z): the first floor surface below yFrom. Returns { y, n } (n: world normal, up-facing)
  const ray = new THREE.Raycaster();
  ray.far = 6;
  function ground(x, z, yFrom, out = { y: 0, n: new THREE.Vector3(0, 1, 0) }) {
    ray.set(_o.set(x, yFrom, z), DOWN);
    const hit = ray.intersectObjects(walk, false).find((h) => h.face && _n.copy(h.face.normal).applyMatrix3(_m3.getNormalMatrix(h.object.matrixWorld)).normalize().y > 0.3);
    out.hit = !!hit;
    if (!hit) { out.y = yFrom - 1.5; out.n.set(0, 1, 0); return out; }
    out.y = hit.point.y;
    out.n.copy(_n);
    return out;
  }
  // the brick facade in front of the room (it has an opening over the stairwell)
  const showFront = (on) => front.forEach((m) => { m.visible = on; });
  // the facade in its colour (see OUTER_COLOR)
  front.forEach((o) => [].concat(o.material).forEach((m) => m.color.set(OUTER_COLOR)));
  return { group, ground, boxes, showFront };
}

// ------------------------------------------------------------------ falling items
// the falling objects: spheres of a few sizes with the development grid on them
const RADII = [0.32, 0.3, 0.26, 0.34, 0.28];
const MAX_ITEMS = 128; // (instances the ball mesh has room for; a drop is capped at this)
export const ITEMS = { count: 80, interval: 0.06, friction: 0.12, bounce: 0.15, mass: 2, // slippery: they slide off the board and steps
  backDark: 3,         // depth shading: how much darker the balls at the back of the pile are (x exp(-3): about a twentieth of the brightness at the back; panel: Balls › back darkening)
  ballColor: '#ff8000',     // the game's balls: their checker grid's colour
  ballLineColor: '#c25e00' }; // and its lines (a darker orange, the user's choice)
const BALL_BRIGHT = 0.62; // (their material colour: under the strong sun a full-strength orange washes out to peach)
// Depth shading, so the front balls pop: each pixel of a ball is darkened by how far back it is in the pile as seen
// from the camera, from the nearest ball surface (unchanged) to the furthest (x exp(-backDark): 3 gives about a
// twentieth of the brightness at the back). Items.updateDepth
// measures that range every frame, so it works from any camera angle. One small calculation per pixel.
const depth = { uDepthNear: { value: 0 }, uDepthFar: { value: 1 }, uBackDark: { value: ITEMS.backDark } };
function withDepthShade(mat) {
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, depth); // (the same uniform objects for every ball material: one update serves them all)
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uDepthNear;\nuniform float uDepthFar;\nuniform float uBackDark;')
      .replace('#include <opaque_fragment>', `float backK = clamp((length(vViewPosition) - uDepthNear) / max(uDepthFar - uDepthNear, 1e-3), 0.0, 1.0);
outgoingLight *= exp(-uBackDark * backK);
#include <opaque_fragment>`);
  };
  mat.customProgramCacheKey = () => 'ballDepth';
  return mat;
}

export class Items {
  // lowPoly: lighter ball meshes (phones): 24 x 14 segments, 672 triangles a ball instead of 1,920
  constructor(world, scene, renderer = null, { lowPoly = false } = {}) {
    this.world = world;
    this.scene = scene;
    // one unit sphere for all of them (the grid repeats 2 x 1 around it: 8 x 4 square cells)
    this.geo = lowPoly ? new THREE.SphereGeometry(1, 24, 14) : new THREE.SphereGeometry(1, 40, 24);
    // an orange checker development grid with thin darker lines (ITEMS.ballColor / ITEMS.ballLineColor), so the balls
    // stand apart from the blue room (the game and the thumbnail)
    this.renderer = renderer;
    const m = new THREE.MeshStandardMaterial({ map: this.ballMap(), roughness: 0.8, metalness: 0 });
    m.color.setScalar(BALL_BRIGHT);
    this.mats = [withDepthShade(m)];
    // All the balls are drawn as one instanced mesh: one draw call (two with the shadow pass) instead of one per ball.
    // Each ball is an instance with its own position, rotation and scale (its radius); the physics is unchanged.
    this.mesh = new THREE.InstancedMesh(this.geo, m, MAX_ITEMS);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.castShadow = this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false; // (its bounds are the unit sphere's, not the pile's)
    this.mesh.count = 0;
    scene.add(this.mesh);
    this.list = [];
    this.queue = 0;
    this.timer = 0;
    this.n = 0;
  }
  // remove everything and drop `count` new items
  drop(count = ITEMS.count) {
    for (const it of this.list) this.world.removeRigidBody(it.body);
    this.list.length = 0;
    this.mesh.count = 0;
    this.queue = Math.min(count, MAX_ITEMS);
    this.timer = 0;
    seed = 12345; this.n = 0;
  }
  spawn() {
    const r = RADII[this.n++ % RADII.length] * K;
    const x = THREE.MathUtils.lerp(LV.shaft[0] + 0.45, LV.shaft[1] - 0.45, rand());
    const z = THREE.MathUtils.lerp(LV.zRange[0] + 0.4, LV.zRange[1] - 0.4, rand());
    _q.setFromEuler(new THREE.Euler(rand() * 6.28, rand() * 6.28, rand() * 6.28));
    const body = this.world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(x, LV.dropY, z).setRotation(_q)
      .setLinearDamping(0.05).setAngularDamping(0.4).setCcdEnabled(true));
    const col = this.world.createCollider(RAPIER.ColliderDesc.ball(r).setFriction(ITEMS.friction).setRestitution(ITEMS.bounce).setMass(ITEMS.mass)
      .setCollisionGroups(GROUP.ITEM), body);
    this.list.push({ body, col, r, pos: new THREE.Vector3(x, LV.dropY, z) });
  }
  // live material changes from the panel
  setMaterial() {
    for (const it of this.list) { it.col.setFriction(ITEMS.friction); it.col.setRestitution(ITEMS.bounce); it.col.setMass(ITEMS.mass); }
    depth.uBackDark.value = ITEMS.backDark;
  }
  // the game's ball texture in the current ITEMS.ballColor (the grid repeats 2 x 1 around a ball: 8 x 4 cells)
  ballMap() {
    const map = devTexture('grid', { renderer: this.renderer, fill: new THREE.Color(ITEMS.ballColor).getHex(), lineColor: new THREE.Color(ITEMS.ballLineColor).getHex() });
    map.repeat.set(2, 1);
    return map;
  }
  // the depth shading's range: from the nearest ball surface to the furthest, as seen from the camera (every frame)
  updateDepth(camera) {
    let near = Infinity, far = -Infinity;
    for (const it of this.list) { const d = it.pos.distanceTo(camera.position); near = Math.min(near, d - it.r); far = Math.max(far, d + it.r); }
    if (near < far) { depth.uDepthNear.value = near; depth.uDepthFar.value = far; }
  }
  step(dt) {
    if (this.queue > 0) {
      this.timer -= dt;
      while (this.queue > 0 && this.timer <= 0) { this.spawn(); this.queue--; this.timer += ITEMS.interval; }
    }
  }
  sync() {
    for (let i = 0; i < this.list.length; i++) {
      const it = this.list[i], p = it.body.translation(), q = it.body.rotation();
      it.pos.set(p.x, p.y, p.z);
      _m4.compose(it.pos, _q.set(q.x, q.y, q.z, q.w), _s.setScalar(it.r));
      this.mesh.setMatrixAt(i, _m4);
      // fell out of the level (through a gap): put it back in the shaft
      if (p.y < -12) { it.body.setTranslation({ x: (LV.shaft[0] + LV.shaft[1]) / 2, y: LV.dropY, z: LV.boardZ }, true); it.body.setLinvel({ x: 0, y: 0, z: 0 }, true); }
    }
    this.mesh.count = this.list.length;
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}

// ------------------------------------------------------------------ character colliders
// Kinematic capsules along the torso and legs, so items that get past the board bump into the character instead of
// passing through him. They follow the posed skeleton every frame.
export class BodyColliders {
  constructor(world, rig) {
    this.world = world;
    this.rig = rig;
    const seg = (a, b, r) => {
      const body = world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased());
      const col = world.createCollider(RAPIER.ColliderDesc.capsule(0.1, r).setFriction(0).setCollisionGroups(GROUP.CHAR), body);
      return { a, b, r, body, col, len: 0 };
    };
    this.segs = [
      seg('Hips', 'Neck', 0.16),
      seg('LeftUpLeg', 'LeftLeg', 0.08), seg('LeftLeg', 'LeftFoot', 0.06),
      seg('RightUpLeg', 'RightLeg', 0.08), seg('RightLeg', 'RightFoot', 0.06),
    ];
  }
  update() {
    const A = new THREE.Vector3(), B = new THREE.Vector3(), Y = new THREE.Vector3(0, 1, 0);
    for (const s of this.segs) {
      this.rig.get(s.a).getWorldPosition(A);
      this.rig.get(s.b).getWorldPosition(B);
      const len = A.distanceTo(B);
      if (Math.abs(len - s.len) > 0.01) { s.col.setHalfHeight(Math.max(0.01, len / 2 - s.r * 0.5)); s.len = len; }
      _c.addVectors(A, B).multiplyScalar(0.5);
      _q.setFromUnitVectors(Y, B.sub(A).normalize());
      s.body.setNextKinematicTranslation(_c);
      s.body.setNextKinematicRotation(_q);
    }
  }
}
