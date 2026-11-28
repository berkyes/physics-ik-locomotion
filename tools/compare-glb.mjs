// Compare two versions of a skinned model: same nodes / joints / rest pose / skin weights? how far did the mesh move?
// usage: node tools/compare-glb.mjs <a.glb> <b.glb>
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';

await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
const [A, B] = await Promise.all([io.read(process.argv[2]), io.read(process.argv[3])]);
const nodes = (d) => new Map(d.getRoot().listNodes().map((n) => [n.getName(), n]));
const na = nodes(A), nb = nodes(B);
console.log('nodes', na.size, nb.size, 'only in A:', [...na.keys()].filter((k) => !nb.has(k)).join(',') || '-', 'only in B:', [...nb.keys()].filter((k) => !na.has(k)).join(',') || '-');
let dT = 0, dR = 0, dS = 0;
for (const [k, a] of na) {
  const b = nb.get(k);
  if (!b) continue;
  const d = (x, y) => Math.max(...x.map((v, i) => Math.abs(v - y[i])));
  dT = Math.max(dT, d(a.getTranslation(), b.getTranslation())); dR = Math.max(dR, d(a.getRotation(), b.getRotation())); dS = Math.max(dS, d(a.getScale(), b.getScale()));
}
console.log('largest node difference: translation', dT.toExponential(2), 'rotation', dR.toExponential(2), 'scale', dS.toExponential(2));
const sa = A.getRoot().listSkins()[0], sb = B.getRoot().listSkins()[0];
const ja = sa.listJoints().map((j) => j.getName()), jb = sb.listJoints().map((j) => j.getName());
console.log('joints', ja.length, jb.length, 'same order:', ja.join() === jb.join());
const ia = sa.getInverseBindMatrices().getArray(), ib = sb.getInverseBindMatrices().getArray();
let dI = 0; for (let i = 0; i < Math.min(ia.length, ib.length); i++) dI = Math.max(dI, Math.abs(ia[i] - ib[i]));
console.log('largest inverse-bind difference', dI.toExponential(2));
for (const ma of A.getRoot().listMeshes()) {
  const mb = B.getRoot().listMeshes().find((m) => m.getName() === ma.getName());
  if (!mb) { console.log('mesh', ma.getName(), 'missing in B'); continue; }
  const pa = ma.listPrimitives()[0], pb = mb.listPrimitives()[0];
  const a = pa.getAttribute('POSITION'), b = pb.getAttribute('POSITION');
  let moved = 0, max = 0, sum = 0;
  const va = [0, 0, 0], vb = [0, 0, 0], n = Math.min(a.getCount(), b.getCount());
  for (let i = 0; i < n; i++) { a.getElement(i, va); b.getElement(i, vb); const d = Math.hypot(va[0] - vb[0], va[1] - vb[1], va[2] - vb[2]); if (d > 1e-6) moved++; max = Math.max(max, d); sum += d; }
  const wa = pa.getAttribute('WEIGHTS_0'), wb = pb.getAttribute('WEIGHTS_0'), ja0 = pa.getAttribute('JOINTS_0'), jb0 = pb.getAttribute('JOINTS_0');
  let dW = 0, dJ = 0;
  const q = [0, 0, 0, 0], r = [0, 0, 0, 0];
  for (let i = 0; i < n; i++) {
    wa.getElement(i, q); wb.getElement(i, r); for (let c = 0; c < 4; c++) dW = Math.max(dW, Math.abs(q[c] - r[c]));
    ja0.getElement(i, q); jb0.getElement(i, r); for (let c = 0; c < 4; c++) if (q[c] !== r[c]) { dJ++; break; }
  }
  console.log(`mesh ${ma.getName()}: vertices ${a.getCount()} / ${b.getCount()}, moved ${moved}, largest move ${max.toExponential(2)} (model units), mean ${(sum / n).toExponential(2)}; weights: largest difference ${dW.toFixed(4)}, vertices with other joints ${dJ}; attributes A: ${pa.listSemantics().join(' ')} | B: ${pb.listSemantics().join(' ')}`);
}
