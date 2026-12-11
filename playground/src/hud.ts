/** A HUD line: label and value pairs. An empty label shows the value alone. */
export type HudLine = [string, string][];

const escape = (text: string) => text.replace(/[&<]/g, (c) => (c === '&' ? '&amp;' : '&lt;'));

export function showHud(element: HTMLElement, lines: HudLine[]): void {
  element.innerHTML = lines
    .map((line) => `<div>${line.map(([k, v]) => (k ? `<span>${k}</span> ${escape(v)}` : escape(v))).join('&emsp;')}</div>`)
    .join('');
}

const BARS = '▁▂▃▄▅▆▇█';
/** The last frame times as bars, from 8 ms (lowest) to 50 ms. */
export const sparkline = (times: number[]) =>
  times
    .slice(-40)
    .map((t) => BARS[Math.min(7, Math.max(0, Math.round(((t - 8) / 42) * 7)))])
    .join('');

/**
 * Draws the HUD lines at the top right of `context`, as the page shows them,
 * for recordings: a canvas stream leaves the HTML out. Each line is laid out
 * from the right, value then label, pair after pair.
 */
export function drawHud(context: CanvasRenderingContext2D, lines: HudLine[]): void {
  const unit = context.canvas.height / 900;
  const line = 20 * unit;
  const right = context.canvas.width - 24 * unit;
  context.font = `600 ${13 * unit}px ui-monospace, Menlo, monospace`;
  context.textBaseline = 'top';
  context.shadowColor = 'rgba(0, 0, 0, 0.95)';
  context.shadowBlur = 5 * unit;
  // A dark outline keeps the text legible over bright signs.
  context.lineWidth = 3 * unit;
  context.strokeStyle = 'rgba(0, 0, 0, 0.7)';
  lines.forEach((pairs, k) => {
    const y = 20 * unit + k * line;
    let x = right;
    for (const [key, value] of [...pairs].reverse()) {
      context.fillStyle = '#f2f2f2';
      context.textAlign = 'right';
      context.strokeText(value, x, y);
      context.fillText(value, x, y);
      x -= context.measureText(value).width;
      if (key) {
        x -= 6 * unit;
        context.fillStyle = 'rgba(255, 255, 255, 0.55)';
        context.strokeText(key, x, y);
        context.fillText(key, x, y);
        x -= context.measureText(key).width;
      }
      x -= 18 * unit;
    }
  });
  context.shadowBlur = 0;
  context.textAlign = 'left';
}
