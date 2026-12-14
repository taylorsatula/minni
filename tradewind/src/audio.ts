// Procedural soundtrack and ambience (Web Audio). The music is an original slow-groove
// cue: 83 BPM, centered on E, a chromatic inner line (D# - D - C# - B) over a deep bass,
// warm and muffled. The ambience is driven by the simulation: wind noise by the apparent
// wind, water rush by boat speed, flogging cloth by how hard the sails are actually moving.

import type { HudState } from './sim/protocol';

const BPM = 83;
const midi = (n: number) => 440 * Math.pow(2, (n - 69) / 12);
// E1=28, B1=35, A1=33
const CHORDS = [
  { bass: 28, notes: [52, 56, 59, 63] }, // Emaj7: E G# B D#
  { bass: 28, notes: [52, 56, 59, 62] }, // E7: E G# B D
  { bass: 33, notes: [57, 61, 64, 68, 71] }, // Amaj9: A C# E G# B
  { bass: 35, notes: [59, 64, 66, 68] }, // B6sus: B E F# G#
];
const LEAD = [
  // [bar, beat, midi, beats]
  [0, 0.5, 76, 1], [0, 2, 75, 1.5], [0, 3.5, 71, 0.5],
  [1, 0, 74, 2], [1, 2.5, 71, 0.5], [1, 3, 68, 1],
  [2, 0.5, 73, 1], [2, 1.5, 71, 0.5], [2, 2, 69, 2],
  [3, 0, 68, 1], [3, 1, 66, 1], [3, 2.5, 64, 1.5],
];

function noiseBuffer(ctx: AudioContext, seconds: number, brown = false) {
  const b = ctx.createBuffer(1, Math.floor(ctx.sampleRate * seconds), ctx.sampleRate);
  const d = b.getChannelData(0);
  let last = 0;
  for (let i = 0; i < d.length; i++) {
    const w = Math.random() * 2 - 1;
    if (brown) {
      last = (last + 0.02 * w) / 1.02;
      d[i] = last * 3.5;
    } else d[i] = w;
  }
  return b;
}

export class Music {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private musicBus!: GainNode;
  private verb!: ConvolverNode;
  private echo!: GainNode;
  private noise!: AudioBuffer;
  private nextTime = 0;
  private step = 0; // sixteenth notes
  private timer = 0;
  private muted = false;
  /** Whether the soundtrack plays (ambience always does). */
  enabled = true;
  private windGain!: GainNode;
  private windFilter!: BiquadFilterNode;
  private waterGain!: GainNode;
  private flogGain!: GainNode;
  private flogLfo!: OscillatorNode;

  start() {
    if (this.ctx) return;
    this.muted = !this.enabled;
    const ctx = new AudioContext();
    this.ctx = ctx;
    this.noise = noiseBuffer(ctx, 2);
    this.master = ctx.createGain();
    this.master.gain.value = 0.8;
    // warm, muffled master: gentle saturation then a low-pass
    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(1024);
    for (let i = 0; i < 1024; i++) {
      const x = (i / 1023) * 2 - 1;
      curve[i] = Math.tanh(1.6 * x) / Math.tanh(1.6);
    }
    shaper.curve = curve;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 2400;
    lp.Q.value = 0.4;
    this.musicBus = ctx.createGain();
    this.musicBus.gain.value = this.enabled ? 0.55 : 0;
    this.musicBus.connect(shaper).connect(lp).connect(this.master);
    this.master.connect(ctx.destination);
    // reverb from a decaying noise impulse
    this.verb = ctx.createConvolver();
    const ir = ctx.createBuffer(2, ctx.sampleRate * 2.6, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = ir.getChannelData(c);
      for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / d.length, 3.2);
    }
    this.verb.buffer = ir;
    const vg = ctx.createGain();
    vg.gain.value = 0.35;
    this.verb.connect(vg).connect(lp);
    // one shared dotted-eighth echo for the keys
    this.echo = ctx.createGain();
    const d = ctx.createDelay(1);
    d.delayTime.value = (60 / BPM) * 0.75;
    const fb = ctx.createGain();
    fb.gain.value = 0.35;
    const df = ctx.createBiquadFilter();
    df.type = 'lowpass';
    df.frequency.value = 1400;
    this.echo.connect(d);
    d.connect(df).connect(fb).connect(d);
    df.connect(this.musicBus);
    this.ambience();
    this.nextTime = ctx.currentTime + 0.1;
    this.timer = window.setInterval(() => this.schedule(), 25);
  }

  toggle() {
    if (!this.ctx) return;
    this.muted = !this.muted;
    this.musicBus.gain.setTargetAtTime(this.muted ? 0 : 0.55, this.ctx.currentTime, 0.3);
  }

  private ambience() {
    const ctx = this.ctx!;
    const src = (buf: AudioBuffer) => {
      const s = ctx.createBufferSource();
      s.buffer = buf;
      s.loop = true;
      s.start();
      return s;
    };
    // wind: band-passed noise, louder and brighter with the apparent wind
    this.windFilter = ctx.createBiquadFilter();
    this.windFilter.type = 'bandpass';
    this.windFilter.frequency.value = 500;
    this.windFilter.Q.value = 0.7;
    this.windGain = ctx.createGain();
    this.windGain.gain.value = 0;
    src(noiseBuffer(ctx, 3)).connect(this.windFilter).connect(this.windGain).connect(this.master);
    // water rush along the hull
    const wf = ctx.createBiquadFilter();
    wf.type = 'lowpass';
    wf.frequency.value = 700;
    this.waterGain = ctx.createGain();
    this.waterGain.gain.value = 0;
    src(noiseBuffer(ctx, 3, true)).connect(wf).connect(this.waterGain).connect(this.master);
    // flogging sailcloth: noise chopped at the flap rate
    const ff = ctx.createBiquadFilter();
    ff.type = 'bandpass';
    ff.frequency.value = 900;
    ff.Q.value = 0.9;
    this.flogGain = ctx.createGain();
    this.flogGain.gain.value = 0;
    const am = ctx.createGain();
    am.gain.value = 0;
    this.flogLfo = ctx.createOscillator();
    this.flogLfo.type = 'square';
    this.flogLfo.frequency.value = 7;
    const lfoAmt = ctx.createGain();
    lfoAmt.gain.value = 0.5;
    this.flogLfo.connect(lfoAmt).connect(am.gain);
    const bias = ctx.createConstantSource();
    bias.offset.value = 0.5;
    bias.connect(am.gain);
    bias.start();
    this.flogLfo.start();
    src(noiseBuffer(ctx, 2)).connect(ff).connect(am).connect(this.flogGain).connect(this.master);
  }

  setSea(h: HudState) {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    const aw = h.aws;
    this.windGain.gain.setTargetAtTime(Math.min(0.35, 0.0016 * aw * aw), t, 0.2);
    this.windFilter.frequency.setTargetAtTime(300 + 60 * aw, t, 0.3);
    this.waterGain.gain.setTargetAtTime(Math.min(0.5, 0.05 * Math.abs(h.speed) + 0.012), t, 0.2);
    const flog = Math.max(0, Math.max(h.mainLuff, h.jibLuff) - 0.5);
    this.flogGain.gain.setTargetAtTime(Math.min(0.4, 0.25 * flog), t, 0.1);
    this.flogLfo.frequency.setTargetAtTime(5 + 2 * Math.max(h.mainLuff, h.jibLuff), t, 0.2);
  }

  private schedule() {
    const ctx = this.ctx!;
    const s16 = 60 / BPM / 4;
    while (this.nextTime < ctx.currentTime + 0.12) {
      this.playStep(this.step, this.nextTime, s16);
      // light swing on the off sixteenths
      this.nextTime += s16 * (this.step % 2 === 0 ? 1.12 : 0.88);
      this.step = (this.step + 1) % 64;
    }
  }

  private playStep(step: number, t: number, s16: number) {
    const bar = Math.floor(step / 16), sixteenth = step % 16, beat = sixteenth / 4;
    const ch = CHORDS[bar];
    const beatLen = s16 * 4;
    // drums
    if (sixteenth === 0 || sixteenth === 10) this.kick(t);
    if (sixteenth === 4 || sixteenth === 12) this.snare(t);
    if (sixteenth % 2 === 0) this.hat(t, sixteenth % 4 === 2 ? 0.05 : 0.025);
    // bass: root on 1, a push before 3, the fifth to walk
    if (sixteenth === 0) this.bass(ch.bass, t, beatLen * 1.6);
    if (sixteenth === 7) this.bass(ch.bass, t, beatLen * 0.4);
    if (sixteenth === 8) this.bass(ch.bass + 12, t, beatLen * 0.9);
    if (sixteenth === 14) this.bass(ch.bass + 7, t, beatLen * 0.5);
    // pad on each bar, re-struck lightly mid-bar
    if (sixteenth === 0) this.pad(ch.notes, t, beatLen * 4.1, 0.05);
    if (sixteenth === 10) this.pad(ch.notes.slice(1), t, beatLen * 1.4, 0.025);
    // lead
    for (const [b, bt, n, len] of LEAD) if (b === bar && Math.abs(bt - beat) < 1e-6) this.keys(n, t, len * beatLen);
  }

  private env(g: GainNode, t: number, a: number, peak: number, d: number) {
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(peak, t + a);
    g.gain.setTargetAtTime(0, t + a, d);
  }

  private kick(t: number) {
    const ctx = this.ctx!;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.setValueAtTime(120, t);
    o.frequency.exponentialRampToValueAtTime(42, t + 0.12);
    this.env(g, t, 0.004, 0.9, 0.12);
    o.connect(g).connect(this.musicBus);
    o.start(t);
    o.stop(t + 0.6);
  }
  private snare(t: number) {
    const ctx = this.ctx!;
    const n = ctx.createBufferSource();
    n.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.value = 1500;
    f.Q.value = 0.8;
    const g = ctx.createGain();
    this.env(g, t, 0.002, 0.28, 0.07);
    n.connect(f).connect(g).connect(this.musicBus);
    g.connect(this.verb);
    n.start(t, Math.random());
    n.stop(t + 0.4);
    const o = ctx.createOscillator(), og = ctx.createGain();
    o.frequency.setValueAtTime(190, t);
    o.frequency.exponentialRampToValueAtTime(150, t + 0.08);
    this.env(og, t, 0.002, 0.2, 0.05);
    o.connect(og).connect(this.musicBus);
    o.start(t);
    o.stop(t + 0.3);
  }
  private hat(t: number, v: number) {
    const ctx = this.ctx!;
    const n = ctx.createBufferSource();
    n.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = 'highpass';
    f.frequency.value = 6500;
    const g = ctx.createGain();
    this.env(g, t, 0.001, v, 0.025);
    n.connect(f).connect(g).connect(this.musicBus);
    n.start(t, Math.random());
    n.stop(t + 0.15);
  }
  private bass(n: number, t: number, len: number) {
    const ctx = this.ctx!;
    const o = ctx.createOscillator(), o2 = ctx.createOscillator(), g = ctx.createGain(), f = ctx.createBiquadFilter();
    o.type = 'sine';
    o2.type = 'triangle';
    o.frequency.value = midi(n + 12);
    o2.frequency.value = midi(n + 12) * 1.003;
    f.type = 'lowpass';
    f.frequency.value = 320;
    const og = ctx.createGain();
    og.gain.value = 0.35;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.55, t + 0.01);
    g.gain.setTargetAtTime(0.38, t + 0.02, 0.15);
    g.gain.setTargetAtTime(0, t + len, 0.05);
    o.connect(g);
    o2.connect(og).connect(g);
    g.connect(f).connect(this.musicBus);
    o.start(t);
    o2.start(t);
    o.stop(t + len + 0.4);
    o2.stop(t + len + 0.4);
  }
  private pad(notes: number[], t: number, len: number, vol: number) {
    const ctx = this.ctx!;
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.setValueAtTime(500, t);
    f.frequency.linearRampToValueAtTime(1100, t + len * 0.5);
    f.frequency.linearRampToValueAtTime(600, t + len);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vol, t + 0.35);
    g.gain.setTargetAtTime(0, t + len - 0.2, 0.3);
    g.connect(f);
    f.connect(this.musicBus);
    f.connect(this.verb);
    for (const n of notes)
      for (const det of [-7, 6]) {
        const o = ctx.createOscillator();
        o.type = 'sawtooth';
        o.frequency.value = midi(n);
        o.detune.value = det;
        // tape wobble
        const lfo = ctx.createOscillator(), la = ctx.createGain();
        lfo.frequency.value = 0.35;
        la.gain.value = 6;
        lfo.connect(la).connect(o.detune);
        o.connect(g);
        o.start(t);
        lfo.start(t);
        o.stop(t + len + 1.5);
        lfo.stop(t + len + 1.5);
      }
  }
  private keys(n: number, t: number, len: number) {
    // soft FM electric piano
    const ctx = this.ctx!;
    const car = ctx.createOscillator(), mod = ctx.createOscillator(), mg = ctx.createGain(), g = ctx.createGain();
    car.frequency.value = midi(n);
    mod.frequency.value = midi(n) * 2;
    mg.gain.setValueAtTime(midi(n) * 1.2, t);
    mg.gain.setTargetAtTime(midi(n) * 0.15, t, 0.25);
    mod.connect(mg).connect(car.frequency);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.11, t + 0.01);
    g.gain.setTargetAtTime(0.04, t + 0.02, 0.4);
    g.gain.setTargetAtTime(0, t + len, 0.25);
    car.connect(g);
    g.connect(this.musicBus);
    g.connect(this.verb);
    g.connect(this.echo);
    car.start(t);
    mod.start(t);
    car.stop(t + len + 2);
    mod.stop(t + len + 2);
  }
}
