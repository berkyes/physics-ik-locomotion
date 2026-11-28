// Test hooks (headless): ?trace=<scenario> drives the board through a scripted drag (after the items have fallen)
// and measures how smooth the motion is: joint accelerations, hand / foot errors, step timing, sideways knee offset.
// ?sheet=<scenario> draws a contact sheet of stills instead (&t0=&t1=&n=&cols=&cam=x,y,z).
// &calm = no shake, &set=key:value,... overrides walker / board settings, &series=N adds every Nth frame's numbers.
import * as THREE from 'three';

export function runTrace(params, d) {
  const { walker, W, BD, BS, BX, V, rig, tick, renderer, camera, orbit, scene, LV, hooks } = d;
  const clampT = (x) => THREE.MathUtils.clamp(x, BX.min, BX.max);
  const SCEN = {
    // [seconds, target(t)] pieces; ramps are in m/s
    climb: [[4.5, (t) => clampT(0.75 + 0.5 * t)], [1.5, () => BX.max], [5, (t) => clampT(BX.max - 0.5 * t)], [1.5, () => BX.min]],
    yank: [[3, () => BX.max], [3.5, () => BX.min], [3, () => BX.max], [3.5, () => BX.min]],
    fast: [[2.5, (t) => clampT(0.75 + 1.5 * t)], [1, () => BX.max], [3, (t) => clampT(BX.max - 1.5 * t)], [1.5, () => BX.min]],
    wiggle: [[10, (t) => clampT(0.9 + 0.5 * Math.sin(t * 2.2) + 0.25 * Math.sin(t * 5.1))]],
    down: [[2.5, () => BX.max], [5, (t) => clampT(BX.max - 1.0 * t)], [1.5, () => BX.min]],
    auto: [[24, (t) => clampT(0.75 + 1.2 * Math.sin((2 * Math.PI * t) / 8))]],
    rest: [[3, () => clampT(0.75)], [3, () => clampT(1.0)], [3, () => clampT(1.25)], [3, () => clampT(1.5)], [3, () => BX.max], [3, () => clampT(0.4)], [3, () => clampT(0.0)], [3, () => clampT(-0.5)]], // stops at several places
    osc: [[3, () => clampT(+(params.get('x0') || 0.8))], [9, () => clampT(+(params.get('x1') || 0.9))]],
    creep: [[4, () => clampT(-0.5)], [26, (t) => clampT(-0.5 + Math.floor(t / 3) * 0.1 + 0.1)]], // small moves, one every 3 s
    whip: [[10, (t) => clampT(0.75 + 0.4 * Math.sin(t * 5.5) + 0.15 * Math.sin(t * 2.3))]], // fast back-and-forth
    nudge: [[10, (t) => clampT(0.75 + (Math.floor(t / 0.7) % 2 ? 0.35 : -0.05))]],          // quick small changes of mind
    self: [[30, (t) => clampT(0.95 + 1.2 * Math.sin((2 * Math.PI * t) / 8))], [4, () => BX.max], [5, () => BX.min], [54, (t) => clampT(Math.floor(t / 2.7) * 0.1)]],
  };
  const name = params.get('trace') || params.get('sheet');
  if (name === 'info') {
    // rig measurements and where the stair risers are (floor height changes along the travel axis)
    const g = { y: 0, n: new THREE.Vector3() }, edges = [];
    let y0 = d.level.ground(-2.5, LV.boardZ, 0.5, g).y, prev = y0;
    for (let x = -2.5; x <= 4.5; x += 0.005) { const y = d.level.ground(x, LV.boardZ, prev + 1.0, g).y; if (Math.abs(y - prev) > 0.02) edges.push([+x.toFixed(3), +prev.toFixed(3), +y.toFixed(3)]); prev = y; }
    const info = { hipsY: walker.hipsY, legLen: walker.legLen, ankleY: walker.ankleY, armLen: walker.armLen, headUp: walker.headUp, shoulderUp: walker.shoulderUp,
      hipOff: walker.feet[0].hipOff.toArray(), ball: [walker.ballX, walker.ballY], upLeg: rig.restLen('LeftUpLeg', 'LeftLeg'), shin: rig.restLen('LeftLeg', 'LeftFoot'), y0, edges,
      BX: [BX.min, BX.max], board: [BS.x, BS.y], prof: Array.from({ length: 80 }, (_, i) => +d.boardHeight(0.3 + i * 0.01).toFixed(3)), grip: d.grip.face.toArray(), halfH: d.halfH(), halfThick: d.halfThick };
    const out = document.createElement('pre'); out.id = 'trace'; out.textContent = JSON.stringify(info); document.body.append(out);
    return;
  }
  const sc = SCEN[name] || SCEN.climb, total = sc.reduce((a, p) => a + p[0], 0);
  const at = (t) => { let u = t; for (const [dur, f] of sc) { if (u < dur) return f(u); u -= dur; } const l = sc[sc.length - 1]; return l[1](l[0]); };
  if (params.has('calm')) W.tremble = 0;
  for (const kv of (params.get('set') || '').split(',').filter(Boolean)) { const [k, v] = kv.split(':'); (k in W ? W : BD)[k] = +v; }
  for (let i = 0; i < (params.has('nofall') ? 1 : 8) * 60; i++) tick(1 / 60);

  const JN = ['Hips', 'Spine2', 'Head', 'LeftForeArm', 'RightForeArm', 'LeftHand', 'RightHand', 'LeftLeg', 'RightLeg', 'LeftFoot', 'RightFoot'];
  const P0 = JN.map(() => new THREE.Vector3()), P1 = JN.map(() => new THREE.Vector3()), P2 = JN.map(() => new THREE.Vector3());
  const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3();
  const st = JN.map((n) => ({ n, sum: 0, max: 0, tMax: 0, over: 0 }));
  const events = [], series = [];
  const r = { scenario: name, frames: 0, maxHandErrMm: 0, handOver10: 0, handOver3: 0, maxFootErrMm: 0, footOver20: 0, minStepDur: 9, maxBackSpeed: 0, maxFwdSpeed: 0,
    maxPelvisDrop: 0, maxPelvisRise: 0, maxKneeSideCm: 0, kneeSideOver8: 0, kneeInStep: 0, maxKneePenMm: 0, steps0: walker.steps, maxTwistDeg: 0, minPelvisAboveFloor: 9, maxBoardVy: 0,
    minBoard: 9, maxBoard: -9 };
  let pY = walker.pelvis.y, bY = BS.y, bX = BS.x;
  const wasStep = [false, false];
  const step1 = (i) => {
    const t = i / 60;
    BS.target = at(t);
    tick(1 / 60);
    r.frames++;
    JN.forEach((n, j) => { P2[j].copy(P1[j]); P1[j].copy(P0[j]); rig.get(n).getWorldPosition(P0[j]); });
    if (i >= 2) JN.forEach((n, j) => {
      const acc = _a.copy(P0[j]).addScaledVector(P1[j], -2).add(P2[j]).length() * 3600;
      const s = st[j]; s.sum += acc * acc; if (acc > s.max) { s.max = acc; s.tMax = t; } if (acc > 40) s.over++;
      if (acc > 60) events.push({ t: +t.toFixed(2), j: n, a: Math.round(acc) });
    });
    if (params.has('jt0') && t >= +params.get('jt0') && t <= +params.get('jt1')) {
      const P = (n) => rig.get(n).getWorldPosition(new THREE.Vector3()).toArray().map((v) => v.toFixed(3)).join(',');
      const S = params.get('jside') || 'Left';
      if (params.has('jhead')) (r.jdump ??= []).push(`${t.toFixed(3)} head ${P('Head')} sp2 ${P('Spine2')} lean ${(walker.lean * 57.3).toFixed(2)} hb ${(walker.headBack * 57.3).toFixed(2)} headD ${walker.headD.toFixed(3)} duck ${walker.duck.toFixed(3)} v ${walker.body.vel.x.toFixed(2)} by ${BS.y.toFixed(3)} eff ${walker.effort.toFixed(2)}`);
      else (r.jdump ??= []).push(`${t.toFixed(3)} sh ${P(S + 'Arm')} el ${P(S + 'ForeArm')} hand ${P(S + 'Hand')} grip ${d.grip.grips[S === 'Left' ? 0 : 1].toArray().map((v) => v.toFixed(3)).join(',')} ext ${walker.armExt.toFixed(3)} err ${(walker.handErr * 1000).toFixed(1)} fix ${walker.fix.toArray().map((v) => v.toFixed(3)).join(',')}`);
    }
    r.maxExt = Math.max(r.maxExt ?? 0, walker.wristExt); r.sumExt = (r.sumExt ?? 0) + walker.wristExt; if (walker.wristExt > 0.95) r.extOver95 = (r.extOver95 ?? 0) + 1; r.minHeadD = Math.min(r.minHeadD ?? 9, walker.headD); r.maxFix = Math.max(r.maxFix ?? 0, walker.fix.length()); r.minLean = Math.min(r.minLean ?? 9, walker.lean * 57.3); r.maxLean = Math.max(r.maxLean ?? -9, walker.lean * 57.3);
    r.maxHandErrMm = Math.max(r.maxHandErrMm, walker.handErr * 1000);
    if (walker.handErr > 0.01) r.handOver10++;
    if (walker.handErr > 0.003) r.handOver3++;
    walker.feet.forEach((f, k) => {
      // feet: the ankle vs where the foot should be (a leg that cannot reach leaves its foot short)
      const fe = walker.footErr ? walker.footErr[k] : 0;
      // (a foot in the air only misses its planned path: counted apart)
      if (f.stepping) r.maxSwingErrMm = Math.max(r.maxSwingErrMm ?? 0, +(fe * 1000).toFixed(1));
      else { r.maxFootErrMm = Math.max(r.maxFootErrMm, fe * 1000); if (fe > 0.02) r.footOver20++; }
      if (fe > 0.02 && !f.stepping) (r.footErrAt ??= []).push(`${t.toFixed(2)} ${f.n[0]}${f.stepping ? '*' + f.t.toFixed(2) : ''} ${(fe * 1000).toFixed(0)}mm sag ${walker.sag.toFixed(2)} dx ${(f.pos.x - walker.body.pos.x).toFixed(2)} dy ${(walker.pelvis.y - f.pos.y).toFixed(2)}`);
      if (f.stepping && !wasStep[k]) { r.minStepDur = Math.min(r.minStepDur, f.dur); r.durSum = (r.durSum ?? 0) + f.dur; r.durN = (r.durN ?? 0) + 1; r.maxStepDur = Math.max(r.maxStepDur ?? 0, f.dur); }
      if (f.stepping) r.airFrames = (r.airFrames ?? 0) + 1;
      wasStep[k] = f.stepping;
      // knee out to the side of the hip-ankle line (cm, + = outward)
      rig.get(f.n + 'UpLeg').getWorldPosition(_a); rig.get(f.n + 'Leg').getWorldPosition(_b); rig.get(f.n + 'Foot').getWorldPosition(_c);
      const side = _b.sub(_a.add(_c).multiplyScalar(0.5)).dot(walker.tl) * f.side * 100;
      if (side > r.maxKneeSideCm) { rig.get(f.n + 'UpLeg').getWorldPosition(_a); rig.get(f.n + 'Leg').getWorldPosition(_b);
        r.kneeAt = `${t.toFixed(2)} ${f.n[0]}${f.stepping ? '*' + f.t.toFixed(2) : ''} hip ${_a.toArray().map((v) => v.toFixed(2))} knee ${_b.toArray().map((v) => v.toFixed(2))} ankle ${_c.toArray().map((v) => v.toFixed(2))} foot ${f.pos.toArray().map((v) => v.toFixed(2))} body ${walker.body.pos.x.toFixed(2)}`; }
      r.maxKneeSideCm = Math.max(r.maxKneeSideCm, side); if (Math.abs(side) > 8) r.kneeSideOver8++;
    });
    const v = walker.body.vel.x; r.maxBackSpeed = Math.max(r.maxBackSpeed, -v); r.maxFwdSpeed = Math.max(r.maxFwdSpeed, v);
    const dy = (walker.pelvis.y - pY) * 60; pY = walker.pelvis.y; r.maxPelvisDrop = Math.max(r.maxPelvisDrop, -dy); r.maxPelvisRise = Math.max(r.maxPelvisRise, dy);
    if (Math.abs(BS.y - bY) * 60 > r.maxBoardVy) r.boardAt = `${t.toFixed(2)} x ${BS.x.toFixed(3)} (prev ${bX.toFixed(3)}) y ${BS.y.toFixed(3)} (prev ${bY.toFixed(3)}) vel ${BS.vel.toFixed(2)}`;
    r.maxBoardVy = Math.max(r.maxBoardVy, Math.abs(BS.y - bY) * 60); bY = BS.y; bX = BS.x;
    r.minBoard = Math.min(r.minBoard, BS.x); r.maxBoard = Math.max(r.maxBoard, BS.x);
    if (walker.kneePen > 0.04) { r.kneeInStep++; (r.kneeInAt ??= []).push(`${t.toFixed(2)} ${walker.feet.map((f) => f.n[0] + (f.stepping ? '*' + f.t.toFixed(2) : '') + ' pen ' + (f.kneePen * 100).toFixed(0) + ' at ' + (f.pos.x - walker.body.pos.x).toFixed(2) + ',' + f.pos.y.toFixed(2)).join(' | ')} body ${walker.body.pos.x.toFixed(2)} pelvis ${walker.pelvis.y.toFixed(2)} v ${walker.body.vel.x.toFixed(2)}`); }
    r.maxKneePenMm = Math.max(r.maxKneePenMm, Math.round(walker.kneePen * 1000));
    r.maxTwistDeg = Math.max(r.maxTwistDeg, Math.abs(THREE.MathUtils.radToDeg(walker.twist)));
    r.minPelvisAboveFloor = Math.min(r.minPelvisAboveFloor, walker.pelvis.y - Math.max(walker.gBody, Math.min(walker.feet[0].pos.y, walker.feet[1].pos.y)));
    if (params.has('series') && i % (+params.get('series') || 6) === 0) series.push([t.toFixed(2), BS.target.toFixed(2), BS.x.toFixed(2), BS.y.toFixed(2), walker.body.pos.x.toFixed(2), walker.pelvis.y.toFixed(2),
      ...walker.feet.map((f) => `${f.pos.x.toFixed(2)},${f.pos.y.toFixed(2)}${f.stepping ? '*' : ''}`), (walker.handErr * 1000).toFixed(0), walker.sag.toFixed(2), walker.duck.toFixed(2), walker.D.toFixed(2), walker.body.vel.x.toFixed(2), d.grip.bob.toFixed(2), (walker.lo - walker.body.pos.x).toFixed(2) + '..' + (walker.hi - walker.body.pos.x).toFixed(2), walker.wristExt.toFixed(2), walker.headD.toFixed(2), (walker.lean * 57.3).toFixed(0) + '/' + (walker.headBack * 57.3).toFixed(0) + '/' + walker.duck.toFixed(1), walker.fix.length().toFixed(2), (d.grip.push || 0).toFixed(2), walker.bandLo.toFixed(3), walker.bandHi.toFixed(3), walker.des, BS.vel.toFixed(2), walker.effort.toFixed(2)].join(' '));
  };

  if (name === 'idle') {
    // stop at many places along the stairs and wait: how much does it still move once it has settled?
    // (per stop: steps taken, and how far the body / pelvis / board wandered, over the last 5 of 8 s)
    const rows = [];
    let i = 0;
    for (let x = BX.min; x <= BX.max + 1e-6; x += +(params.get('dx') || 0.1)) {
      for (let k = 0; k < 180; k++, i++) { BS.target = clampT(x); tick(1 / 60); }
      const s0 = walker.steps; let a0 = 9, a1 = -9, y0 = 9, y1 = -9, b0 = 9, b1 = -9, sg0 = 9, sg1 = -9, flips = 0, lastV = 0;
      for (let k = 0; k < 300; k++, i++) {
        BS.target = clampT(x); tick(1 / 60);
        const a = walker.body.pos.x, y = walker.pelvis.y, v = walker.body.vel.x;
        a0 = Math.min(a0, a); a1 = Math.max(a1, a); y0 = Math.min(y0, y); y1 = Math.max(y1, y); b0 = Math.min(b0, BS.x); b1 = Math.max(b1, BS.x);
        sg0 = Math.min(sg0, walker.sag); sg1 = Math.max(sg1, walker.sag);
        if (Math.abs(v) > 0.02 && Math.sign(v) !== lastV) { if (lastV) flips++; lastV = Math.sign(v); }
      }
      rows.push(`x ${x.toFixed(2)} steps ${walker.steps - s0} body ${((a1 - a0) * 100).toFixed(1)}cm pelvisY ${((y1 - y0) * 100).toFixed(1)}cm board ${((b1 - b0) * 100).toFixed(1)}cm sag ${sg0.toFixed(2)}..${sg1.toFixed(2)} flips ${flips} feet ${walker.feet.map((f) => (f.al - walker.body.pos.x).toFixed(2) + ',' + f.h.toFixed(2)).join(' ')} ext ${walker.wristExt.toFixed(2)} lean ${(walker.lean * 57.3).toFixed(0)} hb ${(walker.headBack * 57.3).toFixed(0)} duck ${walker.duck.toFixed(2)}`);
    }
    const out = document.createElement('pre'); out.id = 'trace'; out.textContent = rows.join(' | '); document.body.append(out);
    return;
  }
  if (params.has('trace')) {
    for (let i = 0; i < total * 60; i++) step1(i);
    r.steps = walker.steps - r.steps0; r.skids = walker.skids || 0; r.skips = `${walker.skips || 0}/${walker.skipTry || 0}`;
    for (const k of Object.keys(r)) if (typeof r[k] === 'number') r[k] = +r[k].toFixed(2);
    // per joint: rms, max (m/s²), time of the max, frames above 40 m/s²
    r.joints = Object.fromEntries(st.map((s) => [s.n, [Math.round(Math.sqrt(s.sum / r.frames)), Math.round(s.max), +s.tMax.toFixed(2), s.over]]));
    const ev = [];
    for (const e of events.sort((p, q) => q.a - p.a)) { if (ev.length < 10 && !ev.some((q) => Math.abs(q.t - e.t) < 0.1)) ev.push(e); }
    r.events = ev.sort((p, q) => p.t - q.t).map((e) => `${e.t}s ${e.j} ${e.a}`);
    r.jerkFrames = new Set(events.map((e) => e.t)).size;
    if (series.length) r.series = series;
    const out = document.createElement('pre');
    out.id = 'trace';
    out.textContent = JSON.stringify(r);
    document.body.append(out);
    return;
  }
  // contact sheet
  const n = +(params.get('n') || 12), t0 = +(params.get('t0') || 0), t1 = +(params.get('t1') || total), cols = +(params.get('cols') || 4);
  const TW = +(params.get('tw') || 400), TH = +(params.get('th') || 400);
  const co = (params.get('cam') || '0.4,0.5,4.6').split(',').map(Number);
  const sheet = document.createElement('canvas');
  sheet.width = cols * TW; sheet.height = Math.ceil(n / cols) * TH;
  sheet.style.cssText = 'position:fixed;left:0;top:0;z-index:99999;background:#000';
  const ctx = sheet.getContext('2d');
  renderer.setAnimationLoop(null);
  renderer.setPixelRatio(1); renderer.setSize(TW, TH);
  camera.clearViewOffset(); camera.aspect = TW / TH; camera.fov = 35; camera.updateProjectionMatrix();
  V.follow = false;
  let i = 0;
  for (let k = 0; k < n; k++) {
    const tk = n > 1 ? t0 + ((t1 - t0) * k) / (n - 1) : t0;
    for (; i < tk * 60; i++) step1(i);
    orbit.target.set(walker.body.pos.x + +(params.get('tx') || 0.35), walker.gBody + +(params.get('ty') || 0.95), LV.boardZ);
    camera.position.copy(orbit.target).add(_a.set(co[0], co[1], co[2])); camera.lookAt(orbit.target);
    hooks.beforeRender();
    renderer.render(scene, camera);
    const x = (k % cols) * TW, y = Math.floor(k / cols) * TH;
    ctx.drawImage(renderer.domElement, x, y, TW, TH);
    ctx.fillStyle = '#fff'; ctx.font = '14px monospace';
    ctx.fillText(`${tk.toFixed(2)}s  err ${(walker.handErr * 1000).toFixed(0)}mm  v ${walker.body.vel.x.toFixed(2)}`, x + 6, y + 16);
  }
  document.body.append(sheet);
}
