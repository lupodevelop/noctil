# Lights

Noctil handles point, spot, IES, tube and rect area lights.
Three.js handles the rest.

- Set `neon.userData.tubeLength = 0.4` on a point light for a tube along local X.
- Rectangles need `RectAreaLightNode.setLTC` and cast no shadows.
- IES profiles use tilt on r186. r187 also samples rotation around the beam.

`maxLights` counts objects first, then field entries in order.
Three.js handles excess objects. Excess field entries stay dark.

## Range and cutoff

`distance: 0` reaches every pixel. Rectangles also have unlimited range.
Try `cutoff: 0.05` to trim dim tails. The default is 0 (off).

- `'range'` (default) applies attenuation over the shorter radius.
  This can dim nearby surfaces.
- `cutoffFade: 'edge'` preserves the original falloff through at least
  80% of that radius for finite point and ordinary spot lights. Other
  lights keep `'range'`.

Both cull at the same radius. [Measure the extra shader cost](benchmark.md#lighting-benchmark).

## Light fields

Pack shadowless points into one array.

```ts
import { LightField, NoctilLighting } from '@noctil/three';

const lighting = await NoctilLighting.create({ maxLights: 10_000 });
const field = new LightField(10_000);
for (let i = 0; i < 10_000; i++) {
  field.set(i, { position: [i % 100, 1, Math.floor(i / 100)], distance: 4 });
}
lighting.fields.push(field);
renderer.lighting = lighting;
```

Move a point with `field.setPosition(i, x, y, z)`.
On WebGPU, `binning: 'auto'` selects GPU binning above 8192 `maxLights`.
Only GPU binning runs `field.motion` (TSL), which bypasses cutoff.

## Light counts

`lighting.debug = 'lights'` shows per-pixel counts from black (0) to
white (64+). Set it to `null` to restore shading.

```ts
lighting.diagnostics = true;
renderer.render(scene, camera);
console.table(lighting.lightUsage());
lighting.diagnostics = false;
```

Diagnostics scan ranges. `lightUsage()` reports the last update.
It returns `null` before the first update, when disabled or after disposal.

| Field | Count |
|---|---|
| `handled` | Objects and field entries before culling |
| `three` | Objects left to Three.js |
| `fieldOverflow` | Skipped field entries |
| `unbounded` | Lights still unlimited after cutoff |
| `culled` | Dark or out-of-view lights |
| `budgetDropped` | Candidates dropped by the budget |
| `kept` | Shaded lights, including fades |

Check `binning`. On CPU the last three counts sum to `handled`.
On GPU they are `null` to avoid readback. Reference mode keeps all.
