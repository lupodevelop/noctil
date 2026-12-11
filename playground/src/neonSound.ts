/**
 * The sign's sounds, made with Web Audio: the transformer's hum, the buzz
 * of the glass, a tick when a tube strikes, sparks, the thump of the power
 * cut and the rain. Everything plays into `stream` too, for recordings.
 * Browsers start audio only after a click: call `start` from one.
 */
export class NeonSound {
  readonly context = new AudioContext();
  readonly stream: MediaStream;
  private readonly master: GainNode;
  private readonly hum: GainNode;
  private readonly buzz: GainNode;
  private readonly noise: AudioBuffer;

  constructor() {
    const c = this.context;
    this.master = c.createGain();
    this.master.gain.value = 0.8;
    const out = c.createMediaStreamDestination();
    this.master.connect(c.destination);
    this.master.connect(out);
    this.stream = out.stream;

    // Two seconds of white noise, looped by every noisy voice.
    this.noise = c.createBuffer(1, c.sampleRate * 2, c.sampleRate);
    const data = this.noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;

    // Mains hum: 50 Hz and its harmonics, dark.
    this.hum = c.createGain();
    this.hum.gain.value = 0;
    const humFilter = c.createBiquadFilter();
    humFilter.type = 'lowpass';
    humFilter.frequency.value = 420;
    humFilter.connect(this.hum).connect(this.master);
    for (const [frequency, type, level] of [
      [50, 'sine', 1],
      [100, 'sawtooth', 0.35],
      [150, 'sine', 0.25],
    ] as const) {
      const o = c.createOscillator();
      o.type = type;
      o.frequency.value = frequency;
      const g = c.createGain();
      g.gain.value = level;
      o.connect(g).connect(humFilter);
      o.start();
    }

    // The glass buzzes: a 120 Hz sawtooth and noise around 240 Hz.
    this.buzz = c.createGain();
    this.buzz.gain.value = 0;
    const buzzSource = this.loopedNoise();
    const band = c.createBiquadFilter();
    band.type = 'bandpass';
    band.frequency.value = 240;
    band.Q.value = 3;
    const saw = c.createOscillator();
    saw.type = 'sawtooth';
    saw.frequency.value = 120;
    const sawLevel = c.createGain();
    sawLevel.gain.value = 0.25;
    buzzSource.connect(band).connect(this.buzz);
    saw.connect(sawLevel).connect(this.buzz);
    this.buzz.connect(this.master);
    saw.start();

    // Rain: soft broadband noise, steady.
    const rain = this.loopedNoise();
    const low = c.createBiquadFilter();
    low.type = 'lowpass';
    low.frequency.value = 2600;
    const high = c.createBiquadFilter();
    high.type = 'highpass';
    high.frequency.value = 400;
    const rainLevel = c.createGain();
    rainLevel.gain.value = 0.05;
    rain.connect(low).connect(high).connect(rainLevel).connect(this.master);
  }

  start(): Promise<void> {
    return this.context.resume();
  }

  /** `lit` is the share of glass alight, 0 to 1; `unsteady` how much of it stutters. */
  set(lit: number, unsteady: number): void {
    const now = this.context.currentTime;
    this.hum.gain.setTargetAtTime(0.06 * Math.min(1, lit * 1.5), now, 0.05);
    this.buzz.gain.setTargetAtTime(0.02 * lit + 0.12 * unsteady, now, 0.01);
  }

  /** The tick of an electrode striking. */
  strike(): void {
    this.burst(0.03, 3000, 0.25);
    this.tone(3400, 0.08, 0.05);
  }

  /** A shower of sparks: a crackle of short bursts. */
  sparks(): void {
    for (let k = 0; k < 9; k++) setTimeout(() => this.burst(0.012 + Math.random() * 0.02, 2000 + Math.random() * 4000, 0.3), Math.random() * 450);
  }

  /** The power going: a low thump. */
  cut(): void {
    this.tone(62, 0.45, 0.5, 30);
    this.burst(0.05, 900, 0.2);
  }

  private loopedNoise(): AudioBufferSourceNode {
    const source = this.context.createBufferSource();
    source.buffer = this.noise;
    source.loop = true;
    source.start(0, Math.random() * 2);
    return source;
  }

  private burst(seconds: number, frequency: number, level: number): void {
    const c = this.context;
    const source = c.createBufferSource();
    source.buffer = this.noise;
    const filter = c.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.value = frequency;
    const gain = c.createGain();
    const now = c.currentTime;
    gain.gain.setValueAtTime(level, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + seconds);
    source.connect(filter).connect(gain).connect(this.master);
    source.start(now, Math.random() * 1.5, seconds + 0.02);
  }

  private tone(frequency: number, seconds: number, level: number, endFrequency = frequency): void {
    const c = this.context;
    const o = c.createOscillator();
    const gain = c.createGain();
    const now = c.currentTime;
    o.frequency.setValueAtTime(frequency, now);
    o.frequency.exponentialRampToValueAtTime(endFrequency, now + seconds);
    gain.gain.setValueAtTime(level, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + seconds);
    o.connect(gain).connect(this.master);
    o.start(now);
    o.stop(now + seconds + 0.02);
  }
}
