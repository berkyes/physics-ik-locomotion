// Print the level's meshes with their materials and vertex attributes.
// usage: node tools/inspect-map.mjs [assets/map.glb]
import { NodeIO, getBounds } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';

await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
const doc = await io.read(process.argv[2] || 'assets/map.glb');
const f = (a) => a.map((v) => v.toFixed(2)).join(',');
for (const m of doc.getRoot().listMaterials()) {
  const t = m.getBaseColorTexture();
  console.log('MATERIAL', m.getName(), 'color', f(m.getBaseColorFactor()), 'alpha', m.getAlphaMode(), 'double', m.getDoubleSided(),
    'tex', t ? `${t.getName() || t.getURI()} ${t.getSize()}` : '-', 'rough', m.getRoughnessFactor(), 'metal', m.getMetallicFactor());
}
for (const n of doc.getRoot().listNodes()) {
  const mesh = n.getMesh();
  if (!mesh) continue;
  const b = getBounds(n);
  for (const p of mesh.listPrimitives()) {
    const col = p.getAttribute('COLOR_0');
    let range = '';
    if (col) { const mn = col.getMin([]), mx = col.getMax([]); range = ` color ${f(mn)}..${f(mx)}`; }
    console.log(n.getName().padEnd(22), 'mat', (p.getMaterial()?.getName() || '-').padEnd(18), 'attrs', p.listSemantics().join(' '), range,
      '| min', f(b.min), 'max', f(b.max), 'parent', n.getParentNode()?.getName() || '-');
  }
}
