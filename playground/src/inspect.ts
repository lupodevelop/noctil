// `?inspect` on any playground page sends what the page measures to the dev
// server, which appends it to playground/inspect/<run>.jsonl: device and
// adapter once, then each second the frame intervals (fps, p50, p95, max),
// renderer counters and shadow use, and every error as it happens.
// `?inspect=600` stops after 600 s with a summary of the whole run.
// Add `&inspectFrames=30000` to stop the animation after that many scene renders.
import type { WebGPURenderer } from 'three/webgpu';

export let inspectFrame: ((renderer: WebGPURenderer) => void) | undefined;
const params = new URLSearchParams(location.search);

if (params.has('inspect')) {
  const seconds = Number(params.get('inspect')) || Infinity;
  const target = Number(params.get('inspectFrames'));
  const limit = Number.isSafeInteger(target) && target > 0 ? target : Infinity;
  const run = `${new Date().toISOString().replace(/[:.]/g, '-')}-${location.pathname.replace(/\W/g, '') || 'main'}`;
  const send = (kind: string, data: object) =>
    fetch('/__inspect', { method: 'POST', body: JSON.stringify({ run, kind, t: Math.round(performance.now()), ...data }), keepalive: true }).catch(() => {});

  // Pages mark the steps of their loading: `dispatchEvent(new CustomEvent('phase', { detail: 'name' }))`.
  addEventListener('phase', (e) => send('phase', { name: (e as CustomEvent<string>).detail }));
  addEventListener('error', (e) => send('error', { message: e.message, at: `${e.filename}:${e.lineno}` }));
  addEventListener('unhandledrejection', (e) => send('error', { message: String(e.reason?.stack ?? e.reason) }));
  send('start', { url: location.href, ua: navigator.userAgent, dpr: devicePixelRatio, screen: [screen.width, screen.height], cores: navigator.hardwareConcurrency });

  type Playground = { renderer: { setAnimationLoop(loop: null): void; getPixelRatio(): number; backend: { device?: GPUDevice; isWebGPUBackend?: boolean }; info: { render: { drawCalls: number; triangles: number }; memory: { textures: number; geometries: number } }; lighting: { quality?: string; shadowUsage?(): unknown }; domElement: HTMLCanvasElement } };
  const playground = () => (window as unknown as { playground?: Playground }).playground;

  const watchDevice = (device: GPUDevice) => {
    device.addEventListener('uncapturederror', (e) => send('error', { message: `gpu: ${(e as GPUUncapturedErrorEvent).error.message}` }));
    // After a loss every frame throws: the loop stops, so the errors do not flood the dev server.
    device.lost.then((info) => {
      send('error', { frames, message: `device lost: ${info.reason} ${info.message}` });
      playground()?.renderer.setAnimationLoop(null);
      finish('device-lost');
    });
  };

  const all: number[] = [];
  let second: number[] = [];
  let last = 0;
  let frames = 0;
  let previousFrames = 0;
  let ended = false;
  const started = performance.now();
  const sorted = (a: number[]) => [...a].sort((x, y) => x - y);
  const at = (s: number[], q: number) => s[Math.min(s.length - 1, Math.floor(q * s.length))] ?? 0;
  const round = (v: number) => Math.round(v * 100) / 100;

  // Count one completed render call per scene frame, excluding loading,
  // nested passes and browser callbacks after the render loop stops.
  inspectFrame = (renderer) => {
    const now = performance.now();
    if (last) second.push(now - last);
    last = now;
    frames++;
    if (frames === limit) {
      renderer.setAnimationLoop(null);
      finish('frames');
    }
  };

  const attach = () => {
    if (ended) return;
    const p = playground();
    if (p) {
      const { device } = p.renderer.backend;
      if (device) watchDevice(device);
      const c = p.renderer.domElement;
      send('ready', { backend: p.renderer.backend.isWebGPUBackend ? 'webgpu' : 'webgl', canvas: [c.width, c.height], features: device && [...device.features], limits: device && { maxTextureArrayLayers: device.limits.maxTextureArrayLayers, maxStorageBuffersPerShaderStage: device.limits.maxStorageBuffersPerShaderStage, maxStorageBufferBindingSize: device.limits.maxStorageBufferBindingSize } });
    } else requestAnimationFrame(attach);
  };
  requestAnimationFrame(attach);

  function finish(reason: 'frames' | 'device-lost' | 'timeout') {
    if (ended) return;
    ended = true;
    inspectFrame = undefined;
    clearInterval(timer);
    const a = sorted(all.concat(second));
    send('end', { reason, frames, p50: round(at(a, 0.5)), p95: round(at(a, 0.95)), p99: round(at(a, 0.99)), max: round(a.at(-1) ?? 0) });
  }

  const timer = setInterval(() => {
    const p = playground();
    const s = sorted(second);
    all.push(...second);
    second = [];
    const { render, memory } = p?.renderer.info ?? { render: undefined, memory: undefined };
    send('second', {
      frames,
      fps: frames - previousFrames,
      p50: round(at(s, 0.5)),
      p95: round(at(s, 0.95)),
      max: round(s.at(-1) ?? 0),
      draws: render?.drawCalls,
      triangles: render?.triangles,
      textures: memory?.textures,
      geometries: memory?.geometries,
      pixelRatio: p?.renderer.getPixelRatio(),
      quality: p?.renderer.lighting.quality,
      shadows: p?.renderer.lighting.shadowUsage?.(),
      hidden: document.hidden,
    });
    previousFrames = frames;
    if ((performance.now() - started) / 1000 >= seconds) finish('timeout');
  }, 1000);
}
