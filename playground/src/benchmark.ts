import * as T from 'three/webgpu';
import { NoctilLighting } from '@noctil/three';
import { benchOf } from './bench.js';
import { webgpuTrials, msaaTrials, cutoffTrials, imageError, settings, type Backend, summarize, trials, type Trial } from './benchmark-data.js';
import { mulberry32 } from './random.js';

const { width, height, seed, warmup, intervals, batches, frames } = settings;
const stage = document.querySelector<HTMLElement>('#stage')!;
const status = document.querySelector<HTMLElement>('#status')!;
const rows = document.querySelector('tbody')!;
const start = document.querySelector<HTMLButtonElement>('#start')!;
const params = new URLSearchParams(location.search);

const compare = params.has('cutoff');
const control = !compare && params.has('webgpu');
const msaa = control || (!compare && params.has('msaa'));
if (msaa) {
  document.querySelector('#benchmark-title')!.textContent = control ? 'WebGPU MSAA benchmark' : 'Noctil MSAA benchmark';
  document.querySelector('thead tr')!.innerHTML = `<th>${control ? 'Engine' : 'Backend'}</th><th>Lights</th><th>Range</th><th>MSAA</th><th>FPS</th><th>p95 ms</th><th>Batch ms</th>`;
  status.textContent = 'Keep this tab visible during all 16 tests.';
}
if (compare) {
  document.querySelector('#benchmark-title')!.textContent = 'Cutoff benchmark';
  document.querySelector('#description')!.textContent = '160 lights · Range 7 · 780 × 1398 · No shadows';
  document.querySelector('thead tr')!.innerHTML = '<th>Backend</th><th>Cutoff</th><th>Fade</th><th>RGB Δ %</th><th>FPS</th><th>p95 ms</th><th>Batch ms</th>';
  status.textContent = 'Keep this tab visible during all 14 tests.';
}

function workload(renderer: T.WebGPURenderer, trial: Trial) {
  const scene = new T.Scene();
  const camera = new T.PerspectiveCamera(55, width / height, 0.1, 200);
  camera.position.set(0, 18, 30);
  camera.lookAt(0, 0, 0);
  const floor = new T.Mesh(new T.PlaneGeometry(60, 60), new T.MeshStandardMaterial({ roughness: 0.85 }));
  floor.rotation.x = -Math.PI / 2;
  scene.add(floor, new T.HemisphereLight(0x8090ff, 0x101010, 0.15));
  const random = mulberry32(seed);
  const boxes = new T.InstancedMesh(new T.BoxGeometry(), new T.MeshStandardMaterial(), 81);
  for (let i = 0; i < boxes.count; i++) {
    const h = 1 + random() * 6;
    boxes.setMatrixAt(i, new T.Matrix4().makeScale(1.2, h, 1.2).setPosition((i % 9 - 4) * 6, h / 2, (Math.floor(i / 9) - 4) * 6));
  }
  scene.add(boxes);
  const lights = Array.from({ length: trial.lights }, () => {
    const light = new T.PointLight(new T.Color().setHSL(random(), 0.85, 0.65), 8, trial.range);
    scene.add(light);
    return { light, x: random() * 24 - 12, z: random() * 36 - 18 };
  });
  let t = 0;
  return () => {
    t += 1 / 60;
    for (const { light, x, z } of lights) light.position.set(x + Math.cos(t + z), 2, z + Math.sin(t + x));
    renderer.render(scene, camera);
  };
}

async function measure(trial: Trial, signal: AbortSignal, references: Map<Backend, Uint8ClampedArray>) {
  if (trial.backend === 'WebGPU' && !navigator.gpu) return null;
  const renderer = new T.WebGPURenderer({ forceWebGL: trial.backend === 'WebGL2', antialias: trial.antialias ?? true });
  const canvas = renderer.domElement as HTMLCanvasElement;
  let lighting: NoctilLighting | undefined;
  let failure: Error | undefined;
  const check = () => {
    signal.throwIfAborted();
    if (failure) throw failure;
  };
  try {
    if (trial.mode === 'Noctil') {
      lighting = await NoctilLighting.create({ maxLights: 160, binning: 'cpu', shadows: false, cutoff: trial.cutoff ?? 0, cutoffFade: trial.cutoffFade });
      renderer.lighting = lighting;
    }
    await renderer.init();
    const { device, gl } = renderer.backend as { device?: GPUDevice; gl?: WebGL2RenderingContext };
    if (trial.backend === 'WebGPU' && !device) return null;
    if (trial.backend === 'WebGL2' && !gl) throw new Error('Expected WebGL2');
    device?.addEventListener('uncapturederror', e => { failure = new Error((e as GPUUncapturedErrorEvent).error.message); });
    renderer.onDeviceLost = () => { failure = new Error('GPU device lost'); };
    renderer.setSize(width, height, false);
    stage.replaceChildren(canvas);
    const draw = workload(renderer, trial);
    const times: number[] = [];
    let last = 0;
    let capture: Uint8ClampedArray | undefined;
    await new Promise<void>((resolve, reject) => {
      const stop = () => reject(signal.reason);
      signal.addEventListener('abort', stop, { once: true });
      const finish = (error?: unknown) => {
        signal.removeEventListener('abort', stop);
        if (error) reject(error);
        else resolve();
      };
      renderer.setAnimationLoop(() => {
        try {
          check();
          draw();
          const now = performance.now();
          if (last) times.push(now - last);
          last = now;
          if (times.length === warmup + intervals) {
            // Read the same animation step before the canvas is presented.
            // Neither the animation intervals nor timed batches include readback.
            if (compare) {
              const copy = document.createElement('canvas');
              copy.width = width;
              copy.height = height;
              const ctx = copy.getContext('2d')!;
              ctx.drawImage(canvas, 0, 0);
              capture = ctx.getImageData(0, 0, width, height).data;
            }
            finish();
          }
        } catch (error) {
          finish(error);
        }
      }).catch(finish);
    });
    await renderer.setAnimationLoop(null);
    let rgbErrorPct: number | undefined;
    if (capture) {
      const reference = trial.cutoff === 0 ? capture : references.get(trial.backend);
      if (!reference) throw new Error('Missing cutoff reference');
      rgbErrorPct = imageError(reference, capture);
    }
    const bench = benchOf(renderer, draw);
    if (!bench) throw new Error('GPU completion unavailable');
    const costs: number[] = [];
    for (let i = 0; i < batches; i++) {
      await new Promise(requestAnimationFrame);
      check();
      costs.push((await bench(1, frames)).ms);
    }
    check();
    if (gl && (gl.isContextLost() || gl.getError() !== gl.NO_ERROR)) throw new Error('WebGL error');
    const samples = times.slice(warmup);
    const stats = summarize(samples, costs);
    if (capture && trial.cutoff === 0) references.set(trial.backend, capture);
    return { ...stats, intervalsMs: samples, batchesMs: costs, rgbErrorPct };
  } finally {
    canvas.remove();
    lighting?.dispose();
    const gl = (renderer.backend as { gl?: WebGL2RenderingContext }).gl;
    await renderer.dispose();
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
  }
}

type Result = Trial & { sample?: Awaited<ReturnType<typeof measure>>; error?: string };

function show(result: Result) {
  const row = rows.insertRow();
  const { mode, backend, lights, range, sample } = result;
  const labels = msaa ? [control ? mode : backend, lights, range, result.antialias ? 'On' : 'Off']
    : compare ? [backend, result.cutoff!, result.cutoff ? result.cutoffFade! : '–', sample?.rgbErrorPct?.toFixed(2) ?? '–'] : [mode, backend, lights, range];
  for (const text of labels) row.insertCell().textContent = String(text);
  if (sample) {
    for (const value of [sample.fps, sample.p95Ms, sample.batchMs]) row.insertCell().textContent = value.toFixed(2);
  } else {
    const cell = row.insertCell();
    cell.colSpan = 3;
    cell.textContent = result.error ?? 'Unavailable';
  }
}

function download(id: string, text: string, type: string, file: string) {
  const link = document.querySelector<HTMLAnchorElement>('#' + id)!;
  if (link.href) URL.revokeObjectURL(link.href);
  link.href = URL.createObjectURL(new Blob([text], { type }));
  link.download = file;
  link.hidden = false;
}

async function run() {
  start.disabled = true;
  rows.replaceChildren();
  document.querySelectorAll('a[download]').forEach(link => link.setAttribute('hidden', ''));
  const name = new Date().toISOString().replace(/[:.]/g, '-') + '-benchmark';
  const results: Result[] = [];
  const reverse = params.has('reverse');
  const references = new Map<Backend, Uint8ClampedArray>();
  const plan = control ? webgpuTrials() : msaa ? msaaTrials() : compare ? cutoffTrials(reverse) : trials();
  if (!compare && reverse) plan.reverse();
  const controller = new AbortController();
  const hide = () => { if (document.hidden) controller.abort(new Error('Page hidden')); };
  document.addEventListener('visibilitychange', hide);
  hide();
  const signal = controller.signal;
  const wake = await navigator.wakeLock?.request('screen').catch(() => null);
  try {
    for (const trial of plan) {
      if (signal.aborted) break;
      status.textContent = `${results.length + 1} / ${plan.length} · ${trial.mode} ${trial.backend} · ${trial.lights} lights · range ${trial.range}`;
      if (msaa) status.textContent += trial.antialias ? ' · MSAA on' : ' · MSAA off';
      if (compare) status.textContent += ' · cutoff ' + trial.cutoff + ' ' + trial.cutoffFade;
      const result: Result = { ...trial };
      try {
        result.sample = await measure(trial, signal, references);
      } catch (error) {
        result.error = String(error);
      }
      results.push(result);
      show(result);
    }
  } finally {
    document.removeEventListener('visibilitychange', hide);
    await wake?.release().catch(() => {});
    start.disabled = false;
  }
  const measured = results.filter(r => r.sample).length;
  const failed = results.filter(r => r.error).length;
  const state = signal.aborted ? 'Interrupted' : 'Finished';
  status.textContent = `${state} · ${measured} measured · ${failed} failed · ${results.length - measured - failed} unavailable`;
  const report = { run: name, state, three: T.REVISION, browser: navigator.userAgent, settings, reverse, results };
  const json = JSON.stringify(report);
  download('json', json, 'application/json', name + '.json');
  const csv = ['mode,backend,lights,range,status,fps,p95_ms,batch_ms'];
  for (const { mode, backend, lights, range, sample, error } of results) {
    csv.push([mode, backend, lights, range, sample ? 'ok' : error ? 'failed' : 'unavailable', sample?.fps, sample?.p95Ms, sample?.batchMs].join(','));
  }
  if (msaa) {
    csv[0] += ',antialias';
    results.forEach((r, i) => { csv[i + 1] += ',' + r.antialias; });
  }
  if (compare) {
    csv[0] += ',cutoff,fade,rgb_error_pct';
    results.forEach((r, i) => { csv[i + 1] += ',' + r.cutoff + ',' + r.cutoffFade + ',' + (r.sample?.rgbErrorPct ?? ''); });
  }
  download('csv', csv.join('\n'), 'text/csv', name + '.csv');
  if (import.meta.env.DEV && params.has('inspect')) {
    const response = await fetch('/__inspect', { method: 'POST', body: json }).catch(() => null);
    if (!response?.ok) status.textContent += ' · Server copy failed';
  }
}

start.onclick = run;
if (params.has('run')) void run();
