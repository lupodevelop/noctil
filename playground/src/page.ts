import type * as THREE from 'three/webgpu';

/**
 * Fills the `#controls` form with `values` and reloads the page with the
 * form in the URL whenever a field changes: settings live in the URL, so a
 * configuration reloads cleanly and opens as is on another device.
 */
export function bindControls(values: Record<string, string>): void {
  const form = document.querySelector<HTMLFormElement>('#controls')!;
  for (const [name, value] of Object.entries(values)) (form.elements.namedItem(name) as HTMLSelectElement).value = value;
  form.addEventListener('change', () => {
    const next = new URLSearchParams(location.search);
    for (const [key, value] of new FormData(form)) next.set(key, String(value));
    location.search = next.toString();
  });
}

/** Wires the panel's Show/Hide button; `setOpen` opens or closes the panel from code. */
export function bindPanel() {
  const body = document.querySelector<HTMLElement>('#panel-body')!;
  const toggle = document.querySelector<HTMLButtonElement>('#toggle')!;
  const setOpen = (open: boolean) => {
    body.hidden = !open;
    toggle.textContent = open ? 'Hide' : 'Show';
    toggle.setAttribute('aria-expanded', String(open));
  };
  toggle.addEventListener('click', () => setOpen(!!body.hidden));
  return { body, setOpen };
}

/** Keeps the camera's aspect and the canvas size on the window's. */
export function fitToWindow(renderer: THREE.WebGPURenderer, camera: THREE.PerspectiveCamera): void {
  addEventListener('resize', () => {
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(innerWidth, innerHeight);
  });
}

/**
 * Durations of the last `size` frames, for the HUD. Frames ending in the
 * first `warmupMs` after `start` are left out: shader compilation would
 * dominate the tail.
 */
export class FrameTimes {
  readonly times: number[] = [];
  private last = performance.now();

  constructor(
    private readonly size = 240,
    private readonly warmupMs = 2000,
    readonly start = performance.now(),
  ) {}

  /** Records the frame ending at `now` and returns its duration. */
  tick(now: number): number {
    const duration = now - this.last;
    this.last = now;
    if (now - this.start > this.warmupMs) {
      this.times.push(duration);
      if (this.times.length > this.size) this.times.shift();
    }
    return duration;
  }

  percentile(p: number): number {
    const sorted = [...this.times].sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0;
  }
}

/** Fills a `<dl>` with one term and description per entry of `rows`. */
export function fill(list: HTMLElement, rows: Record<string, unknown>): void {
  list.replaceChildren(
    ...Object.entries(rows).flatMap(([key, value]) => {
      const dt = document.createElement('dt');
      const dd = document.createElement('dd');
      dt.textContent = key;
      dd.textContent = String(value);
      return [dt, dd];
    }),
  );
}

/** A link that downloads the recorded `chunks` as `<name>.mp4` or `.webm`. */
export function downloadLink(chunks: Blob[], mimeType: string, name: string): HTMLAnchorElement {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob(chunks, { type: mimeType.split(';')[0] }));
  link.download = `${name}.${mimeType.startsWith('video/mp4') ? 'mp4' : 'webm'}`;
  link.textContent = 'Download the recording';
  return link;
}
