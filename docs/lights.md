# Lights

## What noctil lights

Point and spot lights, IES spot lights (profiles as `IESLoader` reads
them), tube lights and rect area lights. Rect area lights need
`RectAreaLightNode.setLTC`, as in Three.js, and cast no shadow. Any other
light, and any light object past `maxLights`, stays with Three.js.

IES profiles follow the installed Three.js revision. r186 samples only
the tilt angle. r187 also samples the turn around the spotlight axis,
so an asymmetric profile can look different after an upgrade.

## How many lights

`maxLights` is how many lights noctil takes: light objects first, then
lights of fields in order, until it is full. Lights of fields past it are
not lit at all. Its default comes from `quality` (see
[Quality](quality.md)). Set it for the scene:

```ts
NoctilLighting.create({ maxLights: 10_000 });
```

A `quality` below the one built at, set by hand or by `adapt`, shades
fewer: the most important lights in view, by their brightness and distance to
the camera.

A point light becomes a tube light with `userData.tubeLength`, along its
local x axis:

```ts
neon.userData.tubeLength = 0.4; // 40 cm
```

## Range and cutoff

A light with `distance: 0` (the Three.js default) reaches everywhere, so
every pixel pays for it. Rect area lights have no `distance` at all.
`cutoff` ends each light where its illuminance falls under it:

```ts
NoctilLighting.create({ cutoff: 0.05 });
```

Each light's illuminance there is its luminance over its distance to the
power of its `decay`. About 1% of the brightest lit surfaces is a start.

The default `cutoffFade: 'range'` applies Three.js attenuation using the
shorter range. This can dim surfaces well inside it. For point lights and
ordinary spot lights with a finite range, try:

```ts
NoctilLighting.create({ cutoff: 0.2, cutoffFade: 'edge' });
```

With `'edge'`, a shortened light keeps its original attenuation through at
least 80% of the new radius and fades smoothly to zero by the edge. The
culling radius is the same in both modes. The extra shader work may cost
more than it saves if few lights are shortened. Unbounded lights, tubes,
rectangles and IES lights keep the default behavior. With cutoff off,
neither mode adds shader work. Use the playground's
[cutoff benchmark](../README.md#lighting-benchmark) to check the tradeoff.

## Light fields

Thousands of lights are cheaper as a `LightField`, a typed array of point
lights with no `PointLight` object each. They cast no shadows.

```ts
import { LightField } from '@noctil/three';

// Built with NoctilLighting.create({ maxLights: 10_000 }).
const field = new LightField(10_000);
for (let i = 0; i < 10_000; i++) field.set(i, { position: [x, y, z], color, intensity: 6, distance: 4 });
lighting.fields.push(field);
// Each frame, move them in place: field.setPosition(i, x, y, z).
```

With `binning: 'gpu'` a field can move on the GPU, and the CPU never
touches those lights again:

```ts
field.motion = (index, position) => position.add(vec3(0, sin(time), 0));
```

## Binning on the GPU

`binning: 'gpu'` culls and sorts the lights in compute passes instead of
on the CPU. With tens of thousands of lights it leaves the CPU nearly
free. The default, `auto`, takes it above 8192 `maxLights`.

## Cost view

`lighting.debug = 'lights'` paints each pixel by the number of lights it
walks, which is what it costs: black for none, then blue, cyan, green,
yellow, red, and white at 64 or more. `null` lights the scene again.

## Light counts

Enable diagnostics before rendering and read the last lighting update
afterwards. Counting unbounded lights scans the packed ranges, so leave
diagnostics off when you do not need them.

```ts
lighting.diagnostics = true;
renderer.render(scene, camera);
const usage = lighting.lightUsage();
if (usage) console.table(usage);
lighting.diagnostics = false;
```

`lightUsage()` returns a snapshot, or `null` before the first update,
when disabled or after disposal. With multiple views it describes the
last lighting update, excluding internal probe captures.

| Field | What it counts |
|---|---|
| `handled` | Light objects and field entries accepted by noctil before culling |
| `three` | Objects left to Three.js, including overflow and unsupported lights |
| `fieldOverflow` | Field entries beyond `maxLights` that receive no lighting pass |
| `unbounded` | Accepted lights with unlimited range after cutoff |
| `culled` | Lights removed before ranking, including dark and offscreen lights |
| `budgetDropped` | Remaining candidates omitted after the light limit and fades |
| `kept` | Lights retained for shading, including those still fading out |

The `binning` field reports the actual path. On `cpu`, including WebGL 2,
`handled = culled + budgetDropped + kept`. On `gpu` these three selection
counts are `null` to avoid reading back GPU buffers. In `reference` mode
all handled lights are kept. A high `unbounded` count is a reason to check
light distances and [cutoff](#range-and-cutoff).
