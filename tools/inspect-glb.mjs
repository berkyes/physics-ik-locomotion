// Print a glTF/GLB's node tree, skins, materials, animations and mesh bounds.
// usage: node tools/inspect-glb.mjs <file> [nodeNameRegex]
import { NodeIO, getBounds } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';

await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
const doc = await io.read(process.argv[2]);
const only = process.argv[3] ? new RegExp(process.argv[3]) : null;
const r = doc.getRoot();
const f = (a) => a.map((v) => +v.toFixed(4));
const pr = (n, d) => {
  const m = n.getMesh();
  if (!only || only.test(n.getName())) {
    let s = '  '.repeat(d) + n.getName();
    if (m) {
      const b = getBounds(n);
      s += ` [mesh "${m.getName()}" ${m.listPrimitives().map((p) => `${p.getAttribute('POSITION').getCount()}v mat=${p.getMaterial()?.getName()}`).join(', ')} bounds min=${f(b.min)} max=${f(b.max)}]`;
    }
    if (n.getSkin()) s += ' [skin]';
    s += ` t=${f(n.getTranslation())} r=${f(n.getRotation())} s=${f(n.getScale())}`;
    console.log(s);
  }
  n.listChildren().forEach((c) => pr(c, d + 1));
};
r.listScenes()[0].listChildren().forEach((n) => pr(n, 0));
for (const s of r.listSkins()) console.log('skin joints', s.listJoints().length + ':', s.listJoints().map((j) => j.getName()).join(','));
console.log('materials:', r.listMaterials().map((m) => `${m.getName()} base=${f(m.getBaseColorFactor())} rough=${m.getRoughnessFactor()} metal=${m.getMetallicFactor()} tex=${m.getBaseColorTexture()?.getURI() || !!m.getBaseColorTexture()}`).join(' | '));
console.log('animations:', r.listAnimations().map((a) => a.getName()).join(', '));
console.log('textures:', r.listTextures().map((t) => `${t.getName() || t.getURI()} ${t.getMimeType()} ${t.getImage()?.byteLength}`).join(', '));
