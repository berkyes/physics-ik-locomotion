// Build this project's models:
//  · assets/character.glb: the Mixamo Y Bot from assets_src/character.glb (the character's source file: body, joints
//    mesh and skeleton, no clips), with the scene's own colours put on its two materials (CHARACTER_LOOK below).
//    Any t-shirt meshes and animation clips are removed. Weights -> 16 bit, normals quantized, meshopt-compressed
//    (same recipe as Cloth_Sim's optimize-glb.mjs; positions stay 32-bit floats).
//  · assets/block.glb: the wooden board ("push_plane") from the century-falling-objects playable's map.gltf, with its
//    wood texture. Its position and rotation are reset; its scale (the board's size) is kept.
//  · assets/map.glb: the playable's whole level (walls, stairs, spikes, gate, hidden "colliders" boxes) minus the board.
// usage: node tools/make-assets.mjs [clothSimCharacterGlb] [fallingObjectsMapGltf]
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTMeshoptCompression } from '@gltf-transform/extensions';
import { prune, reorder, quantize } from '@gltf-transform/functions';
import { MeshoptEncoder, MeshoptDecoder } from 'meshoptimizer';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const charSrc = path.resolve(process.argv[2] || path.join(root, 'assets_src', 'character.glb'));
// the character's colours in this scene (a replacement mesh may come with other ones: the look stays)
const CHARACTER_LOOK = {
  Alpha_Joints_MAT: { base: [0.030713459476828575, 0.0368894562125206, 0.06301002949476242, 1], rough: 0.858578622341156, metal: 0.75 },
  Alpha_Body_MAT: { base: [0.220272034406662, 0.2721226215362549, 0.49819040298461914, 1], rough: 0.8082915544509888, metal: 0.75 },
};
const mapSrc = path.resolve(process.argv[3] || 'C:/Users/berk/Desktop/pf-playables-century-falling-objects-06f89aaddcea621746433918d4417443f07ae9a5/assets/models/map/map.gltf');

await MeshoptEncoder.ready; await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.encoder': MeshoptEncoder, 'meshopt.decoder': MeshoptDecoder });
const size = (f) => `${(fs.statSync(f).size / 1048576).toFixed(2)} MB`;

// ------------------------------------------------------------------ character
{
  const doc = await io.read(charSrc);
  const r = doc.getRoot();
  for (const n of r.listNodes()) if (/^tshirt/i.test(n.getName())) { n.getMesh()?.dispose(); n.dispose(); }
  for (const a of r.listAnimations()) a.dispose();
  for (const m of r.listMaterials()) {
    const look = CHARACTER_LOOK[m.getName()];
    if (look) m.setBaseColorFactor(look.base).setRoughnessFactor(look.rough).setMetallicFactor(look.metal);
    else console.warn('character material without a look entry (kept as it came):', m.getName());
  }
  await doc.transform(prune());
  // untextured materials: their UVs are never read
  for (const mesh of r.listMeshes())
    for (const prim of mesh.listPrimitives()) {
      const m = prim.getMaterial();
      if (!(m && (m.getBaseColorTexture() || m.getNormalTexture()))) for (const s of prim.listSemantics()) if (/^TEXCOORD_/.test(s)) prim.setAttribute(s, null);
      // weights to 16 bit, each vertex's four still summing to exactly 65535
      for (const s of prim.listSemantics()) {
        if (!/^WEIGHTS_\d+$/.test(s)) continue;
        const acc = prim.getAttribute(s);
        if (acc.getNormalized()) continue;
        const a = acc.getArray(), n = acc.getCount(), q = new Uint16Array(4 * n);
        for (let i = 0; i < n; i++) {
          let sum = 0; for (let c = 0; c < 4; c++) sum += Math.max(0, a[4 * i + c]);
          let tot = 0, big = 0;
          for (let c = 0; c < 4; c++) { const v = Math.round((Math.max(0, a[4 * i + c]) / (sum || 1)) * 65535); q[4 * i + c] = v; tot += v; if (v > q[4 * i + big]) big = c; }
          q[4 * i + big] += 65535 - tot;
        }
        acc.setArray(q).setNormalized(true);
      }
    }
  await doc.transform(prune(), reorder({ encoder: MeshoptEncoder }), quantize({ pattern: /^NORMAL$/, quantizeNormal: 12 }));
  doc.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE });
  const out = path.join(root, 'assets', 'character.glb');
  await io.write(out, doc);
  console.log(`character: ${size(charSrc)} -> assets/character.glb ${size(out)}; meshes: ${r.listMeshes().map((m) => m.getName()).join(', ')}; joints: ${r.listSkins()[0].listJoints().length}`);
}

// ------------------------------------------------------------------ wooden board
{
  const doc = await io.read(mapSrc);
  const r = doc.getRoot();
  const keep = r.listNodes().find((n) => n.getName() === 'push_plane');
  if (!keep) throw new Error('push_plane not found in ' + mapSrc);
  const scene = r.listScenes()[0];
  for (const n of scene.listChildren()) if (n !== keep) scene.removeChild(n);
  for (const n of r.listNodes()) if (n !== keep && !n.listParents().some((p) => p === scene)) n.dispose();
  keep.setName('block').setTranslation([0, 0, 0]).setRotation([0, 0, 0, 1]);
  await doc.transform(prune());
  const out = path.join(root, 'assets', 'block.glb');
  await io.write(out, doc);
  console.log(`block: assets/block.glb ${size(out)}; scale ${keep.getScale().map((v) => +v.toFixed(4))}; textures ${r.listTextures().length}`);
}

// ------------------------------------------------------------------ the level (everything but the board)
{
  const doc = await io.read(mapSrc);
  const r = doc.getRoot();
  for (const n of r.listNodes()) if (n.getName() === 'push_plane') { n.dispose(); }
  await doc.transform(prune());
  const out = path.join(root, 'assets', 'map.glb');
  await io.write(out, doc);
  console.log(`map: assets/map.glb ${size(out)}; nodes ${r.listNodes().length}; textures ${r.listTextures().length}`);
}
