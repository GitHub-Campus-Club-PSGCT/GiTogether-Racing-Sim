// Builds the ghost NPC cars' model: public/racing/car/npc.glb, a light copy of the hero car
// (public/racing/car/hero.glb) for the Grand Prix traffic.
//   - The cockpit internals nobody sees from outside are dropped (steering wheel, seat belts, LCD, LEDs).
//   - Same-material parts are merged (fewer draw calls) and every part is simplified with meshoptimizer.
//   - Geometry only: no textures. At runtime HeroCar.jsx gives each part the hero car's material of the
//     same name, so the NPCs share the hero's textures (nothing extra to download or upload to the GPU).
//   - Node names (hero_car, wheel_FL, wheel_FL_spin, ...) and material names are kept: HeroCar.jsx rigs
//     the wheels and paints the livery by name.
//
// The tools aren't project dependencies (only this script needs them). To re-run:
//   npm i --no-save @gltf-transform/core@4.1.1 @gltf-transform/extensions@4.1.1 @gltf-transform/functions@4.1.1 meshoptimizer@0.22.0
//   node scripts/npc-car.mjs
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTMeshoptCompression, KHRMeshQuantization } from '@gltf-transform/extensions';
import { join, prune, quantize, reorder, simplify, weld, dedup } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer';
import { fileURLToPath } from 'node:url';

const SRC = fileURLToPath(new URL('../public/racing/car/hero.glb', import.meta.url));
const OUT = fileURLToPath(new URL('../public/racing/car/npc.glb', import.meta.url));

// Inside the cockpit or too small to see on a car going past.
const DROP = ['sw', 'sw_carbon', 'gp21_cinture', 'generics_lcd', 'rev_lights', 'indicator_lights', 'CLEARLED', 'kers_red', 'whitelight'];
// Share of triangles to keep, and the largest error allowed (share of each part's size).
const RATIO = 0.18;
const ERROR = 0.004;

await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready, MeshoptSimplifier.ready]);
const io = new NodeIO()
  .registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });
const doc = await io.read(SRC);
const root = doc.getRoot();

const tris = () =>
  root.listMeshes().reduce((sum, m) => sum + m.listPrimitives().reduce((a, p) => a + (p.getIndices() ?? p.getAttribute('POSITION')).getCount() / 3, 0), 0);
const prims = () => root.listMeshes().reduce((sum, m) => sum + m.listPrimitives().length, 0);
console.log(`hero: ${tris()} triangles, ${prims()} parts`);

for (const mesh of root.listMeshes()) {
  for (const prim of mesh.listPrimitives()) {
    if (DROP.includes(prim.getMaterial()?.getName())) prim.dispose();
  }
}
// Geometry only: the runtime uses the hero car's materials (matched by name).
for (const tex of root.listTextures()) tex.dispose();

await doc.transform(
  dedup(),
  join({ keepNamed: true }), // merge same-material parts, but keep the named wheel nodes apart
  weld({}),
  simplify({ simplifier: MeshoptSimplifier, ratio: RATIO, error: ERROR, lockBorder: false }),
  prune(),
  reorder({ encoder: MeshoptEncoder }),
  quantize(),
);
console.log(`npc:  ${tris()} triangles, ${prims()} parts`);

doc.createExtension(EXTMeshoptCompression).setRequired(true).setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE });
doc.createExtension(KHRMeshQuantization).setRequired(true);
await io.write(OUT, doc);
console.log(`wrote ${OUT}`);
