// Print the world-space boxes of the playable map's colliders and meshes (for laying out the scene).
// usage: node tools/dump-map.mjs <map.gltf>
import { NodeIO, getBounds } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
const doc = await new NodeIO().registerExtensions(ALL_EXTENSIONS).read(process.argv[2]);
const f = (a) => a.map((v) => v.toFixed(2)).join(',');
for (const n of doc.getRoot().listNodes()) {
  if (!n.getMesh()) continue;
  const b = getBounds(n), q = n.getRotation(), s = n.getScale();
  const rotZ = (2 * Math.atan2(q[2], q[3]) * 180 / Math.PI).toFixed(1);
  console.log(n.getName().padEnd(18), 'min', f(b.min).padEnd(22), 'max', f(b.max).padEnd(22), 'rot', f(q), 'rotZdeg', rotZ, 'scale', f(s));
}
