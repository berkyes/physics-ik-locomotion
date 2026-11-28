// Procedural "hands on the board" locomotion. No animation clips: every frame the skeleton starts from the T-pose
// and is posed from a few simulated quantities. Everything is built to be smooth: nothing below jumps.
//
//  1. Body: a point that follows the board along its travel axis (velocity matching + a correction toward the
//     relaxed hold distance, acceleration- and speed-limited). It never leaves the stretch its planted feet allow:
//     its speed fades to zero toward the ends of that stretch, so it waits for its feet, and the board (main.js)
//     waits for the body.
//  2. Pelvis: rides a smooth line over the floor (the stairs averaged into a ramp), so it glides up and down the
//     stairs instead of hopping from step to step. It sags a little below that line while a leg is at full stretch
//     (the rear foot left on the lower stair step).
//  3. Feet: stand on fixed spots (on stairs: fully on one step, toes back from the riser). A foot steps only when
//     its leg can no longer do what the body asks (too stretched, knee too high, too far ahead / behind), or, on
//     stairs, as soon as the next step is within reach (the leading foot goes first, the other stays behind as long
//     as its leg allows). So standing still never makes a step and nothing depends on which side of a stair edge
//     the body point happens to be.
//  4. The upper body may face a little away from the travel axis, toward the camera ("turn"), in a three-quarter pose.
//  5. Struggle: effort lean, crouch, shrug and a tremble that grow with how hard the items push back on the board.
//  6. Arms and legs are two-bone IK (ik.js) onto the board grips and the feet. The hands come first: if a grip is
//     out of reach the pelvis is moved by the shortfall.
import * as THREE from 'three';

export const W = {
  // body
  hold: 0.33,        // m from the body to the board face at head height (the face leans over it), relaxed
  holdMin: 0.25,     // closer than this: the board cannot come (it pushes the body back)
  holdMax: 0.43,     // further: the board cannot go (the body holds it back until it has caught up)
  follow: 4,         // 1/s, how fast the body closes the gap back to the relaxed hold distance
  accel: 4,          // m/s², how quickly the body changes speed
  maxSpeed: 1.1,     // m/s, the body's top speed forward
  backSpeed: 0.9,    // m/s, its top speed backward
  turn: 25,          // ° the body faces away from the travel axis, toward the camera (a three-quarter pose: chest and face read better)
  crouch: 0.06,      // m the pelvis sits below its T-pose height (knees a little bent)
  incline: 0.65,     // m, the stretch of floor the pelvis line averages over (one stair step: the line is then straight)
  squat: 0.1,        // m, deepest the pelvis line may take it below standing height on its lower foot (it rises off the line instead)
  headClear: 0.06,   // m the head keeps from the board face (it tilts back, the spine straightens up, then it backs off / ducks)
  armBend: 1,        // the arms never stretch past this share of their length: the board waits instead (1: they may go straight)
  duckBack: 0.1,     // m the body backs away from the board when the head is too close
  duckLean: 6,       // ° the spine leans back then
  duckCrouch: 0.2,   // m extra crouch when that is not enough (last resort)
  leanBase: 24,      // ° forward lean of the spine when standing: it leans its weight into the board (the head's
                     // clearance from the board limits it)
  leanSpeed: 6,      // ° extra lean per m/s of forward speed (backward speed leans back)
  sway: 0.04,        // m the pelvis shifts toward the support foot during a step
  twist: 6,          // ° pelvis yaw for half a metre between the feet
  roll: 4,           // ° the pelvis drops toward the swinging leg
  // struggle
  struggle: 2,       // overall strength of the effort animation (0 = none)
  tremble: 0,        // shaking amount (0 = none; the "shake" slider turns it up)
  trembleFreq: 1,    // how fast it shakes (1 = about 5 to 18 Hz across the body, 0.5 = half as fast, 2 = twice)
  // steps
  stepTime: 0.45,    // s for an ordinary step on the flat (longer the further / higher it goes, see stepDur)
  stepEase: 0.6,     // how front-loaded a step is: 0 = even, towards 1 = the foot leaves fast and settles slowly onto its spot
  stepQuick: 0.5,    // how much quick input shortens a step (0 = never): a foot that was only just put down and has
                     // to go again, or a body that has just turned round, steps briskly
  stepHeight: 0,     // m the foot lifts at mid-step, on top of the swing line (0: it just follows the line)
  stepBack: 0.5,     // m a planted foot may trail behind the body
  stepFront: 0.06,   // m ahead of the body where a forward step lands (a pushing stance keeps its feet behind it)
  frontReach: 0.3,   // m a planted foot may be ahead of the body (the leading foot up on the next stair step)
  hipAbove: 0.3,     // m the hip is above the ankle of the leading foot when it lands on a higher stair step (how high
                     // the knee comes in the step-up lunge); 0.1 less is the hard limit
  stepStrain: 0.22,  // m the pelvis may sag for a leg at full stretch before that foot steps (rear foot patience)
  stanceWidth: 0.12, // m from the centre line to each foot
  skipSpeed: 0.3,    // m/s: travelling steadily at least this fast, a foot passes the other one and goes straight to the
                     // stair step beyond it (one foot per step); slower, or stopping, it is put down beside it
  lead: 0.08,        // s: a foot lifts this much before its leg runs out, by the body's speed
  footPitch: 18,     // ° how far the toes hang below a square ankle while the foot is in the air (about half of this)
  heelLift: 50,      // ° the heel of a foot trailing behind the hip rises by up to this (it stands on its toes)
  toe: 0.2,          // m from the ankle to the toe tip (stairs: a foot may not land across a step edge)
  heel: 0.07,        // m from the ankle back to the heel
  riserGap: 0.16,    // m the toes stay back from a stair riser (room for the knee)
  // arms
  elbowOut: 0.35,    // m the elbow pole sits out to the side
  palmLen: 0.075,    // m from the wrist to the middle of the palm (along the fingers)
  palmDepth: 0.025,  // m from the palm surface to the wrist joint
  wristFollow: 0.6,  // 0 = fingers along the board's up axis, 1 = fingers continue the forearm (relaxed wrist)
};

const v3 = () => new THREE.Vector3();
const damp = (a, b, rate, dt) => a + (b - a) * (1 - Math.exp(-rate * dt));
const deg = THREE.MathUtils.degToRad;
const clamp = THREE.MathUtils.clamp;
const sm = (x) => { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); };
const _t = v3(), _u = v3(), _p = v3(), _hip = v3(), _pole = v3(), _wrist = v3(), _f = v3(), _hand = v3(), _fa = v3();
const _q = new THREE.Quaternion(), _qm = new THREE.Quaternion(), _e = new THREE.Euler();
const X = new THREE.Vector3(1, 0, 0), Y = new THREE.Vector3(0, 1, 0), Z = new THREE.Vector3(0, 0, 1);
const DOWN = new THREE.Vector3(0, -1, 0), BACK = new THREE.Vector3(0, 0, -1);
const _L = { dx: 0, dy: 0, need: 0 };
// smooth pseudo-random wobble in -1..1 (sum of incommensurate sines), one channel per k
const wob = (t, k, hz) => 0.6 * Math.sin(t * hz * 6.283 + k * 1.7) + 0.4 * Math.sin(t * hz * 1.618 * 6.283 + k * 4.1);
const CM = 0.01; // resolution of the floor profile
const LEGS = 0.3; // share of the body turn that the hips and legs take

export class Walker {
  // yaw: the travel facing (the board moves along it). ground(x, z, yFrom, out) -> out = { y, n }: floor height and
  // normal under a point (default: flat at y = 0). The floor is taken to be the same across the travel axis.
  constructor(rig, yaw, ground = null) {
    this.rig = rig;
    this.groundFn = ground || ((x, z, yFrom, out) => { out.y = 0; out.n.set(0, 1, 0); return out; });
    this._g = { y: 0, n: v3() };
    this.gBody = 0; this.gRaw = 0; // floor under the body: the smooth line / the actual step
    this.P = W;
    this.yaw = yaw;
    const q0 = new THREE.Quaternion().setFromAxisAngle(Y, yaw);
    this.tf = new THREE.Vector3(0, 0, 1).applyQuaternion(q0); // travel forward (fixed)
    this.tl = new THREE.Vector3(1, 0, 0).applyQuaternion(q0); // travel left
    this.rootQ = new THREE.Quaternion(); this.fwd = v3(); this.left = v3();
    this.footQ = new THREE.Quaternion(); this.footFwd = v3(); this.legLeft = v3(); // hips / legs / feet facing
    // rest-pose measurements (model space, metres)
    const hips = rig.restPos('Hips');
    this.hipsY = hips.y;
    this.legLen = rig.restLen('LeftUpLeg', 'LeftLeg') + rig.restLen('LeftLeg', 'LeftFoot');
    this.armLen = rig.restLen('LeftArm', 'LeftForeArm') + rig.restLen('LeftForeArm', 'LeftHand');
    this.ankleY = rig.restPos('LeftFoot').y;
    // the ball of the foot (toe joint) relative to the ankle: ballX ahead, ballY below
    const ball = rig.restPos('LeftToeBase').clone().sub(rig.restPos('LeftFoot'));
    this.ballX = ball.z; this.ballY = -ball.y;
    this.headUp = rig.restPos('Head').y + 0.1 - hips.y; // head centre above the pelvis
    this.shoulderUp = rig.restPos('LeftArm').y - hips.y; // shoulder joints above the pelvis
    this.minAlong = -Infinity; this.maxAlong = Infinity; // where feet may stand, along the travel axis (set from outside)
    const limb = (n, side) => ({
      n, side,
      hipOff: rig.restPos(n + 'UpLeg').clone().sub(hips),        // hip joint relative to the pelvis (model)
      hipAl: 0,                                                   // ... along the travel axis, as the body is turned
      finger: rig.restPos(n + 'HandMiddle1').clone().sub(rig.restPos(n + 'Hand')).normalize(), // rest finger direction
      // planted: where it stands (along / across the travel axis, floor height)
      al: 0, lat: 0, h: 0,
      // a step: from -> to, the stretch of floor it may land on (lo..hi), progress t 0..1
      stepping: false, t: 0, dur: 0.4, dir: 1, dirF: 1, fromAl: 0, fromLat: 0, fromH: 0, toAl: 0, toLat: 0, toH: 0, lo: 0, hi: 0,
      landed: -9, air: false, skip: false, v0: 0, vAl: 0, alNow: 0, // time of its last landing; this step started in mid-air; it passes the other foot's stair step
      pos: v3(), plant: v3(), // the foot now (ground point under the ankle), and where it is planted / will land
      kneePen: 0,
    });
    this.feet = [limb('Left', 1), limb('Right', -1)];
    this.setTurn();
    this.body = { pos: v3(), vel: v3() };
    this.pelvis = v3(); this.pelvisY = this.hipsY - W.crouch;
    this.fix = v3();                 // pelvis correction that keeps the hands on the grips (decays)
    this.short = v3();               // last pose: how far the worst hand was from its grip (vector)
    this.patience = W.stepStrain; this.sag = 0; this.sagV = 0;     // m the pelvis hangs below its line for a leg at full stretch (spring-filtered)
    this.low = 0;                    // m extra crouch (ducking under the board, effort)
    this.sway = 0; this.lean = deg(W.leanBase); this.leanV = 0; this.twist = 0; this.roll = 0;
    this.duck = 0; this.headBack = 0; this.headD = 1;   // 0..2 how much it ducks away from the board; head-to-board-face distance (last pose)
    this.kneePen = 0;                // a knee inside a stair step (last pose, m)
    this.effortIn = 0; this.effort = 0; // how hard the items push back (0..1, set from outside; smoothed)
    this.breath = 0; this.shakeT = 0; this.flipT = -9; this.lastDes = 0; this.pace = 0; this.cap = 0.65; this.time = 0; this.lastFoot = null; this.des = 0; this.armExt = 0; this.wristExt = 0.8; this.rest = 0;
    this.D = W.hold; this.faceOff = 0; this.bandLo = 0; this.bandHi = 0;
    this.ranges = [null, null]; this.lo = 0; this.hi = 0; this._m = { stretch: 0, hip: 0, front: 0, rear: 0 };
    this.steps = 0; this.handErr = 0; this.footErr = [0, 0];
    this._i0 = 0; this._h0 = 0; this._lat0 = 0; this._hp = []; this._hn = []; this._inc = new Map(); this._top = new Map(); this._tops = new Map(); this._incN = 0;
    this.debug = { grips: [v3(), v3()], wrists: [v3(), v3()], homes: [v3(), v3()] };
  }

  // body facing = travel facing turned by P.turn toward the camera (+Z for a character travelling along +X). The
  // turn is in the upper body: the chest and shoulders take all of it, the hips, knees and feet only LEGS of it (so
  // the legs walk along the travel axis instead of sideways across it).
  setTurn() {
    this.rootQ.setFromAxisAngle(Y, this.yaw - deg(this.P.turn));
    this.fwd.set(0, 0, 1).applyQuaternion(this.rootQ);
    this.left.set(1, 0, 0).applyQuaternion(this.rootQ);
    this.footQ.setFromAxisAngle(Y, this.yaw - deg(this.P.turn) * LEGS);
    this.footFwd.set(0, 0, 1).applyQuaternion(this.footQ);
    this.legLeft.set(1, 0, 0).applyQuaternion(this.footQ);
    for (const f of this.feet) f.hipAl = _u.copy(f.hipOff).applyQuaternion(this.footQ).dot(this.tf);
  }

  // ------------------------------------------------------------------ the floor along the travel axis
  // height at index i (cm from the start point): the floor is sampled once, outward from the start, each ray
  // starting a little above the previous height (so it follows stairs and never jumps onto a ceiling)
  _H(i) {
    i = clamp(i, -3000, 3000);
    const pos = i >= 0, arr = pos ? this._hp : this._hn, k = pos ? i : -i - 1;
    if (!pos && !this._hp.length) this._H(0);
    while (arr.length <= k) {
      const j = arr.length, idx = pos ? j : -j - 1, prev = j ? arr[j - 1] : pos ? this._h0 : this._hp[0];
      const al = (this._i0 + idx) * CM;
      const g = this.groundFn(this.tf.x * al + this.tl.x * this._lat0, this.tf.z * al + this.tl.z * this._lat0, prev + 1.0, this._g);
      arr.push(g.hit === false ? prev : g.y);
    }
    return arr[k];
  }
  // floor height under a point `al` metres along the travel axis
  h(al) { return this._H(Math.round(al / CM) - this._i0); }
  // the same floor averaged over P.incline (twice: a triangle window): stairs become a smooth ramp
  _I(i) {
    const n = Math.max(1, Math.round(this.P.incline / CM));
    if (n !== this._incN) { this._inc.clear(); this._top.clear(); this._tops.clear(); this._incN = n; }
    let v = this._inc.get(i);
    if (v === undefined) {
      v = 0;
      for (let j = -(n - 1); j <= n - 1; j++) v += (n - Math.abs(j)) * this._H(i + j);
      v /= n * n;
      this._inc.set(i, v);
    }
    return v;
  }
  inc(al) {
    const x = al / CM - this._i0, i = Math.floor(x), fr = x - i;
    return this._I(i) * (1 - fr) + this._I(i + 1) * fr;
  }
  // how far the real floor stands above that smooth line nearby (stairs: half a rise, at the noses; flat floor: 0),
  // averaged so it changes gently where stairs begin and end
  _T(i) {
    let v = this._top.get(i);
    if (v === undefined) {
      const m = Math.max(1, this._incN >> 1);
      v = 0;
      for (let j = -m; j <= m; j++) v = Math.max(v, this._H(i + j) - this._I(i + j));
      this._top.set(i, v);
    }
    return v;
  }
  _Ts(i) {
    let v = this._tops.get(i);
    if (v === undefined) {
      const m = Math.max(1, this._incN >> 1);
      v = 0;
      for (let j = -m; j <= m; j++) v += this._T(i + j);
      v /= 2 * m + 1;
      this._tops.set(i, v);
    }
    return v;
  }
  // the smooth line that touches the floor from above: over stairs, the straight line through the step noses (what
  // a plank sliding up the stairs rests on)
  env(al) {
    const x = al / CM - this._i0, i = Math.floor(x), fr = x - i;
    this._I(i);
    return (this._I(i) + this._Ts(i)) * (1 - fr) + (this._I(i + 1) + this._Ts(i + 1)) * fr;
  }
  // the stair step (or flat stretch) under `al`: its height, its ends, and where on it an ankle may be so the foot
  // is fully on it (heel clear of the edge behind, toes of the edge / back from the riser ahead)
  tread(al) {
    const P = this.P, i = Math.round(al / CM) - this._i0, h0 = this._H(i), N = 250;
    let j1 = 1; while (j1 < N && Math.abs(this._H(i + j1) - h0) < 0.04) j1++;
    let j0 = 1; while (j0 < N && Math.abs(this._H(i - j0) - h0) < 0.04) j0++;
    const e1 = j1 < N ? (i + j1 - 0.5 + this._i0) * CM : Infinity, e0 = j0 < N ? (i - j0 + 0.5 + this._i0) * CM : -Infinity;
    const riser = j1 < N && this._H(i + j1) > h0;
    let lo = e0 + P.heel + 0.03, hi = e1 - (riser ? P.toe + P.riserGap : P.toe - 0.04);
    if (lo > hi) lo = hi = (lo + hi) / 2;
    // (a step that lies wholly outside the walkable stretch is no place to stand)
    const off = hi < this.minAlong || lo > this.maxAlong;
    lo = Math.max(lo, this.minAlong); hi = Math.min(hi, this.maxAlong);
    return { h: h0, e0, e1, lo, hi: Math.max(lo, hi), off };
  }
  // The line a foot travels along in the air, with its ankle over `al`: the floor's smooth upper line (over stairs,
  // the straight line through the step noses) under its toes and heel, so it clears every riser and edge on the
  // way, in either direction, without hopping from step to step.
  swingLine(al) { return Math.max(this.env(al + this.P.toe), this.env(al - this.P.heel)) + 0.02; }
  // places a foot could land near `raw`: on the step under it, or on the one before / after
  spots(raw) {
    raw = clamp(raw, this.minAlong, this.maxAlong);
    const T = this.tread(raw), out = [{ al: clamp(raw, T.lo, T.hi), h: T.h, lo: T.lo, hi: T.hi }];
    for (const e of [T.e1 + 0.03, T.e0 - 0.03]) {
      if (!Number.isFinite(e) || e < this.minAlong - 0.3 || e > this.maxAlong + 0.3) continue;
      const N = this.tread(e);
      if (!N.off) out.push({ al: clamp(raw, N.lo, N.hi), h: N.h, lo: N.lo, hi: N.hi });
    }
    return out;
  }

  // ------------------------------------------------------------------ what the legs can do
  // the pelvis line: the smooth floor + standing height - crouch
  yLine(a) { return this.inc(a) + this.hipsY - this.P.crouch - this.low; }
  // a leg from the body at `a` to a foot at (p, hp): dx (foot ahead of its hip), dy (hip above the ankle), and
  // `need`: how far the pelvis would have to come down for the leg to reach (< 0: it reaches with room to spare).
  // A foot behind the hip rises onto its toes, which reaches a little further.
  _leg(f, a, p, hp) {
    const dx = p - (a + f.hipAl), dy = this.yLine(a) + f.hipOff.y - (hp + this.ankleY);
    const toes = 0.08 * sm((-dx - 0.08) / 0.3) * clamp(this.P.heelLift / 50, 0, 1.2);
    const Lm = this.legLen * 0.974 + toes;
    _L.dx = dx; _L.dy = dy;
    _L.need = Math.abs(dx) < Lm ? dy - Math.sqrt(Lm * Lm - dx * dx) : dy + (Math.abs(dx) - Lm) * 3;
    return _L;
  }
  // how well foot f at (p, hp) works with the body at `a` (>= 0: fine). o: where the other foot stands (the sag
  // that helps a stretched leg must not push the other knee too high).
  // comfy: ask for the comfortable knee height (a step is planned with it) instead of the hard limit.
  margin(f, a, p, hp, o, of, comfy = 0, patience = this.patience) {
    const P = this.P, hipMin = P.hipAbove - 0.1;
    let allow = patience;
    if (o) { const dyo = this.yLine(a) + of.hipOff.y - (o.h + this.ankleY); allow = Math.min(allow, Math.max(0, dyo - hipMin - 0.01)); }
    const L = this._leg(f, a, p, hp), M = this._m;
    M.stretch = allow - L.need; M.hip = L.dy - hipMin - comfy * 0.1; M.front = P.frontReach - L.dx; M.rear = L.dx + P.stepBack;
    return Math.min(M.stretch, M.hip, M.front, M.rear);
  }
  // clearly not working (beyond what a moment's patience covers): the foot has to move
  broken(f, a, o, of) {
    this.margin(f, a, f.al, f.h, o, of);
    const M = this._m;
    return Math.min(M.stretch + 0.02, M.hip + 0.1, M.front + 0.15, M.rear + 0.05);
  }
  // the stretch of body positions [lo, hi] around `a` in which foot f at (p, hp) works; m: its margin at `a`
  footRange(f, a, p, hp, o, of) {
    const M = (x) => this.margin(f, x, p, hp, o, of), m = M(a);
    let c = a;
    if (m < 0) { // not here: the nearest place where it does
      let found = false;
      for (let s = 0.02; s <= 0.9 && !found; s += 0.02) for (const sg of [1, -1]) if (M(a + sg * s) >= 0) { c = a + sg * s; found = true; break; }
      if (!found) return { lo: a, hi: a, m };
    }
    const edge = (sg) => {
      let x = c; while (Math.abs(x - c) < 1.5 && M(x + sg * 0.03) >= 0) x += sg * 0.03;
      let y = x + sg * 0.03;
      for (let k = 0; k < 7; k++) { const z = (x + y) / 2; if (M(z) >= 0) x = z; else y = z; }
      return x;
    };
    return { lo: edge(-1), hi: edge(1), m };
  }
  // where the other foot stands (or will land)
  _spot(f) { return f.stepping ? { al: f.toAl, h: f.toH } : { al: f.al, h: f.h }; }
  // where the body may be, given its feet
  range(a) {
    let lo = -Infinity, hi = Infinity;
    for (let i = 0; i < 2; i++) {
      const f = this.feet[i], of = this.feet[1 - i], o = this._spot(of);
      if (!f.stepping) {
        const r = this.ranges[i] = this.footRange(f, a, f.al, f.h, o, of);
        lo = Math.max(lo, r.lo); hi = Math.min(hi, r.hi);
      } else {
        this.ranges[i] = null;
        if (f.t > 0.25) { // on its way down: the body should be where that works
          const r = this.footRange(f, a, f.toAl, f.toH, o, of), s = (1 - f.t) * 0.35;
          lo = Math.max(lo, r.lo - s); hi = Math.min(hi, r.hi + s);
        }
      }
    }
    if (lo > hi) lo = hi = (lo + hi) / 2;
    this.lo = lo; this.hi = hi;
  }

  // ------------------------------------------------------------------ setup
  _world(al, lat, y, out) { return out.set(this.tf.x * al + this.tl.x * lat, y, this.tf.z * al + this.tl.z * lat); }
  // stand still at a ground point, feet a little apart on valid spots
  place(p) {
    const a = p.dot(this.tf);
    this._i0 = Math.round(a / CM); this._lat0 = p.dot(this.tl); this._h0 = this.groundFn(p.x, p.z, p.y, this._g).y; // p.y: just above the floor
    this._hp.length = 0; this._hn.length = 0; this._inc.clear(); this._top.clear(); this._tops.clear();
    this.body.pos.copy(p).setY(0); this.body.vel.set(0, 0, 0);
    this.gRaw = this.h(a); this.gBody = this.inc(a);
    this.sag = this.sagV = 0; this.fix.set(0, 0, 0);
    for (const f of this.feet) {
      const T = this.tread(a);
      f.al = clamp(a + (f.side > 0 ? -0.04 : -0.22), T.lo, T.hi); f.h = T.h; f.lat = this._lat0 + f.side * this.P.stanceWidth;
      f.stepping = false;
      this._world(f.al, f.lat, f.h, f.plant); f.pos.copy(f.plant);
    }
    this.pelvis.copy(this.body.pos); this.pelvis.y = this.pelvisY = this.yLine(a);
  }

  // where foot f should land for a step in direction dir (+1 forward, -1 back) with the body at aL when it lands
  // (it is at `a` now). nextStep: only a spot on another stair step that is already comfortably within reach.
  pickSpot(f, of, dir, a, aL, nextStep) {
    const P = this.P, o = { al: of.al, h: of.h };
    const raw = aL + (dir > 0 ? P.stepFront : -(P.stepBack - 0.12));
    const cur = this.margin(f, aL, f.al, f.h, o, of);
    let best = null, bestScore = -Infinity;
    for (const c of this.spots(raw)) {
      const same = Math.abs(c.h - f.h) < 0.1;
      if (nextStep && (same || (c.al - f.al) * dir <= 0)) continue; // (the next step is the one ahead, not the one behind)
      if (same && Math.abs(c.al - f.al) < 0.04) continue; // (that is where it stands)
      // with the foot there: this leg, and the other one (its sag allowance depends on this foot)
      const mL = Math.min(this.margin(f, aL, c.al, c.h, o, of), this.margin(of, aL, o.al, o.h, c, f));
      let score;
      if (nextStep) {
        // possible from where the body is now, comfortable where it will be when the foot lands
        const mO = this.margin(of, a, o.al, o.h, c, f);
        this.margin(f, a, c.al, c.h, o, of);
        const mN = Math.min(mO, this._m.stretch, this._m.hip, this._m.front + 0.12, this._m.rear);
        const mC = this.margin(f, aL, c.al, c.h, o, of, 1);
        if (mN < 0.01 || mL < 0.02 || mC < 0.02) continue;
        score = mC;
      } else if (mL >= 0) {
        const r = this.footRange(f, aL, c.al, c.h, o, of), go = dir > 0 ? r.hi - aL : aL - r.lo;
        if (go < 0.08) continue; // (it would have to step again at once)
        score = 10 + go;
      } else score = mL;
      if (score > bestScore) { bestScore = score; best = c; }
    }
    if (best && !nextStep && bestScore < 10 && bestScore < cur + 0.03) return null; // nothing better than where it stands
    // two feet on one stair step do not stand side by side: this one keeps ahead of / behind the other, on
    // whichever side of it there is more room
    if (best && Math.abs(best.h - o.h) < 0.1 && Number.isFinite(best.lo) && Number.isFinite(best.hi)) {
      const gap = Math.min(0.12, (best.hi - best.lo) * 0.6);
      if (best.hi - o.al > o.al - best.lo) best.lo = Math.min(best.hi, o.al + gap); else best.hi = Math.max(best.lo, o.al - gap);
      best.al = clamp(best.al, best.lo, best.hi);
    }
    return best;
  }

  // Continuous travel on stairs: the spot on the stair step BEYOND the one the other foot stands on (the foot passes
  // it: one foot per step, like walking a staircase), if both legs can do that with the body at aL when it lands.
  skipSpot(f, of, dir, aL) {
    if ((of.al - f.al) * dir <= 0 || Math.abs(of.h - f.h) < 0.1) return null; // (the other foot is not a step ahead)
    const P = this.P, T = this.tread(of.al), e = dir > 0 ? T.e1 + 0.03 : T.e0 - 0.03;
    if (!Number.isFinite(e)) return null;
    const N = this.tread(e);
    if (N.off || Math.abs(N.h - of.h) < 0.1) return null;
    const raw = aL + (dir > 0 ? P.stepFront : -(P.stepBack - 0.12));
    const c = { al: clamp(raw, N.lo, N.hi), h: N.h, lo: N.lo, hi: N.hi }, o = { al: of.al, h: of.h };
    // (judged with the full rear-foot patience: what the arms allow by then is not known yet)
    return Math.min(this.margin(f, aL, c.al, c.h, o, of, 0, P.stepStrain), this.margin(of, aL, o.al, o.h, c, f, 0, P.stepStrain)) >= 0.02 ? c : null;
  }
  // How long a step takes.
  //  - Distance: a small correction is a quick flick, a step onto another stair step (or past it) takes longer.
  //  - Quick input: a foot that landed a moment ago and already has to go again, or a body that has just turned
  //    round, steps briskly (up to P.stepQuick shorter). `urgent` (0..1) forces that (a change of mind in mid-air).
  //  - Load: only when it travels slowly and steadily (pushing into the pile) are the steps heavy and slow.
  stepDur(f, dAl, dH, v, urgent = 0) {
    const P = this.P, L = Math.abs(dAl) + 1.2 * Math.abs(dH);
    const far = L < 0.55 ? 0.5 + 0.5 * L / 0.55 : Math.min(1.7, 1 + 0.28 * (L - 0.55) / 0.5);
    const justLanded = 1 - clamp((this.time - f.landed - 0.12) / 0.5, 0, 1);
    const justTurned = 1 - clamp((this.time - this.flipT - 0.15) / 0.7, 0, 1);
    const quick = Math.max(urgent, justLanded, justTurned);
    const steady = (1 - quick) * (1 - clamp((Math.abs(v) - 0.3) / 0.4, 0, 1));
    // (however quick, a foot needs time for the way it has to go: about 0.2 s for a flick, 0.4 s up a stair step)
    return clamp(P.stepTime * far * (1 - 0.3 * Math.min(Math.abs(v) / 1.2, 1)) * (1 - P.stepQuick * quick) * (1 + 0.35 * this.effort * P.struggle * steady),
      0.14 + 0.26 * Math.min(L, 1.6), 0.95);
  }
  // A foot in the air goes for a new spot, from where it is now (the body turned round, or stopped short of where a
  // long step was going). It does not stop first: it keeps the speed it has and is bent toward the new spot, in
  // the time that distance needs.
  retarget(f, dir, a, aL, v) {
    const of = this.feet[f === this.feet[0] ? 1 : 0], tf = this.tf;
    const al0 = f.al, h0 = f.h;
    f.al = f.pos.dot(tf); f.h = this.h(f.al); // (pickSpot measures from where the foot is)
    const spot = this.pickSpot(f, of, dir, a, aL, false);
    f.al = al0; f.h = h0;
    if (!spot) return false;
    f.fromAl = f.pos.dot(tf); f.fromLat = f.pos.dot(this.tl); f.fromH = f.pos.y;
    f.toAl = spot.al; f.toH = spot.h; f.lo = spot.lo; f.hi = spot.hi; f.dir = dir;
    f.dur = this.stepDur(f, f.toAl - f.fromAl, f.toH - f.fromH, v, 1);
    const far = Math.abs(f.toAl - f.fromAl);
    f.v0 = clamp(f.vAl * f.dur / (1 + this.P.stepEase), -1.5 * far - 0.3, 1.5 * far + 0.3); // (the speed it has, in the step's own clock)
    f.t = 0; f.dirF = Math.sign(f.toAl - f.fromAl) || 1; f.air = true; f.skip = false;
    return true;
  }

  // g: { face, grips[2], normal (board +X, away from the character), up (board +Y), vel, push (m/s of the drag that
  // the board's limits are holding back), bob (m the board is above its own smooth line, if it bobs) }
  simulate(dt, g) {
    const P = this.P, b = this.body, tf = this.tf;
    this.time += dt;
    this.setTurn();
    this.effort = damp(this.effort, clamp(this.effortIn, 0, 1), 4, dt);
    this.shakeT += dt * P.trembleFreq; // the shake's clock runs at its own rate (a change of rate never jumps)
    this.breath += dt * 6.283 * (0.35 + 0.5 * this.effort * P.struggle); // breathing: faster under load (a running phase, so a change of pace never jumps)
    // head too close to the board: 0..1 straightens up and backs off, 1..2 also bends the legs
    const dErr = P.headClear - 0.03 - this.headD;
    this.duck = clamp(this.duck + dErr * (dErr > 0 ? 4 : 2) * dt, 0, 2);
    const d1 = Math.min(this.duck, 1), d2 = Math.max(0, this.duck - 1), back = d1 * P.duckBack;
    // first of all the head tilts back (it looks up at the board coming low over it)
    this.headBack = clamp(this.headBack + (P.headClear + 0.03 - this.headD) * 12 * dt, 0, deg(36));
    this.low = P.duckCrouch * d2 + this.effort * P.struggle * 0.04;
    // the hands come before the rear foot: a sagging pelvis takes the shoulders down with it, so the sag a stretched
    // leg is allowed shrinks as the arms run out of bend (that foot then steps sooner)
    this.patience = damp(this.patience, clamp(P.stepStrain - Math.max(0, this.wristExt - (P.armBend - 0.06)) * this.armLen * 3, 0, P.stepStrain), 6, dt);

    // ---- body: wants the board's velocity plus a correction toward the relaxed hold distance. The distance is
    // measured at head height on the leaning board face, with the board on its smooth line (its bobbing over the
    // stair steps is left to the arms).
    let a = b.pos.dot(tf), v = b.vel.dot(tf);
    const slope = g.up.y > 0.2 ? g.up.dot(tf) / g.up.y : 0; // the face's travel per metre of height
    const fa = g.face.dot(tf), fy = g.face.y - (g.bob || 0);
    const frAt = (x) => fa + slope * clamp(this.yLine(x) + this.headUp - fy, -1, 1.2);
    const bF = g.vel.dot(tf);
    // (and it steps closer when its arms are stretched: the board bobbing up, the hips sagging in a lunge; else the
    // board, which waits for the arms, and the body, content with its distance, would wait for each other)
    const D0 = frAt(a) - a, reach = (this.wristExt - (P.armBend - 0.07)) * this.armLen * 1.5;
    // (but not into the board with its head)
    let vDes = P.follow * Math.max(D0 - P.hold - back, Math.min(reach, D0 - P.holdMin - 0.02, (this.headD - 0.02) * 2)) + bF;
    // The board is being dragged on but waits for the body (g.push: the speed its limits took away): the body
    // comes along, as close as the board and its head allow; dragged back onto the body, it backs away.
    const push = clamp(g.push || 0, -0.6, 0.6), wish = vDes + push;
    if (push > 0) vDes = Math.max(vDes, Math.min(wish, P.follow * Math.min(D0 - P.holdMin - 0.01, (this.headD - 0.02) * 2) + bF));
    else vDes = wish;
    this.des = Math.abs(wish) > (this.des ? 0.04 : 0.08) ? Math.sign(wish) : 0; // which way it wants to go
    if (this.des && this.des !== this.lastDes) { if (this.lastDes) this.flipT = this.time; this.lastDes = this.des; } // (it turned round)
    // (its top speed settles at the pace its steps can keep up: each time it has to wait for a foot the cap comes
    // down a little, and it creeps back up while the going is free; so it travels steadily instead of in surges)
    vDes = clamp(vDes, -Math.min(P.backSpeed, this.cap), Math.min(P.maxSpeed, this.cap));
    // it stays where its feet allow: the speed fades out toward the ends of that stretch
    this.range(a);
    const vT = clamp(vDes, Math.min(0, -6 * (a - this.lo)), Math.max(0, 6 * (this.hi - a)));
    const am = vT !== vDes ? 14 : P.accel;
    const top = Math.max(P.maxSpeed, P.backSpeed), easy = Math.min(top, 0.65); // (it sets off at an easy pace)
    this.cap = vT !== vDes && this.des ? Math.max(0.3, this.cap - 1.2 * dt)
      : this.des ? Math.min(top, this.cap + 0.1 * dt) : this.cap + clamp(easy - this.cap, -1.5 * dt, 1.5 * dt);
    v += clamp(vT - v, -am * dt, am * dt);
    a += v * dt;
    this.pace = damp(this.pace, v, 2.5, dt);
    // sideways the body follows the board's centre line
    let lat = b.pos.dot(this.tl);
    lat += (g.face.dot(this.tl) - lat) * (1 - Math.exp(-P.follow * dt));
    this._world(a, lat, 0, b.pos); b.vel.copy(tf).multiplyScalar(v);
    this.gRaw = this.h(a); this.gBody = this.inc(a);
    // what the board may do (main.js): its face stays between holdMin and holdMax from the body
    const fr = frAt(a), k = 1 - slope * (this.inc(fa + 0.1) - this.inc(fa - 0.1)) / 0.2;
    this.D = fr - a; this.faceOff = fr - fa;
    this.bandLo = (P.holdMin - this.D) / k; this.bandHi = (P.holdMax + back - this.D) / k;
    // ... and no further than keeps the arms bent (measured on the last pose; the board bobs over the stair steps
    // and the hips sag, both of which stretch them)
    // ... and no closer than leaves the head room (it needs a moment to tilt back / straighten up when the board
    // comes at it quickly)
    this.bandLo = Math.max(this.bandLo, -(this.headD - 0.015) * 1.2);
    this.bandHi = Math.max(this.bandLo, Math.min(this.bandHi, (P.armBend - this.wristExt) * this.armLen * 1.5));

    // ---- feet
    for (const f of this.feet) {
      if (!f.stepping) continue;
      f.t += dt / f.dur;
      if (f.t >= 1) {
        f.al = f.toAl; f.lat = f.toLat; f.h = f.toH; f.stepping = false; f.landed = this.time; this.lastFoot = f;
        continue;
      }
      // the body turned round in mid-step: the foot goes for a new spot, from where it is now
      // (only when the BOARD has turned round: it moves, or is being dragged, the other way. The body's own small
      // corrections do not count, or lifting a foot, which changes how the arms and legs sit, could send that
      // same foot back down again, for ever)
      if (f.t < 0.8 && this.des && this.des !== f.dir && (bF * this.des > 0.1 || push * this.des > 0.1) && (Math.sign(v) === this.des || Math.abs(v) < 0.2)) {
        this.retarget(f, this.des, a, clamp(a + v * f.dur * 0.6, this.lo, this.hi), v);
      } else if (f.skip && f.t < 0.6) {
        // a step past the other foot needs the body to keep coming: if it will not get there, the foot is put down
        // on the nearer step after all
        const of = this.feet[f === this.feet[0] ? 1 : 0], aL = a + v * f.dur * (1 - f.t);
        if (this.margin(f, aL, f.toAl, f.toH, { al: of.al, h: of.h }, of, 0, P.stepStrain) < -0.04) this.retarget(f, f.dir, a, aL, v);
      }
      // re-aim while in the air (the body may have changed speed), staying on the step it chose
      if (f.t < 0.7) {
        const raw = a + v * f.dur * (1 - f.t) + (f.dir > 0 ? P.stepFront : -(P.stepBack - 0.12));
        f.toAl = damp(f.toAl, clamp(raw, f.lo, f.hi), 8, dt);
        f.toLat = damp(f.toLat, lat + f.side * P.stanceWidth, 8, dt);
      }
    }
    if (!this.feet[0].stepping && !this.feet[1].stepping) {
      if (!this.ranges[0] || !this.ranges[1]) this.range(a); // (a foot has just landed)
      let pick = null, dir = 0, spot = null, skip = false;
      const R = this.ranges, des = this.des;
      if (des) {
        // the foot whose leg runs out first in the direction of travel (equal: the one that did not step last)
        const rem = (r) => (des > 0 ? r.hi - a : a - r.lo), r0 = rem(R[0]), r1 = rem(R[1]);
        const i = r0 < r1 - 0.03 ? 0 : r1 < r0 - 0.03 ? 1 : this.lastFoot === this.feet[0] ? 1 : 0;
        const f = this.feet[i], of = this.feet[1 - i];
        const aL = clamp(a + v * P.stepTime, R[1 - i].lo, R[1 - i].hi);
        if (Math.min(r0, r1) < 0.02 + Math.abs(v) * P.lead) {
          pick = f; dir = des;
          // travelling steadily: straight on to the step beyond the other foot's
          // (its pace over the last moments: the body slows for an instant as a leg runs out, which is not stopping)
          if (Math.abs(this.pace) >= P.skipSpeed && Math.sign(this.pace) === des && Math.abs(vDes) >= P.skipSpeed) {
            spot = this.skipSpot(f, of, des, clamp(a + this.pace * P.stepTime * 1.6, R[1 - i].lo, R[1 - i].hi));
            skip = !!spot; this.skipTry = (this.skipTry || 0) + 1; if (skip) this.skips = (this.skips || 0) + 1;
          }
          if (!spot) spot = this.pickSpot(f, of, dir, a, aL, false);
        }
        // stairs: the next step is within reach: the leading foot goes now, the other stays as long as its leg allows
        else if (Math.abs(f.h - of.h) < 0.1) {
          const aN = clamp(a + v * P.stepTime * 1.2, this.lo, this.hi);
          for (const c of this.lastFoot === f ? [of, f] : [f, of]) { // (the one that did not step last first: the feet take turns)
            spot = this.pickSpot(c, c === f ? of : f, des, a, aN, true);
            if (spot) { pick = c; dir = des; break; }
          }
        }
      }
      if (!spot) {
        // a foot that does not work where it is (it has had time to settle): to the best spot there is
        let worst = 0;
        for (let i = 0; i < 2; i++) {
          const f = this.feet[i], of = this.feet[1 - i], m = this.broken(f, a, { al: of.al, h: of.h }, of);
          if (m < worst && this.time - f.landed > 0.25) { worst = m; pick = f; dir = f.al < a ? 1 : -1; }
        }
        if (pick) spot = this.pickSpot(pick, this.feet[pick === this.feet[0] ? 1 : 0], dir, a, a, false);
      }
      // Standing still for a moment with both feet under or ahead of the hips (sitting back, as if the load were
      // about to tip it over): one foot goes back behind the hips, onto the lower stair step if need be, so it
      // stands braced with its weight forward.
      this.rest = des || Math.abs(v) > 0.05 ? 0 : this.rest + dt;
      if (!spot && this.rest > 0.35) {
        const f0 = this.feet[0], f1 = this.feet[1];
        const d0 = f0.al - (a + f0.hipAl), d1 = f1.al - (a + f1.hipAl);
        if (Math.max(d0, d1) > -0.02 && Math.min(d0, d1) > -0.14) { // (neither is clearly behind)
          for (const f of this.lastFoot === f0 ? [f1, f0] : [f0, f1]) {
            const of = f === f0 ? f1 : f0;
            const c = this.pickSpot(f, of, -1, a, a, false);
            // (only onto a spot the leg reaches comfortably: a braced stance that needs the hips to sag a lot
            // stretches the arms, and it would soon be stepping again)
            if (c && c.al - (a + f.hipAl) < -0.16 && this.margin(f, a, c.al, c.h, { al: of.al, h: of.h }, of, 0, 0.05) >= 0) { spot = c; pick = f; dir = -1; break; }
          }
        }
      }
      // ... or with a foot high up ahead (knee near the chest): it comes back down beside the other one
      if (!spot && this.rest > 0.45) {
        for (let i = 0; i < 2 && !spot; i++) {
          const f = this.feet[i], of = this.feet[1 - i];
          if (f.h < of.h + 0.1) continue;
          this.margin(f, a, f.al, f.h, { al: of.al, h: of.h }, of, 1);
          if (this._m.hip < 0 || this._m.front < 0.18) { spot = this.pickSpot(f, of, -1, a, a, false); if (spot && spot.h < f.h - 0.1) { pick = f; dir = -1; } else spot = null; }
        }
      }
      if (pick && spot) {
        const f = pick;
        f.stepping = true; f.t = 0; f.dir = dir;
        f.fromAl = f.al; f.fromLat = f.lat; f.fromH = f.h;
        f.toAl = spot.al; f.toLat = lat + f.side * P.stanceWidth; f.toH = spot.h; f.lo = spot.lo; f.hi = spot.hi;
        f.dur = this.stepDur(f, f.toAl - f.fromAl, f.toH - f.fromH, v);
        f.dirF = Math.sign(f.toAl - f.fromAl) || 1; f.air = false; f.skip = skip; f.v0 = 0;
        this.steps++;
      }
    }
    // current foot positions (ground point under the ankle)
    for (const f of this.feet) {
      if (!f.stepping) { this._world(f.al, f.lat, f.h, f.plant); f.pos.copy(f.plant); f.vAl = 0; f.alNow = f.al; continue; }
      // The foot leaves the ground, travels along the stairs' clearance line (swingLine) and comes down on its spot,
      // plus a small arc. Going up it rises before it moves forward; going down it is over its spot before it comes
      // down. The same for a step on the flat, onto the next stair step, or past the other foot onto the one beyond.
      // The step is front-loaded, like a real one: the foot leaves quickly and slows down as it nears its spot
      // (t: the step's clock warped by P.stepEase, 1 + ease times faster at the start, 1 - ease at the end).
      const t = f.t + P.stepEase * f.t * (1 - f.t), dy = f.toH - f.fromH;
      // (a step that began in the air starts with the speed the foot had: + v0 t (1 - t)², a cubic's start slope)
      const e = f.air ? sm(t) : dy > 0.1 ? sm((t - 0.12) / 0.88) : dy < -0.1 ? sm(t / 0.88) : sm(t);
      const al = f.fromAl + (f.toAl - f.fromAl) * e + f.v0 * t * (1 - t) * (1 - t);
      // (no higher than a little above the higher end of the step: enough to clear everything between, and the
      // foot comes down softly instead of dropping onto its spot)
      const line = Math.min(this.swingLine(al), Math.max(f.fromH, f.toH) + 0.06);
      f.vAl = (al - f.alNow) / dt; f.alNow = al;
      // (the lift off the ground keeps the step's plain clock: a stretched rear leg has to fold its knee to let the
      // foot up, and that should not be snatched)
      const up = f.fromH + (line - f.fromH) * sm(f.t / 0.3), y = up + (f.toH - up) * sm((t - 0.7) / 0.3);
      const dist = Math.abs(f.toAl - f.fromAl) + Math.abs(dy);
      this._world(al, f.fromLat + (f.toLat - f.fromLat) * sm(t), y + P.stepHeight * Math.sin(Math.PI * t) * clamp(dist / 0.25, 0.4, 1), f.pos);
      this._world(f.toAl, f.toLat, f.toH, f.plant);
    }

    // ---- pelvis: on its line; it sags for a leg at full stretch (but not so far that the other knee comes too
    // high), and it rises off the line rather than squat deeper than P.squat on its lower foot (the push up onto a
    // stair step as the rear foot leaves; the lowering onto the lower one as the leading foot reaches down)
    let need = -1, allow = this.patience, hLow = Infinity;
    for (const f of this.feet) {
      const w = f.stepping ? sm((f.t - 0.3) / 0.6) : 1; // (a foot about to land counts already)
      const L = this._leg(f, a, f.stepping ? f.toAl : f.al, f.stepping ? f.toH : f.h);
      need = Math.max(need, f.stepping ? w * L.need - (1 - w) : L.need);
      allow = Math.min(allow, Math.max(0, L.dy - (P.hipAbove - 0.1) - 0.01) + (1 - w));
      hLow = Math.min(hLow, f.stepping ? f.fromH + (f.toH - f.fromH) * sm((f.t - 0.1) / 0.75) : f.h);
    }
    const line = this.yLine(a), down = -clamp(need, 0, allow);
    const offT = Math.max(down, Math.min(hLow + this.hipsY - P.crouch - this.low - P.squat - line, -need - 0.01));
    const om = -offT > this.sag ? 26 : 12; // (a leg running out of length cannot wait)
    this.sagV += (om * om * (-offT - this.sag) - 2 * om * this.sagV) * dt;
    this.sag += this.sagV * dt; // (+ = below the line, - = above it)
    const sw = this.feet.find((f) => f.stepping);
    this.sway = damp(this.sway, sw ? -sw.side * P.sway * Math.sin(Math.PI * sw.t) : 0, 10, dt);
    this.fix.multiplyScalar(Math.exp(-8 * dt));
    this.pelvisY = this.yLine(a) - this.sag;
    this.pelvis.copy(b.pos).addScaledVector(this.tl, this.sway).add(this.fix);
    this.pelvis.y = this.pelvisY + this.fix.y;
    const spread = (this.feet[0].pos.dot(tf) - this.feet[1].pos.dot(tf));
    this.twist = damp(this.twist, -deg(P.twist) * clamp(spread / 0.5, -1.4, 1.4), 8, dt);
    this.roll = damp(this.roll, sw ? -sw.side * deg(P.roll) * Math.sin(Math.PI * sw.t) : 0, 14, dt);
    let leanT = clamp(deg((P.leanBase + P.leanSpeed * v + this.effort * P.struggle * 12) * (1 - 0.8 * d1) - d1 * P.duckLean), deg(-30), deg(40));
    // The board bobs over the stair steps while the body glides: when it is low, its leaning face comes close to the
    // head. The spine leans only as far forward as keeps the head clear of it (so it straightens up, even leans back
    // a little, while the board is low, and leans into it again as the board rises).
    {
      const nx = -g.normal.dot(tf), ny = -g.normal.y; // the face's normal, toward the character
      // (measured against where the board will be in a moment: it comes down its ramp quickly; the head's own tilt
      // covers the last few cm)
      const tau = 0.15, fx2 = fa + (bF - v) * tau, fy2 = g.face.y + g.vel.y * tau;
      const clear = (th) => nx * (a + this.headUp * Math.sin(th) - fx2) + ny * (this.pelvisY + this.headUp * Math.cos(th) - fy2) - (P.headClear - 0.03); // (the head tilts back for the rest: it looks up at the board)
      const lo = deg(-14);
      if (clear(leanT) < 0) {
        if (clear(lo) < 0) leanT = lo;
        else { let x = lo, y = leanT; for (let k = 0; k < 10; k++) { const z = (x + y) / 2; if (clear(z) >= 0) x = z; else y = z; } leanT = x; }
      }
    }
    this.leanV += (81 * (leanT - this.lean) - 18 * this.leanV) * dt;
    this.lean += this.leanV * dt;
  }

  // pose the skeleton from the simulated state. The hands come first: if one cannot reach its grip, the pelvis is
  // moved by the shortfall and the body is posed again (the correction then fades out by itself).
  pose(g) {
    this.poseOnce(g);
    for (let k = 0; k < 3 && this.handErr > 0.0005; k++) {
      _u.copy(this.short).addScaledVector(this.tl, -this.short.dot(this.tl));
      const l = _u.length();
      if (l > 0.15) _u.multiplyScalar(0.15 / l);
      this.fix.add(_u); this.pelvis.add(_u);
      this.poseOnce(g);
    }
  }

  poseOnce(g) {
    const P = this.P, rig = this.rig, R = rig.root, t = this.shakeT; // (t: the shake's own clock, see simulate)
    // struggle: e = effort (items pushing back), a = how much it shakes (a little even when only holding)
    const e = this.effort * P.struggle, a = P.tremble * (0.15 + 0.85 * this.effort);
    R.position.copy(this.body.pos);
    R.quaternion.copy(this.rootQ);
    rig.reset();
    const B = (n) => rig.get(n);
    // hips: position (+ tremble) and twist / roll
    _p.copy(this.pelvis);
    _p.y += 0.01 * a * wob(t, 1, 8);
    _p.addScaledVector(this.left, 0.008 * a * wob(t, 2, 6));
    rig.setWorldPos(B('Hips'), _p);
    const hipYaw = deg(P.turn) * (1 - LEGS); // the hips turn back toward the travel axis; the spine takes it up again
    _qm.setFromEuler(_e.set(0, hipYaw + this.twist + deg(3) * a * wob(t, 3, 5), this.roll + deg(2) * a * wob(t, 4, 7), 'YXZ'));
    rig.setWorldQuat(B('Hips'), _q.copy(this.rootQ).multiply(_qm).multiply(rig.rest.get(B('Hips')).wq));
    // spine: lean spread over three bones (+ breathing and tremble), twisted back so the shoulders stay square
    const breathe = deg(1.5 + 2 * e) * Math.sin(this.breath);
    _qm.setFromEuler(_e.set((this.lean + breathe) / 3 + deg(1.5) * a * wob(t, 5, 11), -(this.twist + hipYaw) / 3 + deg(1.5) * a * wob(t, 6, 9),
      -this.roll * 0.4 + deg(1.5) * a * wob(t, 7, 10), 'YXZ'));
    rig.modelRotToWorld(_qm, _q);
    for (const n of ['Spine', 'Spine1', 'Spine2']) rig.rotateWorld(B(n), _q);
    // shoulders shrug with effort
    for (const [n, sd] of [['LeftShoulder', 1], ['RightShoulder', -1]]) {
      _qm.setFromAxisAngle(Z, sd * deg(12) * e);
      rig.modelRotToWorld(_qm, _q);
      rig.rotateWorld(B(n), _q);
    }
    // head: roughly level, bowed with effort, shaking a little
    _qm.setFromEuler(_e.set(-this.lean * 0.45 + deg(10) * e - this.headBack / 2 + deg(3) * a * wob(t, 8, 9), deg(4) * a * wob(t, 9, 6), 0, 'YXZ'));
    rig.modelRotToWorld(_qm, _q);
    rig.rotateWorld(B('Neck'), _q);
    rig.rotateWorld(B('Head'), _q);

    // arms onto the board (the grips are fixed spots on it)
    let err = 0, ext = 0, wext = 0;
    const reachR = this.armLen + P.palmLen * 0.9;
    this.short.set(0, 0, 0);
    this.feet.forEach((f, i) => {
      const grip = g.grips[i];
      B(f.n + 'Arm').getWorldPosition(_p);
      ext = Math.max(ext, _p.distanceTo(grip) / reachR);
      // fingers: between the board's up axis and the forearm's continuation on the board plane (relaxed wrist)
      // (the forearm's line on the board fades out as the arm comes square onto it, where it has no direction, and
      // it never turns the fingers downward: no flips)
      _fa.subVectors(grip, _p);
      _fa.multiplyScalar(1 / (_fa.length() || 1));
      _fa.addScaledVector(g.normal, -_fa.dot(g.normal));
      const fu = _fa.dot(g.up);
      if (fu < 0) _fa.addScaledVector(g.up, -fu);
      _f.copy(g.up).multiplyScalar(1.15 - P.wristFollow).addScaledVector(_fa, P.wristFollow).addScaledVector(this.left, f.side * 0.25).normalize();
      _wrist.copy(grip).addScaledVector(_f, -P.palmLen).addScaledVector(g.normal, -P.palmDepth);
      _pole.copy(_p).addScaledVector(DOWN, 0.5).addScaledVector(this.left, f.side * (P.elbowOut + 0.15 * e))
        .addScaledVector(this.fwd, -0.25).addScaledVector(DOWN, 0.06 * a * wob(t, 10 + i, 8));
      wext = Math.max(wext, _p.distanceTo(_wrist) / this.armLen);
      rig.twoBone(B(f.n + 'Arm'), B(f.n + 'ForeArm'), B(f.n + 'Hand'), _wrist, _pole, BACK);
      rig.orient(B(f.n + 'Hand'), f.finger, DOWN, _f, g.normal);
      B(f.n + 'Hand').getWorldPosition(_hand);
      const miss = _hand.distanceTo(_wrist);
      if (miss > err) { err = miss; this.short.subVectors(_wrist, _hand); }
      this.debug.grips[i].copy(grip); this.debug.wrists[i].copy(_wrist);
    });
    this.handErr = err;
    this.armExt = ext; this.wristExt = wext; // shoulder to grip / to the wrist's place, as a share of the arm's reach
    // head clearance from the board's near face (a plane; its normal toward the character is -g.normal)
    let hd = Infinity;
    for (const n of ['Head', 'HeadTop_End']) {
      B(n).getWorldPosition(_p);
      hd = Math.min(hd, -_u.subVectors(_p, g.face).dot(g.normal) - (n === 'Head' ? 0.12 : 0.04));
    }
    this.headD = hd;

    // legs onto the feet
    let pen = 0;
    this.feet.forEach((f, i) => {
      B(f.n + 'UpLeg').getWorldPosition(_hip);
      _t.copy(f.pos); _t.y += this.ankleY; // the ankle with the foot flat
      // a foot trailing behind the hip with its leg stretched stands on its toes: the heel rises about the ball of
      // the foot (fades out as the foot leaves the ground, back in before it lands)
      const behind = _u.subVectors(_hip, _t).setY(0).dot(this.tf), stretch = _hip.distanceTo(_t) / this.legLen;
      const air = f.stepping ? Math.max(f.air ? 0 : 1 - sm(f.t / 0.3), sm((f.t - 0.7) / 0.3)) : 1;
      const phi = deg(P.heelLift) * sm((behind - 0.08) / 0.3) * sm((stretch - 0.8) / 0.18) * air;
      if (phi > 1e-4) {
        const c = Math.cos(phi), s = Math.sin(phi), ax = this.ballX, ay = this.ballY;
        _t.addScaledVector(this.footFwd, ax - (ax * c - ay * s));
        _t.y += (ax * s + ay * c) - ay;
      }
      // the knee is a hinge across the legs' facing: it bends at right angles to that axis and to the hip-ankle line
      // (so it never swings out sideways, wherever the foot is), plus a slight turn-out
      _u.subVectors(_t, _hip).normalize();
      _pole.crossVectors(_u, this.legLeft);
      if (_pole.lengthSq() < 1e-6) _pole.copy(this.footFwd);
      _pole.normalize().addScaledVector(this.legLeft, f.side * (0.1 + 0.06 * e) + 0.05 * a * wob(t, 12 + f.side, 9)).add(_hip);
      rig.twoBone(B(f.n + 'UpLeg'), B(f.n + 'Leg'), B(f.n + 'Foot'), _t, _pole, Z, 0.986); // (never quite straight: a straight leg snaps its knee when the foot lifts)
      B(f.n + 'Foot').getWorldPosition(_p);
      this.footErr[i] = _p.distanceTo(_t);
      // foot: turned a little less than the body. On the ground it is flat (plus the heel lift). In the air it hangs
      // from the shin with a relaxed ankle (toes down behind a trailing shin, nearly level under an upright one)
      // instead of staying level with the floor, and it only comes flat over the last part of the step.
      let pitch = phi;
      if (f.stepping) {
        B(f.n + 'Leg').getWorldPosition(_fa);
        _fa.subVectors(_t, _fa); // knee -> ankle
        const beta = Math.atan2(_fa.dot(this.footFwd), -_fa.y); // the shin's swing: + ankle ahead of the knee, - behind it
        const relaxed = clamp(-beta * 0.85 + deg(P.footPitch) * 0.45, deg(-25), deg(80));
        const w = (f.air ? 1 : sm(f.t / 0.3)) * (1 - sm((f.t - 0.72) / 0.28));
        pitch += (relaxed - pitch) * w;
      }
      _qm.setFromAxisAngle(X, pitch);
      rig.setWorldQuat(B(f.n + 'Foot'), _q.copy(this.footQ).multiply(_qm).multiply(rig.rest.get(B(f.n + 'Foot')).wq));
      if (phi > 1e-4) { // toes stay flat on the floor
        _qm.setFromAxisAngle(X, -phi);
        _q.copy(this.footQ).multiply(_qm).multiply(_qm.copy(this.footQ).invert());
        rig.rotateWorld(B(f.n + 'ToeBase'), _q);
      }
      // knee inside a stair step? (floor right in front of the kneecap)
      B(f.n + 'Leg').getWorldPosition(_p);
      f.kneePen = Math.min(0.3, this.h(_p.dot(this.tf) + 0.07) - (_p.y - 0.07));
      pen = Math.max(pen, f.kneePen);
      this.debug.homes[i].copy(f.plant);
    });
    this.kneePen = pen;
  }
}
