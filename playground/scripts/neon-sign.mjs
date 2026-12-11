// Builds the SKEG neon sign: glass tubes along the logo's lines, with
// standoffs and electrode housings, modelled in Forma and exported as GLB,
// plus the points along each tube where the demo puts its lights.
//
//   node neon-sign.mjs <skeg-logo.svg> <out-dir>
//
// The ship's strokes are read from the logo. The letters there are filled
// outlines, so a neon tube follows a centre line drawn here instead, as a
// glass bender would. Needs Node and npx (Forma runs from npm as forma-3d).
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [svgPath, outDir] = process.argv.slice(2);
if (!svgPath || !outDir) {
  console.error('usage: node neon-sign.mjs <skeg-logo.svg> <out-dir>');
  process.exit(1);
}
const svg = readFileSync(svgPath, 'utf8');

// Logo units to metres, for a sign 2.4 m wide over the logo's drawn extent.
const LEFT = 325;
const RIGHT = 1724;
const MIDDLE_Y = 350;
const SCALE = 2.8 / (RIGHT - LEFT);
// Glass radii: the ship's lines, the letters' strokes, the E's bars, as thick as the logo draws them.
const TUBE = 0.01;
const LETTER = 0.016;
const BAR = 0.018;
const OFF_WALL = 0.05; // tube axis in front of the wall
const STEP = 5; // sampling step along curves, in logo units

/** Points along an SVG path (absolute M L H V C Q Z only), in logo units. */
function flatten(d) {
  const tokens = d.match(/[MLHVCQZ]|-?\d*\.?\d+/g);
  const out = [];
  let at = [0, 0];
  let start = [0, 0];
  let command = '';
  for (let i = 0; i < tokens.length; ) {
    if (/[A-Z]/.test(tokens[i])) command = tokens[i++];
    const take = (n) => tokens.slice(i, (i += n)).map(Number);
    if (command === 'M') {
      at = take(2);
      start = at;
      out.push(at);
      command = 'L';
    } else if (command === 'L' || command === 'H' || command === 'V') {
      const to = command === 'L' ? take(2) : command === 'H' ? [take(1)[0], at[1]] : [at[0], take(1)[0]];
      // Straight runs are sampled too, so a cut across one finds its points.
      const n = Math.max(1, Math.ceil(Math.hypot(to[0] - at[0], to[1] - at[1]) / STEP));
      for (let s = 1; s <= n; s++) out.push([at[0] + ((to[0] - at[0]) * s) / n, at[1] + ((to[1] - at[1]) * s) / n]);
      at = to;
    } else if (command === 'C' || command === 'Q') {
      const p = command === 'C' ? take(6) : take(4);
      const controls = [at, ...Array.from({ length: p.length / 2 }, (_, k) => [p[2 * k], p[2 * k + 1]])];
      const length = controls.slice(1).reduce((sum, c, k) => sum + Math.hypot(c[0] - controls[k][0], c[1] - controls[k][1]), 0);
      const n = Math.max(2, Math.ceil(length / STEP));
      for (let s = 1; s <= n; s++) out.push(bezier(controls, s / n));
      at = controls[controls.length - 1];
    } else if (command === 'Z') {
      out.push(start);
      at = start;
    } else throw new Error(`path command ${command} not handled`);
  }
  return out;
}

function bezier(points, t) {
  let p = points;
  while (p.length > 1) p = p.slice(1).map((q, k) => [p[k][0] + (q[0] - p[k][0]) * t, p[k][1] + (q[1] - p[k][1]) * t]);
  return p[0];
}

const circle = (cx, cy, r) => Array.from({ length: Math.max(12, Math.ceil((2 * Math.PI * r) / STEP)) }, (_, k) => {
  const a = (2 * Math.PI * k) / Math.max(12, Math.ceil((2 * Math.PI * r) / STEP));
  return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
});

const pathOf = (id) => {
  const match = svg.match(new RegExp(`id="${id}" d="([^"]+)"`));
  if (!match) throw new Error(`no path ${id} in the logo`);
  return match[1];
};

/** Splits a polyline where it runs inside any of the circles, with a gap. */
function outsideCircles(points, circles, gap) {
  const parts = [];
  let current = [];
  for (const p of points) {
    const inside = circles.some(([cx, cy, r]) => Math.hypot(p[0] - cx, p[1] - cy) < r + gap);
    if (inside) {
      if (current.length > 1) parts.push(current);
      current = [];
    } else current.push(p);
  }
  if (current.length > 1) parts.push(current);
  return parts;
}

const SHIELDS = [530.5, 607.5, 684.5].map((cx) => [cx, 459.5, 34]);
const WHITE = [0.95, 0.96, 1.0];
// The brand's lime, saturated as glowing gas is.
const LIME = [0.35, 1.0, 0.0];

// Each tube: the group it lights with, its colour, its points, closed or not.
const tubes = [];
const add = (group, color, points, closed = false, radius = TUBE) => tubes.push({ group, color, points, closed, radius });
// Dots: the dragon's eye and the shields' bosses, small glowing beads.
const dots = [];
const dot = (group, color, at, radius) => dots.push({ group, color, at, radius });

add('sail', WHITE, flatten(pathOf('mast')));
add('sail', WHITE, flatten(pathOf('sail-outline')).slice(0, -1), true);
add('sail', WHITE, flatten(pathOf('sail-stripe-left')));
add('sail', WHITE, flatten(pathOf('sail-stripe-right')));
add('hull', WHITE, flatten(pathOf('hull-outline')));
for (const id of ['gunwale', 'lower-rail']) for (const part of outsideCircles(flatten(pathOf(id)), SHIELDS, 7)) add('hull', WHITE, part);
add('dragon', WHITE, flatten(pathOf('dragon-profile')));
dot('dragon', WHITE, [850, 318], 0.011);
SHIELDS.forEach(([cx, cy, r], k) => {
  add(`shield${k}`, WHITE, circle(cx, cy, r), true);
  dot(`shield${k}`, WHITE, [cx, cy], 0.016);
});

// Centre lines of the letters, inside their outlines (strokes ~22 units wide).
add('s', WHITE, flatten('M1080 341C1062 327 1040 320 1019 320C987 320 965 336 965 358C965 381 985 389 1023 396C1063 405 1080 418 1080 435C1080 456 1058 471 1027 471C996 471 971 461 950 443.5'), false, LETTER);
add('k', WHITE, flatten('M1149 326V464'), false, LETTER);
add('k', WHITE, flatten('M1268 324L1160 416'), false, LETTER);
add('k', WHITE, flatten('M1200 389L1272 466'), false, LETTER);
add('e0', LIME, flatten('M1343 327.5H1455'), false, BAR);
add('e1', LIME, flatten('M1343 394H1453'), false, BAR);
add('e2', LIME, flatten('M1343 462.75H1455'), false, BAR);
add('g', WHITE, flatten('M1661 341C1646 327 1624 320 1601 320C1556 320 1522 353 1522 395C1522 438 1556 471 1602 471C1630 471 1656 460 1676 443V399.5H1604.5'), false, LETTER);

/** Logo units to Forma's Z-up metres: X right, Z up, the sign in front of the wall at Y = 0. */
const toForma = ([x, y], depth = OFF_WALL) => [(x - (LEFT + RIGHT) / 2) * SCALE, -depth, (MIDDLE_Y - y) * SCALE + 1.9];
const fmt = (v) => v.toFixed(4);
const point = (p) => `(${p.map(fmt).join(',')})`;

const distance = (a, b) => Math.hypot(...a.map((v, k) => v - b[k]));

/** Points every `step` metres along a polyline, keeping both ends. */
function resample(points, step) {
  const out = [points[0]];
  let carry = 0;
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1], points[i]];
    const length = distance(a, b);
    let t = step - carry;
    for (; t < length; t += step) out.push(a.map((v, k) => v + ((b[k] - v) * t) / length));
    carry = length - (t - step);
  }
  if (distance(out[out.length - 1], points[points.length - 1]) > step / 3) out.push(points[points.length - 1]);
  else out[out.length - 1] = points[points.length - 1];
  return out;
}

/**
 * Rounds the corners (Chaikin's corner cutting), as glass is bent round a
 * radius: the tube's joints need segments longer than its radius. An open
 * line keeps its ends.
 */
function round(points, closed, passes = 2) {
  let p = points;
  for (let pass = 0; pass < passes; pass++) {
    const next = closed ? [] : [p[0]];
    const n = closed ? p.length : p.length - 1;
    for (let i = 0; i < n; i++) {
      const [a, b] = [p[i], p[(i + 1) % p.length]];
      next.push(a.map((v, k) => 0.75 * v + 0.25 * b[k]), a.map((v, k) => 0.25 * v + 0.75 * b[k]));
    }
    if (!closed) next.push(p[p.length - 1]);
    p = next;
  }
  return p;
}

const lines = ['units("m")'];
const hardware = [];
tubes.forEach((tube, k) => {
  // Points farther apart than the glass is thick, so its joints fit.
  const step = Math.max(0.006, tube.radius * 2.6);
  // A closed tube is resampled round its loop, back to its first point, which is then dropped.
  const loop = (p) => (tube.closed ? resample([...p, p[0]], step).slice(0, -1) : resample(p, step));
  const points = loop(round(loop(tube.points.map((p) => toForma(p))), tube.closed, 3));
  tube.world = points;
  const [r, g, b] = tube.color;
  lines.push(`tube_${tube.group}_${k} = tube([${points.map(point).join(',')}], r=${tube.radius}, closed=${tube.closed}) | mat("neon_${tube.group}", color=(${r},${g},${b}), roughness=0.15)`);
  // Glass is held off the wall every 30 cm or so, and an open tube ends in
  // electrode housings that go back into the wall.
  let run = 0.15;
  for (let i = 1; i < points.length; i++) {
    run += distance(points[i], points[i - 1]);
    if (run >= 0.3) {
      run = 0;
      hardware.push(`cyl(0.003, ${OFF_WALL}, axis=y, at=(${fmt(points[i][0])},${fmt(-OFF_WALL / 2)},${fmt(points[i][2])}))`);
    }
  }
  if (!tube.closed && tube.radius >= TUBE)
    for (const end of [points[0], points[points.length - 1]])
      hardware.push(`cyl(0.011, ${OFF_WALL}, axis=y, at=(${fmt(end[0])},${fmt(-OFF_WALL / 2)},${fmt(end[2])}))`);
});
dots.forEach(({ group, color: [r, g, b], at, radius }, k) => {
  lines.push(`dot_${group}_${k} = sphere(${radius}, segs=24, at=${point(toForma(at))}) | mat("neon_${group}", color=(${r},${g},${b}), roughness=0.15)`);
});
lines.push(`hardware = ${hardware[0]}`);
for (const h of hardware.slice(1)) lines.push(`  | add(${h})`);
lines.push(`  | mat("standoff", color=(0.08,0.08,0.09), metallic=0.6, roughness=0.4)`);
// The transformer, a small grey box low on the right, behind which the cables run.
lines.push(`transformer = box(0.32, 0.09, 0.2, at=(1.05,-0.045,0.95)) | bevel(all, 0.008) | mat("transformer", color=(0.25,0.26,0.27), metallic=0.4, roughness=0.55)`);

mkdirSync(outDir, { recursive: true });
const script = join(outDir, 'skeg-neon.forma');
writeFileSync(script, `${lines.join('\n')}\n`);
execFileSync('npx', ['-y', 'forma-3d@0.4.6', 'eval', '--scene', '--out', join(outDir, 'skeg-neon.glb'), script], { stdio: 'inherit' });

// Light points every 12 cm of glass, and the glass as straight segments
// about `CHORD` long (the closed tubes round), for tube lights. In three.js
// Y-up metres (Forma's Y is -Z).
const CHORD = 0.6;
const yUp = ([x, y, z]) => [+x.toFixed(4), +z.toFixed(4), +(-y).toFixed(4)];
const groups = {};
for (const tube of tubes) {
  const group = (groups[tube.group] ??= { color: tube.color, points: [], segments: [] });
  const path = tube.closed ? [...tube.world, tube.world[0]] : tube.world;
  let from = path[0];
  let chord = 0;
  for (let i = 1; i < path.length; i++) {
    chord += distance(path[i], path[i - 1]);
    if (chord >= CHORD || i === path.length - 1) {
      group.segments.push([yUp(from), yUp(path[i])]);
      from = path[i];
      chord = 0;
    }
  }
  let run = Infinity;
  for (let i = 0; i < tube.world.length; i++) {
    if (i > 0) run += distance(tube.world[i], tube.world[i - 1]);
    if (run >= 0.12) {
      run = 0;
      const [x, y, z] = tube.world[i];
      group.points.push([+x.toFixed(4), +z.toFixed(4), +(-y).toFixed(4)]);
    }
  }
}
writeFileSync(join(outDir, 'skeg-neon.json'), JSON.stringify(groups));
console.log(Object.entries(groups).map(([name, g]) => `${name} ${g.points.length}/${g.segments.length}`).join(', '));
