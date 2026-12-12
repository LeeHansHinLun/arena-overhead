/*
 * A generative soundscape built from independent layers, each toggled on its
 * own bus: wind, a slow drone, sparse bells, birdsong/crickets, and rain
 * whose level follows the real (or overridden) weather.
 */

export type AmbienceLayer = "wind" | "drone" | "bells" | "nature" | "rain";

export const AMBIENCE_LAYERS: { id: AmbienceLayer; label: string; hint: string }[] = [
  { id: "wind", label: "Wind", hint: "air moving over the water" },
  { id: "drone", label: "Drone", hint: "a slow chord under everything" },
  { id: "bells", label: "Bells", hint: "sparse, far-off" },
  { id: "nature", label: "Nature", hint: "birdsong by day, crickets by night" },
  { id: "rain", label: "Rain", hint: "follows the weather overhead" },
];

export const ALL_LAYERS: AmbienceLayer[] = AMBIENCE_LAYERS.map((l) => l.id);

const DAY_SCALE = [293.66, 329.63, 369.99, 440.0, 493.88, 587.33, 659.25, 739.99];
const NIGHT_SCALE = [293.66, 349.23, 392.0, 440.0, 523.25, 587.33, 698.46];

const rand = (a: number, b: number) => a + Math.random() * (b - a);

export class Ambience {
  layers = new Set<AmbienceLayer>(ALL_LAYERS);

  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private windBus!: GainNode;
  private padBus!: GainNode;
  private eventBus!: GainNode;
  private bellBus!: GainNode;
  private rainBus!: GainNode;
  private rainGain!: GainNode;
  private rainFilter!: BiquadFilterNode;
  private windLevel!: GainNode;
  private reverb!: ConvolverNode;
  private majorThird!: GainNode;
  private minorThird!: GainNode;
  private crickets: { gain: GainNode; next: number; period: number }[] = [];
  private timer = 0;
  private suspendTimer = 0;
  private day = 1;
  private on = false;
  private nextBell = 0;
  private nextSong = 0;
  private nextThunder = 0;
  private weather = { rainMmH: 0, snowCmH: 0, windKmh: 12, gustKmh: 20, thunderstorm: 0 };

  get enabled() {
    return this.on;
  }

  private get eventsOn() {
    return this.layers.has("nature");
  }

  async enable() {
    if (!this.ctx) this.build();
    const ctx = this.ctx!;
    window.clearTimeout(this.suspendTimer);
    await ctx.resume();
    const t = ctx.currentTime;
    this.master.gain.cancelScheduledValues(t);
    this.master.gain.setTargetAtTime(0.7, t, 1.1);
    this.on = true;
    this.applyLayers(t);
    this.nextBell = t + rand(4, 9);
    this.nextSong = t + rand(2, 6);
    for (const c of this.crickets) c.next = t + rand(0.2, 1);
    window.clearInterval(this.timer);
    this.timer = window.setInterval(this.tick, 200);
  }

  disable() {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    this.master.gain.cancelScheduledValues(t);
    this.master.gain.setTargetAtTime(0, t, 0.35);
    this.on = false;
    window.clearInterval(this.timer);
    this.suspendTimer = window.setTimeout(() => void ctx.suspend(), 2200);
  }

  setLayers(layers: ReadonlySet<AmbienceLayer>) {
    this.layers = new Set(layers);
    if (this.ctx && this.on) this.applyLayers(this.ctx.currentTime);
  }

  private applyLayers(t: number) {
    const k = 1.1;
    const on = (l: AmbienceLayer) => (this.layers.has(l) ? 1 : 0);
    this.windBus.gain.setTargetAtTime(on("wind"), t, k);
    this.padBus.gain.setTargetAtTime(on("drone"), t, k);
    this.eventBus.gain.setTargetAtTime(on("nature"), t, k);
    this.bellBus.gain.setTargetAtTime(on("bells"), t, k);
    this.rainBus.gain.setTargetAtTime(on("rain"), t, k);
    this.applyWeather(t);
  }

  /** Rain, snow-hush, wind strength and thunder follow the sky's weather. */
  setWeather(w: { rainMmH: number; snowCmH: number; windKmh: number; gustKmh: number; thunderstorm: number }) {
    this.weather = w;
    if (this.ctx && this.on) this.applyWeather(this.ctx.currentTime);
  }

  private applyWeather(t: number) {
    if (!this.ctx) return;
    const w = this.weather;
    const rainLevel = Math.min(1, Math.sqrt(w.rainMmH / 6)) * 0.5 +
      Math.min(1, Math.sqrt(w.snowCmH / 2)) * 0.12;
    this.rainGain.gain.setTargetAtTime(rainLevel, t, 1.6);
    this.rainFilter.frequency.setTargetAtTime(w.snowCmH > w.rainMmH ? 900 : 2600 + w.rainMmH * 220, t, 1.6);
    const windLevel = 0.35 + Math.min(1.5, w.windKmh / 38);
    this.windLevel.gain.setTargetAtTime(windLevel, t, 2.2);
  }

  /** 0 = night, 1 = day */
  setDay(v: number) {
    this.day = v;
    if (!this.ctx || !this.on) return;
    const t = this.ctx.currentTime;
    this.majorThird.gain.setTargetAtTime(v, t, 2.5);
    this.minorThird.gain.setTargetAtTime(1 - v, t, 2.5);
  }

  /** A few far-off calls as a flock goes over. */
  flock() {
    if (!this.ctx || !this.on || !this.eventsOn) return;
    const t0 = this.ctx.currentTime + rand(4, 9);
    const n = 3 + Math.floor(Math.random() * 4);
    const pan = rand(-0.7, 0.7);
    for (let i = 0; i < n; i++) {
      const f = rand(1500, 2100);
      this.chirp(t0 + i * rand(0.35, 0.8), f, f * rand(0.78, 0.9), rand(0.16, 0.26), 0.009, pan + rand(-0.2, 0.2));
    }
  }

  dispose() {
    window.clearInterval(this.timer);
    window.clearTimeout(this.suspendTimer);
    void this.ctx?.close();
    this.ctx = null;
    this.on = false;
  }

  /* ------------------------------------------------------------------ graph */

  private build() {
    const Ctor: typeof AudioContext =
      window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new Ctor();
    this.ctx = ctx;

    this.master = ctx.createGain();
    this.master.gain.value = 0;
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -16;
    limiter.ratio.value = 4;
    this.master.connect(limiter).connect(ctx.destination);

    this.reverb = ctx.createConvolver();
    this.reverb.buffer = this.impulse(ctx, 5.5);
    const wet = ctx.createGain();
    wet.gain.value = 0.9;
    this.reverb.connect(wet).connect(this.master);

    this.windBus = ctx.createGain();
    this.windLevel = ctx.createGain();
    this.windLevel.gain.value = 0.7;
    this.windBus.connect(this.windLevel).connect(this.master);
    this.padBus = ctx.createGain();
    this.padBus.connect(this.master);
    this.padBus.connect(this.reverb);
    this.eventBus = ctx.createGain();
    this.eventBus.connect(this.master);
    this.bellBus = ctx.createGain();
    this.bellBus.connect(this.master);
    this.rainBus = ctx.createGain();
    this.rainBus.connect(this.master);

    const lfo = (freq: number, depth: number, target: AudioParam) => {
      const o = ctx.createOscillator();
      o.frequency.value = freq;
      const g = ctx.createGain();
      g.gain.value = depth;
      o.connect(g).connect(target);
      o.start();
    };

    // --- wind
    const noise = this.noise(ctx, 7);
    const source = (rate: number) => {
      const s = ctx.createBufferSource();
      s.buffer = noise;
      s.loop = true;
      s.playbackRate.value = rate;
      s.start(0, Math.random() * 5);
      return s;
    };

    const gust = ctx.createBiquadFilter();
    gust.type = "bandpass";
    gust.frequency.value = 430;
    gust.Q.value = 0.7;
    const gustGain = ctx.createGain();
    gustGain.gain.value = 0.09;
    source(1).connect(gust).connect(gustGain).connect(this.windBus);
    lfo(0.071, 170, gust.frequency);
    lfo(0.043, 90, gust.frequency);
    lfo(0.113, 0.038, gustGain.gain);
    lfo(0.029, 0.03, gustGain.gain);

    const low = ctx.createBiquadFilter();
    low.type = "lowpass";
    low.frequency.value = 170;
    const lowGain = ctx.createGain();
    lowGain.gain.value = 0.2;
    source(0.55).connect(low).connect(lowGain).connect(this.windBus);
    lfo(0.05, 0.07, lowGain.gain);

    const air = ctx.createBiquadFilter();
    air.type = "highpass";
    air.frequency.value = 4200;
    const airGain = ctx.createGain();
    airGain.gain.value = 0.006;
    source(1.3).connect(air).connect(airGain).connect(this.windBus);

    // --- rain: filtered noise, level set from the weather feed
    this.rainFilter = ctx.createBiquadFilter();
    this.rainFilter.type = "bandpass";
    this.rainFilter.frequency.value = 2800;
    this.rainFilter.Q.value = 0.45;
    this.rainGain = ctx.createGain();
    this.rainGain.gain.value = 0;
    source(1.7).connect(this.rainFilter).connect(this.rainGain).connect(this.rainBus);
    const patter = ctx.createBiquadFilter();
    patter.type = "highpass";
    patter.frequency.value = 5200;
    const patterGain = ctx.createGain();
    patterGain.gain.value = 0.35;
    source(2.3).connect(patter).connect(patterGain).connect(this.rainGain);

    // --- drone
    const padFilter = ctx.createBiquadFilter();
    padFilter.type = "lowpass";
    padFilter.frequency.value = 700;
    padFilter.Q.value = 0.3;
    const pad = ctx.createGain();
    pad.gain.value = 0.45;
    padFilter.connect(pad).connect(this.padBus);
    lfo(0.017, 180, padFilter.frequency);

    const voice = (freq: number, level: number): GainNode => {
      const swell = ctx.createGain();
      swell.gain.value = level;
      lfo(rand(0.025, 0.09), level * 0.55, swell.gain);
      for (const [type, detune] of [["sine", -4], ["triangle", 5]] as const) {
        const o = ctx.createOscillator();
        o.type = type;
        o.frequency.value = freq;
        o.detune.value = detune + rand(-2, 2);
        o.connect(swell);
        o.start();
      }
      const mood = ctx.createGain();
      swell.connect(mood).connect(padFilter);
      return mood;
    };
    voice(73.42, 0.045);
    voice(110.0, 0.04);
    voice(146.83, 0.035);
    voice(220.0, 0.022);
    voice(329.63, 0.012);
    this.majorThird = voice(185.0, 0.024);
    this.minorThird = voice(174.61, 0.024);
    this.majorThird.gain.value = this.day;
    this.minorThird.gain.value = 1 - this.day;

    // --- crickets
    for (const [freq, pan, period] of [[4350, -0.5, 0.62], [4720, 0.45, 0.81]] as const) {
      const o = ctx.createOscillator();
      o.frequency.value = freq;
      const g = ctx.createGain();
      g.gain.value = 0;
      o.connect(g);
      this.output(g, pan, 0.25, this.eventBus);
      o.start();
      this.crickets.push({ gain: g, next: 0, period });
    }
  }

  private noise(ctx: AudioContext, seconds: number) {
    const len = Math.floor(ctx.sampleRate * seconds);
    const buf = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      // pink noise (Paul Kellet's filter)
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
      for (let i = 0; i < len; i++) {
        const w = Math.random() * 2 - 1;
        b0 = 0.99886 * b0 + w * 0.0555179;
        b1 = 0.99332 * b1 + w * 0.0750759;
        b2 = 0.969 * b2 + w * 0.153852;
        b3 = 0.8665 * b3 + w * 0.3104856;
        b4 = 0.55 * b4 + w * 0.5329522;
        b5 = -0.7616 * b5 - w * 0.016898;
        d[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
        b6 = w * 0.115926;
      }
    }
    return buf;
  }

  private impulse(ctx: AudioContext, seconds: number) {
    const len = Math.floor(ctx.sampleRate * seconds);
    const buf = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < len; i++) {
        const t = i / len;
        const w = (Math.random() * 2 - 1) * Math.pow(1 - t, 2.6);
        // the tail darkens as it decays
        const k = 0.75 - 0.6 * t;
        lp += (w - lp) * k;
        d[i] = lp * 0.5;
      }
    }
    return buf;
  }

  /** Route a node to a bus with a stereo position and a reverb send. */
  private output(node: AudioNode, pan: number, send: number, bus: AudioNode) {
    const ctx = this.ctx!;
    let out: AudioNode = node;
    if (typeof ctx.createStereoPanner === "function") {
      const p = ctx.createStereoPanner();
      p.pan.value = Math.max(-1, Math.min(1, pan));
      node.connect(p);
      out = p;
    }
    out.connect(bus);
    if (send > 0) {
      const s = ctx.createGain();
      s.gain.value = send;
      out.connect(s).connect(this.reverb);
    }
  }

  /* ------------------------------------------------------------------ events */

  private tick = () => {
    const ctx = this.ctx;
    if (!ctx || !this.on) return;
    const now = ctx.currentTime;

    if (this.layers.has("bells") && now >= this.nextBell) {
      this.bell(now + 0.05);
      this.nextBell = now + rand(7, 22);
    }

    if (this.layers.has("rain") && this.weather.thunderstorm > 0.15 && now >= this.nextThunder) {
      this.thunder(now + 0.05);
      this.nextThunder = now + rand(6, 20) / Math.max(0.3, this.weather.thunderstorm);
    }

    if (!this.eventsOn) return;

    if (now >= this.nextSong) {
      if (this.day > 0.35) this.song(now + 0.05);
      this.nextSong = now + rand(5, 18);
    }

    const nightLevel = (1 - this.day) * 0.0032;
    for (const c of this.crickets) {
      if (c.next < now - 1) c.next = now + rand(0.1, 0.5);
      while (c.next < now + 0.5) {
        if (nightLevel > 0.0003 && c.next > now) {
          for (let i = 0; i < 3; i++) {
            const t = c.next + i * 0.047;
            c.gain.gain.setValueAtTime(0, t);
            c.gain.gain.linearRampToValueAtTime(nightLevel, t + 0.006);
            c.gain.gain.linearRampToValueAtTime(0, t + 0.026);
          }
        }
        c.next += c.period * rand(0.94, 1.08);
      }
    }
  };

  /** A distant rumble: lowpassed noise swelling and decaying over seconds. */
  private thunder(t: number) {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = this.noise(ctx, 4);
    src.playbackRate.value = 0.32;
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.setValueAtTime(220, t);
    lp.frequency.exponentialRampToValueAtTime(55, t + 2.8);
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.exponentialRampToValueAtTime(0.16 * this.weather.thunderstorm, t + rand(0.25, 0.7));
    env.gain.exponentialRampToValueAtTime(0.0001, t + rand(2.6, 4.2));
    src.connect(lp).connect(env);
    src.start(t);
    src.stop(t + 4.5);
    this.output(env, rand(-0.5, 0.5), 0.5, this.rainBus);
  }

  private bell(t: number) {
    const ctx = this.ctx!;
    const scale = Math.random() < this.day ? DAY_SCALE : NIGHT_SCALE;
    let f = scale[Math.floor(Math.random() * scale.length)];
    if (Math.random() < 0.3) f *= 0.5;
    const peak = rand(0.02, 0.038);
    const attack = Math.random() < 0.5 ? rand(0.01, 0.04) : rand(0.25, 0.7);
    const decay = rand(4, 7);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.exponentialRampToValueAtTime(peak, t + attack);
    env.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
    for (const [ratio, level] of [[1, 1], [2, 0.16], [3.01, 0.05]] as const) {
      const o = ctx.createOscillator();
      o.frequency.value = f * ratio;
      const g = ctx.createGain();
      g.gain.value = level;
      o.connect(g).connect(env);
      o.start(t);
      o.stop(t + attack + decay + 0.1);
    }
    this.output(env, rand(-0.6, 0.6), 0.9, this.bellBus);
  }

  private song(t: number) {
    const n = 2 + Math.floor(Math.random() * 6);
    const base = rand(2300, 4600);
    const pan = rand(-0.8, 0.8);
    const level = rand(0.004, 0.011) * this.day;
    const rising = Math.random() < 0.5;
    let at = t;
    for (let i = 0; i < n; i++) {
      const f = base * rand(0.92, 1.1);
      const dur = rand(0.05, 0.13);
      this.chirp(at, f, f * (rising ? rand(1.1, 1.35) : rand(0.75, 0.92)), dur, level, pan);
      at += dur + rand(0.04, 0.16);
    }
  }

  private chirp(t: number, f0: number, f1: number, dur: number, level: number, pan: number) {
    const ctx = this.ctx!;
    const o = ctx.createOscillator();
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(f1, t + dur);
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.exponentialRampToValueAtTime(Math.max(level, 0.0002), t + dur * 0.25);
    env.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(env);
    o.start(t);
    o.stop(t + dur + 0.05);
    this.output(env, pan, 0.6, this.eventBus);
  }
}
