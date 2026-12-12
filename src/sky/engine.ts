import * as THREE from "three";
import { WebGPURenderer } from "three/webgpu";
import { clockHours, computeAstro, guessLatitude, sunTimes, type Vec3 } from "./astro";
import { SUN_INTENSITY, skyRadiance, transmittance } from "./atmosphere";
import { Flock } from "./birds";
import { makeNoise2D, makeNoise3D } from "./noise";
import { GLSL, buildPassMaterials } from "./tsl";

export type Backend = "webgpu" | "webgl";

/** A render-pass material plus the uniforms the engine mutates each frame. */
export interface PassMaterial {
  material: THREE.Material;
  uniforms: Record<string, { value: any }>;
}

const DEG = Math.PI / 180;
const TAU = Math.PI * 2;
const DAY_MS = 864e5;

const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
const smooth = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const angleDelta = (from: number, to: number) => {
  let d = (to - from) % TAU;
  if (d > Math.PI) d -= TAU;
  if (d < -Math.PI) d += TAU;
  return d;
};
const hash1 = (n: number) => {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
};

export interface SkySnapshot {
  /** simulated clock time, 0..24 */
  hours: number;
  live: boolean;
  speed: number;
  sunrise: number;
  sunset: number;
  /** 0 at night, 1 in daylight */
  day: number;
}

type U<T> = { value: T };

export class SkyEngine {
  onFlock: (() => void) | null = null;

  private canvas: HTMLCanvasElement;
  private renderer: THREE.WebGLRenderer | WebGPURenderer;
  readonly backend: Backend;
  private quadScene = new THREE.Scene();
  private quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private quad: THREE.Mesh;
  private camera = new THREE.PerspectiveCamera(62, 1, 1, 6000);
  private birdScene = new THREE.Scene();
  private flock: Flock;

  private noise3D: THREE.Data3DTexture;
  private noise2D: THREE.DataTexture;
  private lutRT: THREE.WebGLRenderTarget;
  private curRT: THREE.WebGLRenderTarget;
  private histA: THREE.WebGLRenderTarget;
  private histB: THREE.WebGLRenderTarget;
  private lutMat: PassMaterial;
  private skyMat: PassMaterial;
  private taaMat: PassMaterial;
  private compMat: PassMaterial;

  // uniforms shared between passes
  private uCamRight: U<THREE.Vector3> = { value: new THREE.Vector3(1, 0, 0) };
  private uCamUp: U<THREE.Vector3> = { value: new THREE.Vector3(0, 1, 0) };
  private uCamFwd: U<THREE.Vector3> = { value: new THREE.Vector3(0, 0, -1) };
  private uTanFov: U<number> = { value: 0.6 };
  private uAspect: U<number> = { value: 1 };
  private uWaterTime: U<number> = { value: 0 };
  private uSunDir: U<THREE.Vector3> = { value: new THREE.Vector3(0, 1, 0) };
  private uMoonDir: U<THREE.Vector3> = { value: new THREE.Vector3(0, 1, 0) };
  private uTime: U<number> = { value: 0 };

  // time
  private sim = Date.now();
  private live = true;
  private speed = 1;
  private latitude = guessLatitude();
  private dayFactor = 1;
  private sunTimesCache = { rise: 6, set: 18, key: -1 };

  // camera
  private yawAuto = 0;
  private yawSet = false;
  private userYaw = 0;
  private userPitch = 0;
  private lookYaw = 0;
  private lookPitch = 0;
  private fov = 62;
  private fovTarget = 62;
  private dragging = false;
  private lastX = 0;
  private lastY = 0;
  private viewYaw = 0;
  private reducedMotion = false;

  // animation state
  private raf = 0;
  private last = 0;
  private elapsed = 0;
  private cloudTime = Math.random() * 4000;
  private wind = new THREE.Vector2(Math.random() * 500, Math.random() * 500);
  private windDir = Math.random() * TAU;
  private seed = Math.random() * 100;
  private frameIndex = 0;
  private exposure = 2;
  private exposureSet = false;
  private historyValid = false;
  private flockTimer = 5 + Math.random() * 5;
  private meteorTimer = 4 + Math.random() * 8;
  private meteor = { age: 0, life: 0, speed: 0, origin: new THREE.Vector3(), tangent: new THREE.Vector3() };

  // adaptive resolution
  private budget = 520_000;
  // the atmosphere lookup only depends on the sun's direction, so it is cached
  private lutValid = false;
  private lutSun = new THREE.Vector3(0, -1, 0);
  private perfTime = 0;
  private perfFrames = 0;
  private perfSkip = 40;

  private tmpA = new THREE.Vector3();
  private tmpB = new THREE.Vector3();
  private tmpC = new THREE.Vector3();
  private rot4 = new THREE.Matrix4();

  /** Try WebGPU (TSL) first, fall back to WebGL (GLSL). */
  static async create(canvas: HTMLCanvasElement): Promise<SkyEngine> {
    try {
      const renderer = new WebGPURenderer({ canvas, antialias: true });
      await renderer.init();
      return new SkyEngine(canvas, renderer, "webgpu");
    } catch {
      const renderer = new THREE.WebGLRenderer({
        canvas,
        antialias: true,
        alpha: false,
        depth: false,
        stencil: false,
        powerPreference: "high-performance",
      });
      return new SkyEngine(canvas, renderer, "webgl");
    }
  }

  constructor(canvas: HTMLCanvasElement, renderer: THREE.WebGLRenderer | WebGPURenderer, backend: Backend) {
    this.canvas = canvas;
    this.renderer = renderer;
    this.backend = backend;
    this.renderer.autoClear = false;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

    this.noise3D = makeNoise3D(64, 7);
    this.noise2D = makeNoise2D(256, 31);

    const rt = (w: number, h: number) =>
      new THREE.WebGLRenderTarget(w, h, {
        type: THREE.HalfFloatType,
        format: THREE.RGBAFormat,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        depthBuffer: false,
        stencilBuffer: false,
        generateMipmaps: false,
      });
    this.lutRT = rt(384, 192);
    this.lutRT.texture.wrapS = THREE.RepeatWrapping;
    this.curRT = rt(4, 4);
    this.histA = rt(4, 4);
    this.histB = rt(4, 4);

    const cam = {
      uCamRight: this.uCamRight,
      uCamUp: this.uCamUp,
      uCamFwd: this.uCamFwd,
      uTanFov: this.uTanFov,
      uAspect: this.uAspect,
      uWaterTime: this.uWaterTime,
    };

    const lutUniforms = { uSunDir: this.uSunDir };
    const skyUniforms = {
      ...cam,
      uNoise: { value: this.noise3D },
      uWeather: { value: this.noise2D },
      uSkyLUT: { value: this.lutRT.texture },
      uFrame: { value: 0 },
      uTime: this.uTime,
      uCoverage: { value: 0.5 },
      uCirrus: { value: 0.5 },
      uAurora: { value: 0 },
      uEvolve: { value: 0 },
      uWind: { value: this.wind },
      uSunDir: this.uSunDir,
      uMoonDir: this.uMoonDir,
      uLightDir: { value: new THREE.Vector3(0, 1, 0) },
      uLightColor: { value: new THREE.Vector3() },
      uLightHigh: { value: new THREE.Vector3() },
      uMoonLight: { value: new THREE.Vector3() },
      uAmbTop: { value: new THREE.Vector3() },
      uAmbBot: { value: new THREE.Vector3() },
      uNightGlow: { value: new THREE.Vector3() },
    };
    const taaUniforms = {
      ...cam,
      uCurrent: { value: this.curRT.texture },
      uHistory: { value: this.histA.texture },
      uPrevRight: { value: new THREE.Vector3(1, 0, 0) },
      uPrevUp: { value: new THREE.Vector3(0, 1, 0) },
      uPrevFwd: { value: new THREE.Vector3(0, 0, -1) },
      uPrevTanFov: { value: 0.6 },
      uBlend: { value: 1 },
      uTexel: { value: new THREE.Vector2() },
    };
    const compUniforms = {
      ...cam,
      uScene: { value: this.histB.texture },
      uWeather: { value: this.noise2D },
      uSunDir: this.uSunDir,
      uSunDisc: { value: new THREE.Vector3() },
      uMoonDir: this.uMoonDir,
      uMoonTint: { value: new THREE.Vector3() },
      uMoonRadius: { value: 1.45 * DEG },
      uMoonGlow: { value: 0 },
      uStarRot: { value: new THREE.Matrix3() },
      uStarAmt: { value: 0 },
      uExposure: { value: 2 },
      uPix: { value: 0.001 },
      uTime: this.uTime,
      uFade: { value: 0 },
      uMeteorPos: { value: new THREE.Vector3(0, 1, 0) },
      uMeteorDir: { value: new THREE.Vector3(1, 0, 0) },
      uMeteorI: { value: 0 },
    };

    if (backend === "webgpu") {
      const passes = buildPassMaterials();
      this.lutMat = { material: passes.lut.material, uniforms: Object.assign(passes.lut.uniforms, lutUniforms) };
      this.skyMat = { material: passes.sky.material, uniforms: Object.assign(passes.sky.uniforms, skyUniforms) };
      this.taaMat = { material: passes.taa.material, uniforms: Object.assign(passes.taa.uniforms, taaUniforms) };
      this.compMat = { material: passes.composite.material, uniforms: Object.assign(passes.composite.uniforms, compUniforms) };
    } else {
      const pass = (fragmentShader: string, uniforms: Record<string, THREE.IUniform>): PassMaterial => {
        const material = new THREE.ShaderMaterial({
          vertexShader: GLSL.fullscreenVert,
          fragmentShader,
          uniforms,
          depthTest: false,
          depthWrite: false,
        });
        return { material, uniforms };
      };
      this.lutMat = pass(GLSL.atmosphereFrag, lutUniforms);
      this.skyMat = pass(GLSL.skyFrag, skyUniforms);
      this.taaMat = pass(GLSL.taaFrag, taaUniforms);
      this.compMat = pass(GLSL.compositeFrag, compUniforms);
    }

    const tri = new THREE.BufferGeometry();
    tri.setAttribute("position", new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    this.quad = new THREE.Mesh(tri, this.skyMat.material);
    this.quad.frustumCulled = false;
    this.quadScene.add(this.quad);

    this.flock = new Flock(backend);
    this.camera.position.set(0, 1.7, 0);
    this.camera.rotation.order = "YXZ";
    this.birdScene.add(this.flock.group);

    canvas.addEventListener("pointerdown", this.onPointerDown);
    canvas.addEventListener("pointermove", this.onPointerMove);
    canvas.addEventListener("pointerup", this.onPointerUp);
    canvas.addEventListener("pointercancel", this.onPointerUp);
    canvas.addEventListener("wheel", this.onWheel, { passive: true });
    window.addEventListener("resize", this.resize);
    this.resize();
  }

  /* ---------------------------------------------------------------- public controls */

  start() {
    cancelAnimationFrame(this.raf);
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.frame);
  }

  dispose() {
    cancelAnimationFrame(this.raf);
    const c = this.canvas;
    c.removeEventListener("pointerdown", this.onPointerDown);
    c.removeEventListener("pointermove", this.onPointerMove);
    c.removeEventListener("pointerup", this.onPointerUp);
    c.removeEventListener("pointercancel", this.onPointerUp);
    c.removeEventListener("wheel", this.onWheel);
    window.removeEventListener("resize", this.resize);
    for (const t of [this.lutRT, this.curRT, this.histA, this.histB]) t.dispose();
    for (const m of [this.lutMat, this.skyMat, this.taaMat, this.compMat]) m.material.dispose();
    this.quad.geometry.dispose();
    this.noise3D.dispose();
    this.noise2D.dispose();
    this.flock.dispose();
    this.renderer.dispose();
  }

  /** Jump the simulated clock to a time of day; time then keeps flowing from there. */
  setHours(h: number) {
    const cur = clockHours(new Date(this.sim));
    this.sim += (clamp(h, 0, 23.9999) - cur) * 3.6e6;
    this.live = false;
  }

  goLive() {
    const now = Date.now();
    // come back by the shortest way round the clock rather than replaying whole days
    this.sim = now + ((((this.sim - now) % DAY_MS) + DAY_MS * 1.5) % DAY_MS) - DAY_MS / 2;
    this.live = true;
    this.speed = 1;
  }

  setSpeed(s: number) {
    this.speed = s;
    if (s !== 1) this.live = false;
  }

  getSnapshot(): SkySnapshot {
    const d = new Date(this.sim);
    const key = Math.floor(this.sim / 3.6e6);
    if (key !== this.sunTimesCache.key) {
      const t = sunTimes(d, this.latitude);
      this.sunTimesCache = { rise: t.rise, set: t.set, key };
    }
    return {
      hours: clockHours(d),
      live: this.live,
      speed: this.speed,
      sunrise: this.sunTimesCache.rise,
      sunset: this.sunTimesCache.set,
      day: this.dayFactor,
    };
  }

  /* ---------------------------------------------------------------- input */

  private onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    this.dragging = true;
    this.lastX = e.clientX;
    this.lastY = e.clientY;
    this.canvas.setPointerCapture(e.pointerId);
  };

  private onPointerMove = (e: PointerEvent) => {
    if (!this.dragging) return;
    const k = (2 * this.uTanFov.value) / Math.max(1, this.canvas.clientHeight);
    this.userYaw -= (e.clientX - this.lastX) * k;
    this.userPitch += (e.clientY - this.lastY) * k;
    this.userPitch = clamp(this.userPitch, -16 * DEG, 58 * DEG);
    this.lastX = e.clientX;
    this.lastY = e.clientY;
  };

  private onPointerUp = (e: PointerEvent) => {
    this.dragging = false;
    if (this.canvas.hasPointerCapture(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId);
  };

  private onWheel = (e: WheelEvent) => {
    this.fovTarget = clamp(this.fovTarget + e.deltaY * 0.02, 36, 82);
  };

  private resize = () => {
    const w = Math.max(1, this.canvas.clientWidth);
    const h = Math.max(1, this.canvas.clientHeight);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(w, h, false);
    const pr = this.renderer.getPixelRatio();
    const W = w * pr, H = h * pr;
    const s = Math.min(1, Math.sqrt(this.budget / (W * H)));
    const cw = Math.max(2, Math.round(W * s));
    const ch = Math.max(2, Math.round(H * s));
    this.curRT.setSize(cw, ch);
    this.histA.setSize(cw, ch);
    this.histB.setSize(cw, ch);
    this.taaMat.uniforms.uTexel.value.set(1 / cw, 1 / ch);
    this.historyValid = false;
    this.camera.aspect = w / h;
    this.uAspect.value = w / h;
  };

  /* ---------------------------------------------------------------- frame */

  private frame = (now: number) => {
    this.raf = requestAnimationFrame(this.frame);
    const raw = (now - this.last) / 1000;
    this.last = now;
    const dt = clamp(raw, 0.001, 0.1);
    this.update(dt);
    this.render();
    this.watchPerformance(raw);
  };

  private watchPerformance(raw: number) {
    if (this.perfSkip > 0) { this.perfSkip--; return; }
    if (raw > 0.25) return; // tab switch or a one-off hitch
    this.perfTime += raw;
    this.perfFrames++;
    if (this.perfFrames < 45) return;
    const avg = this.perfTime / this.perfFrames;
    this.perfTime = 0;
    this.perfFrames = 0;
    if (avg > 0.027 && this.budget > 90_000) {
      this.budget = Math.max(90_000, this.budget * 0.7);
      this.perfSkip = 30;
      this.resize();
    }
  }

  private update(dt: number) {
    this.elapsed += dt;

    // --- clock
    if (this.live) {
      const diff = Date.now() - this.sim;
      this.sim = Math.abs(diff) < 1500 ? Date.now() : this.sim + diff * (1 - Math.exp(-dt * 4));
    } else {
      this.sim += dt * 1000 * this.speed;
    }
    const lapse = 1 + 1.25 * Math.log10(Math.max(1, this.speed));
    this.cloudTime += dt * lapse;
    this.uTime.value = this.elapsed;
    this.uWaterTime.value = this.elapsed;

    // --- sun and moon
    const astro = computeAstro(new Date(this.sim), this.latitude);
    const sun = astro.sun, moon = astro.moon;
    this.uSunDir.value.set(sun[0], sun[1], sun[2]);
    this.uMoonDir.value.set(moon[0], moon[1], moon[2]);
    const sunAlt = Math.asin(clamp(sun[1], -1, 1));
    const moonAlt = Math.asin(clamp(moon[1], -1, 1));
    this.dayFactor = smooth(-7 * DEG, 5 * DEG, sunAlt);
    const night = smooth(-5 * DEG, -13 * DEG, sunAlt);
    const moonUp = smooth(-2 * DEG, 7 * DEG, moonAlt) * astro.illum;
    const moonK = smooth(-5 * DEG, -11 * DEG, sunAlt) * moonUp;

    // --- light
    const sk = this.skyMat.uniforms;
    // Below the horizon the sun is treated as sinking more slowly, so the afterglow lingers.
    const low = transmittance(sunAlt < 0 ? sunAlt * 0.6 : sunAlt, 5);
    const high = transmittance(sunAlt < 0 ? sunAlt * 0.5 : sunAlt, 12);
    const ground = transmittance(sunAlt, 0.3);
    const moonLight: Vec3 = [0.5 * 0.55 * moonK, 0.66 * 0.55 * moonK, 0.55 * moonK];
    sk.uLightHigh.value.set(high[0], high[1], high[2]).multiplyScalar(SUN_INTENSITY);
    sk.uMoonLight.value.set(moonLight[0], moonLight[1], moonLight[2]);
    if (sunAlt > -5 * DEG) {
      sk.uLightDir.value.copy(this.uSunDir.value);
      sk.uLightColor.value.set(low[0], low[1], low[2]).multiplyScalar(SUN_INTENSITY);
    } else {
      sk.uLightDir.value.copy(this.uMoonDir.value);
      sk.uLightColor.value.copy(sk.uMoonLight.value);
    }

    const glowK = 0.5 + 1.3 * moonUp;
    const glow: Vec3 = [0.0075 * glowK, 0.015 * glowK, 0.036 * glowK];
    sk.uNightGlow.value.set(glow[0], glow[1], glow[2]);

    // ambient light: an average of the sky overhead
    const az = Math.atan2(sun[0], -sun[2]);
    const amb: Vec3 = [0, 0, 0];
    const add = (d: Vec3, w: number) => {
      const c = skyRadiance(d, sun);
      amb[0] += c[0] * w; amb[1] += c[1] * w; amb[2] += c[2] * w;
    };
    add([0, 1, 0], 0.3);
    const ce = Math.cos(32 * DEG), se = Math.sin(32 * DEG);
    for (let i = 0; i < 4; i++) {
      const a = az + Math.PI / 4 + (i * Math.PI) / 2;
      add([Math.sin(a) * ce, se, -Math.cos(a) * ce], 0.175);
    }
    const lc = sk.uLightColor.value as THREE.Vector3;
    const bounce = Math.max(sk.uLightDir.value.y, 0) * 0.012;
    sk.uAmbTop.value.set(amb[0] + glow[0] * 0.6, amb[1] + glow[1] * 0.6, amb[2] + glow[2] * 0.6);
    sk.uAmbBot.value.set(
      amb[0] * 0.42 + glow[0] * 0.35 + lc.x * bounce,
      amb[1] * 0.42 + glow[1] * 0.35 + lc.y * bounce,
      amb[2] * 0.42 + glow[2] * 0.35 + lc.z * bounce,
    );

    // exposure follows the overall brightness of the sky, but lets night stay dark
    const lum = 0.2126 * (amb[0] + glow[0]) + 0.7152 * (amb[1] + glow[1]) + 0.0722 * (amb[2] + glow[2]);
    const targetExposure = clamp(0.41 / Math.pow(Math.max(lum, 1e-4), 0.52), 0.75, 8);
    this.exposure = this.exposureSet ? this.exposure + (targetExposure - this.exposure) * (1 - Math.exp(-dt * 3)) : targetExposure;
    this.exposureSet = true;

    const cu = this.compMat.uniforms;
    cu.uExposure.value = this.exposure;
    cu.uSunDisc.value.set(ground[0], ground[1], ground[2]).multiplyScalar(80);
    const moonLevel = (0.5 + 0.55 * night) / this.exposure;
    const moonRed = smooth(12 * DEG, 0, moonAlt);
    cu.uMoonTint.value.set(1.0, 0.96 - 0.22 * moonRed, 0.88 - 0.5 * moonRed).multiplyScalar(moonLevel);
    cu.uMoonGlow.value = astro.illum * (0.25 + 0.75 * night);
    cu.uStarAmt.value = smooth(-3 * DEG, -13 * DEG, sunAlt) * 0.2 * (1 - 0.45 * moonUp);
    cu.uFade.value = this.reducedMotion ? 1 : smooth(0.15, 2.6, this.elapsed);

    // the star field turns about the celestial pole once per sidereal day
    const lat = this.latitude * DEG;
    this.tmpA.set(0, Math.sin(lat), -Math.cos(lat));
    this.rot4.makeRotationAxis(this.tmpA, -(((this.sim / 86164090.5) % 1) * TAU));
    (cu.uStarRot.value as THREE.Matrix3).setFromMatrix4(this.rot4);

    // --- weather
    const ct = this.cloudTime;
    sk.uCoverage.value = 0.48 + 0.05 * Math.sin(ct * 0.0031 + this.seed) + 0.03 * Math.sin(ct * 0.0113 + this.seed * 2.7);
    sk.uCirrus.value = 0.5 + 0.3 * Math.sin(ct * 0.0023 + this.seed * 5.1);
    sk.uEvolve.value = ct * 0.0011;
    sk.uFrame.value = this.frameIndex % 1024;
    const windSpeed = 0.017 * dt * lapse;
    this.wind.x += Math.cos(this.windDir) * windSpeed;
    this.wind.y += Math.sin(this.windDir) * windSpeed;

    // auroras come on some nights and not others
    const nightIndex = Math.floor((this.sim - DAY_MS / 2) / DAY_MS);
    const auroraNight = hash1(nightIndex) > 0.4 ? 1 : 0;
    const breathe = 0.6 + 0.4 * Math.sin(this.elapsed * 0.045 + this.seed);
    sk.uAurora.value = smooth(-9 * DEG, -15 * DEG, sunAlt) * auroraNight * breathe;

    // --- camera: turn toward whichever light is in the sky
    let target: number | null = null;
    if (sunAlt > -6 * DEG) target = az;
    else if (moonAlt > 3 * DEG && astro.illum > 0.06) target = Math.atan2(moon[0], -moon[2]);
    if (target !== null) {
      target += 0.2;
      if (!this.yawSet) { this.yawAuto = target; this.yawSet = true; }
      else this.yawAuto += angleDelta(this.yawAuto, target) * (1 - Math.exp(-dt * 0.7));
    }
    const ease = 1 - Math.exp(-dt * 9);
    this.lookYaw += (this.userYaw - this.lookYaw) * ease;
    this.lookPitch += (this.userPitch - this.lookPitch) * ease;
    this.fov += (this.fovTarget - this.fov) * ease;

    const sway = this.reducedMotion ? 0 : 1;
    const yaw = this.yawAuto + this.lookYaw + Math.sin(this.elapsed * 0.05) * 0.012 * sway;
    const pitch = (22 + 5 * night) * DEG + this.lookPitch + Math.sin(this.elapsed * 0.037 + 1) * 0.006 * sway;
    this.viewYaw = yaw;
    const portrait = this.camera.aspect < 1 ? 1.18 : 1;
    this.camera.fov = clamp(this.fov * portrait, 30, 95);
    this.camera.rotation.set(pitch, -yaw, 0);
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
    this.camera.matrixWorld.extractBasis(this.tmpA, this.tmpB, this.tmpC);
    this.uCamRight.value.copy(this.tmpA);
    this.uCamUp.value.copy(this.tmpB);
    this.uCamFwd.value.copy(this.tmpC).negate();
    this.uTanFov.value = Math.tan((this.camera.fov * DEG) / 2);
    cu.uPix.value = (2 * this.uTanFov.value) / this.renderer.domElement.height;

    this.updateMeteor(dt, night);

    // --- birds keep daylight hours
    this.flock.setVisibility(smooth(-7 * DEG, -2 * DEG, sunAlt));
    this.flock.update(dt);
    if (!this.flock.active) {
      this.flockTimer -= dt;
      if (this.flockTimer <= 0) {
        this.flockTimer = 26 + Math.random() * 50;
        if (sunAlt > -4 * DEG) {
          const hfov = 2 * Math.atan(this.uTanFov.value * this.camera.aspect);
          this.flock.spawn(this.viewYaw, hfov);
          this.onFlock?.();
        }
      }
    }
  }

  private updateMeteor(dt: number, night: number) {
    const m = this.meteor;
    const cu = this.compMat.uniforms;
    if (m.age < m.life) {
      m.age += dt;
      const a = m.speed * m.age;
      (cu.uMeteorPos.value as THREE.Vector3)
        .copy(m.origin).multiplyScalar(Math.cos(a)).addScaledVector(m.tangent, Math.sin(a));
      (cu.uMeteorDir.value as THREE.Vector3)
        .copy(m.origin).multiplyScalar(-Math.sin(a)).addScaledVector(m.tangent, Math.cos(a));
      cu.uMeteorI.value = Math.sqrt(Math.max(0, Math.sin((Math.PI * m.age) / m.life))) * night * 0.42;
      return;
    }
    cu.uMeteorI.value = 0;
    this.meteorTimer -= dt;
    if (this.meteorTimer > 0) return;
    this.meteorTimer = 25 + Math.random() * 45;
    if (night < 0.75) return;

    const t = this.uTanFov.value;
    m.origin
      .copy(this.uCamFwd.value)
      .addScaledVector(this.uCamRight.value, (Math.random() * 2 - 1) * 0.75 * t * this.camera.aspect)
      .addScaledVector(this.uCamUp.value, (Math.random() * 1.1 - 0.15) * t)
      .normalize();
    if (m.origin.y < 0.2) return;
    // fall roughly earthward, at a slant
    this.tmpA.set(Math.random() * 2 - 1, -0.6 - Math.random(), Math.random() * 2 - 1);
    m.tangent.copy(this.tmpA).addScaledVector(m.origin, -this.tmpA.dot(m.origin)).normalize();
    m.speed = 0.22 + Math.random() * 0.18;
    m.life = 0.5 + Math.random() * 0.4;
    m.age = 0;
  }

  private render() {
    const r = this.renderer;
    this.frameIndex++;

    // 1. atmosphere lookup, only when the sun has moved
    if (!this.lutValid || this.uSunDir.value.angleTo(this.lutSun) > 0.0015) {
      this.quad.material = this.lutMat.material;
      r.setRenderTarget(this.lutRT);
      r.render(this.quadScene, this.quadCam);
      this.lutSun.copy(this.uSunDir.value);
      this.lutValid = true;
    }

    // 2. sky and clouds, reduced resolution
    this.quad.material = this.skyMat.material;
    r.setRenderTarget(this.curRT);
    r.render(this.quadScene, this.quadCam);

    // 3. accumulate over time
    const tu = this.taaMat.uniforms;
    tu.uCurrent.value = this.curRT.texture;
    tu.uHistory.value = this.histA.texture;
    tu.uBlend.value = this.historyValid ? 0.11 : 1;
    this.quad.material = this.taaMat.material;
    r.setRenderTarget(this.histB);
    r.render(this.quadScene, this.quadCam);
    this.historyValid = true;
    tu.uPrevRight.value.copy(this.uCamRight.value);
    tu.uPrevUp.value.copy(this.uCamUp.value);
    tu.uPrevFwd.value.copy(this.uCamFwd.value);
    tu.uPrevTanFov.value = this.uTanFov.value;

    // 4. composite to screen
    this.compMat.uniforms.uScene.value = this.histB.texture;
    this.quad.material = this.compMat.material;
    r.setRenderTarget(null);
    r.render(this.quadScene, this.quadCam);

    // 5. birds
    if (this.flock.active) r.render(this.birdScene, this.camera);

    const swap = this.histA;
    this.histA = this.histB;
    this.histB = swap;
  }
}
