// The on-screen control: a static 2D joystick at the bottom of the screen, with an arrow on each side.
//
//  - The knob in the ring can be dragged freely; how far it is to the left or right is the command (x, -1..1; y is
//    there too, unused). Let go and it springs back to the middle.
//  - The arrows only show the direction: the one on the side told with setDir lights up, the other fades.
//
// usage: const stick = createJoystick(); each frame: stick.update(dt); read stick.active / stick.x;
//        stick.setDir(dir, dimOther)
const SVG = 'http://www.w3.org/2000/svg';
// a triangle with rounded corners pointing right, in a 40 x 56 box (mirrored for the left one)
const TRI = 'M8 6.5c0-3.300 3.900-5 6.300-2.700l19.500 19.300c2.800 2.700 2.800 7.100 0 9.800L14.300 52.200C11.900 54.500 8 52.800 8 49.500z';

export function createJoystick() {
  const el = document.createElement('div');
  el.id = 'stick';
  const arrow = (dir) => {
    const b = document.createElement('div');
    b.className = 'st-arrow ' + (dir < 0 ? 'left' : 'right');
    const svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('viewBox', '0 0 40 56');
    const p = document.createElementNS(SVG, 'path');
    p.setAttribute('d', TRI);
    svg.append(p);
    b.append(svg);
    return b;
  };
  const left = arrow(-1), right = arrow(1);
  const base = document.createElement('div');
  base.className = 'st-base';
  const knob = document.createElement('div');
  knob.className = 'st-knob';
  base.append(knob);
  el.append(left, base, right);
  document.body.append(el);

  const S = { el, base, knob, x: 0, y: 0, active: false, dir: 0 };
  let id = -1, kx = 0, ky = 0; // the knob as drawn (it eases back to the middle when let go)
  const travel = () => base.clientWidth * 0.3; // px the knob's centre may move from the middle
  const aim = (e) => {
    const r = base.getBoundingClientRect(), m = travel();
    let dx = (e.clientX - (r.left + r.width / 2)) / m, dy = (e.clientY - (r.top + r.height / 2)) / m;
    const l = Math.hypot(dx, dy);
    if (l > 1) { dx /= l; dy /= l; }
    S.x = dx; S.y = dy;
  };
  base.addEventListener('pointerdown', (e) => {
    if (S.active) return;
    S.active = true; id = e.pointerId;
    try { base.setPointerCapture(id); } catch { /* (a scripted pointer has nothing to capture) */ }
    aim(e);
    e.preventDefault();
  });
  base.addEventListener('pointermove', (e) => { if (S.active && e.pointerId === id) aim(e); });
  const end = (e) => { if (S.active && e.pointerId === id) { S.active = false; S.x = S.y = 0; } };
  base.addEventListener('pointerup', end);
  base.addEventListener('pointercancel', end);
  base.addEventListener('lostpointercapture', end);

  // which arrow is lit: dir -1 / +1 / 0; dim: fade the other one (a command is being given)
  S.setDir = (dir, dim = false) => {
    if (dir === S.dir && dim === S._dim) return;
    S.dir = dir; S._dim = dim;
    left.classList.toggle('on', dir < 0); right.classList.toggle('on', dir > 0);
    left.classList.toggle('dim', dim && dir >= 0); right.classList.toggle('dim', dim && dir <= 0);
  };
  // show the knob somewhere without it being held (the tutorial moves it): x, y in -1..1, or null to stop
  S.show = null;
  S.update = (dt) => {
    const tx = S.active ? S.x : S.show ? S.show[0] : 0, ty = S.active ? S.y : S.show ? S.show[1] : 0;
    const k = S.active ? 1 : Math.min(1, dt * 16);
    kx += (tx - kx) * k; ky += (ty - ky) * k;
    const m = travel();
    knob.style.transform = `translate(${(kx * m).toFixed(1)}px, ${(ky * m).toFixed(1)}px)`;
    el.classList.toggle('active', S.active || !!S.pressed); // (S.pressed: driven from the keyboard)
  };
  // the knob's place on screen (px), for the tutorial hand
  S.knobAt = () => { const r = knob.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; };
  return S;
}
