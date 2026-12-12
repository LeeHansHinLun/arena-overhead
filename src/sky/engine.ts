import * as THREE from "three";
import { WebGPURenderer } from "three/webgpu";
import { clockHours, computeAstro, guessLatitude, sunTimes, type Vec3 } from "./astro";
import { SUN_INTENSITY, skyRadiance, transmittance } from "./atmosphere";
import { Flock } from "./birds";
import { makeNoise2D, makeNoise3D } from "./noise";
import { GLSL, buildPassMaterials } from "./tsl";
import { DEFAULT_SCENE_WEATHER, type Place, type SceneWeather } from "./weather";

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
  /** simulated clock time at the place, 0..24 */
  hours: number;
  live: boolean;
  speed: number;
  sunrise: number;
  sunset: number;
  /** 0 at night, 1 in daylight */
  day: number;
  backend: Backend;
  /** vertical field of view in degrees; smaller is more zoomed in */
  fov: number;
  weather: SceneWeather;
  place: Place | null;
}

/** Zoom limits: 6 degrees lets you pick out cloud detail, birds and the moon's face. */
export const FOV_MIN = 6;
export const FOV_MAX = 90;
export const FOV_DEFAULT = 62;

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
  private uWaterRough: U<number> = { value: 0.3 };
  private uSunDir: U<THREE.Vector3> = { value: new THREE.Vector3(0, 1, 0) };
  private uMoonDir: U<THREE.Vector3> = { value: new THREE.Vector3(0, 1, 0) };
  private uTime: U<number> = { value: 0 };

  // time
  private sim = Date.now();
  private live = true;
  private speed = 1;
  private latitude = guessLatitude();
  private longitude: number | null = null;
  private place: Place | null = null;
  private placeOffsetMin: number | null = null;
  private placeStdOffsetMin: number | null = null;
  private placeOffsetKey = -1;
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
  private pointers = new Map<number, { x: number; y: number }>();
  private pinchDist = 0;
  private viewYaw = 0;
  private reducedMotion = false;

  // animation state
  private raf = 0;
  private last = 0;
  private elapsed = 0;
  private cloudTime = Math.random() * 4000;
  private seed = Math.random() * 100;
  /** live scene weather, eased toward the target so changes never pop */
  private weather: SceneWeather = { ...DEFAULT_SCENE_WEATHER };
  private weatherTarget: SceneWeather = { ...DEFAULT_SCENE_WEATHER };
  private weatherSnapped = false;
  private wallElapsed = 0;
  private windLow = new THREE.Vector2(Math.random() * 500, Math.random() * 500);
  private windMid = new THREE.Vector2(Math.random() * 500, Math.random() * 500);
  private windHigh = new THREE.Vector2(Math.random() * 500, Math.random() * 500);
  private lightningTimer = 6;
  private meteorForced = false;
  private lightning = 0;
  private lightningDecay = 0;
  private frameIndex = 0;
  private exposure = 2;
  private exposureSet = false;
  private historyValid = false;
  private flockTimer = 5 + Math.random() * 5;
  private meteorTimer = 4 + Math.random() * 8;
  private meteor = {
    age: 0, life: 0, speed: 0, totalAngle: 0, trail: 0.14,
    origin: new THREE.Vector3(), tangent: new THREE.Vector3(),
  };

  // adaptive resolution
  private budgetCap = 520_000;
  private budgetFov = FOV_DEFAULT;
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

  /**
   * WebGPU (GLSL transpiled to TSL) is primary; WebGL (the same GLSL in
   * ShaderMaterials) is the fallback if WebGPU is unavailable or anything in
   * the WebGPU setup throws. ?backend=webgl|webgpu forces a path for testing.
   */
  static async create(canvas: HTMLCanvasElement): Promise<SkyEngine> {
    const forced = new URLSearchParams(window.location.search).get("backend");
    if (forced !== "webgl") {
      try {
        const renderer = new WebGPURenderer({ canvas, antialias: true });
        await renderer.init();
        // WebGPURenderer silently substitutes a WebGL2 backend when no
        // WebGPU adapter exists; that is not the WebGPU path, so fall back
        // to the plain GLSL renderer instead (forced mode keeps it, which
        // lets tests exercise the transpiled TSL materials anywhere).
        const isWebGPU = (renderer as unknown as { backend?: { isWebGPUBackend?: boolean } })
          .backend?.isWebGPUBackend === true;
        if (!isWebGPU && forced !== "webgpu") {
          renderer.dispose();
          throw new Error("WebGPU adapter unavailable");
        }
        return new SkyEngine(canvas, renderer, "webgpu");
      } catch (err) {
        if (forced === "webgpu") throw err;
        console.info("Overhead: WebGPU unavailable, falling back to WebGL.", err);
      }
    }
    {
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
    if (backend === "webgpu") {
      // the composite pass does its own tonemapping/gamma in GLSL; stop the
      // node renderer applying a second output transform on top
      (this.renderer as WebGPURenderer).outputColorSpace = THREE.LinearSRGBColorSpace;
      (this.renderer as WebGPURenderer).toneMapping = THREE.NoToneMapping;
    }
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
      uWaterRough: this.uWaterRough,
    };

    const lutUniforms = { uSunDir: this.uSunDir };
    const skyUniforms = {
      ...cam,
      uNoise: { value: this.noise3D },
      uWeather: { value: this.noise2D },
      uSkyLUT: { value: this.lutRT.texture },
      uFrame: { value: 0 },
      uTime: this.uTime,
      uCoverageLow: { value: 0.42 },
      uCoverageMid: { value: 0.25 },
      uCoverageHigh: { value: 0.35 },
      uAurora: { value: 0 },
      uEvolve: { value: 0 },
      uWindLow: { value: this.windLow },
      uWindMid: { value: this.windMid },
      uWindHigh: { value: this.windHigh },
      uWindDirLow: { value: new THREE.Vector2(1, 0) },
      uWindDirMid: { value: new THREE.Vector2(1, 0) },
      uWindDirHigh: { value: new THREE.Vector2(1, 0) },
      uWindSpeed: { value: 14 },
      uCloudDark: { value: 0 },
      uStorm: { value: 0 },
      uFog: { value: 0 },
      uHaze: { value: 0.25 },
      uLightning: { value: 0 },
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
      uMeteorTrail: { value: 0.14 },
      uRain: { value: 0 },
      uSnow: { value: 0 },
      uPrecipSlant: { value: 0 },
      uPrecipColor: { value: new THREE.Vector3(0.4, 0.45, 0.55) },
      uFog: { value: 0 },
      uLightning: { value: 0 },
    };

    if (backend === "webgpu") {
      // GLSL -> TSL via the transpiler addon; uniforms must be wired in before
      // transpilation so the TSL reference nodes capture these exact objects.
      const passes = buildPassMaterials({
        lut: lutUniforms,
        sky: skyUniforms,
        taa: taaUniforms,
        composite: compUniforms,
      });
      this.lutMat = { material: passes.lut.material, uniforms: passes.lut.uniforms };
      this.skyMat = { material: passes.sky.material, uniforms: passes.sky.uniforms };
      this.taaMat = { material: passes.taa.material, uniforms: passes.taa.uniforms };
      this.compMat = { material: passes.composite.material, uniforms: passes.composite.uniforms };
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
    canvas.addEventListener("dblclick", this.onDoubleClick);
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
    c.removeEventListener("dblclick", this.onDoubleClick);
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
    const cur = clockHours(this.placeDate());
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

  /** Feed real (or overridden) weather into the scene; it eases in over a few seconds. */
  setWeather(w: SceneWeather, place?: Place) {
    this.weatherTarget = { ...w };
    if (!this.weatherSnapped) {
      // first real reading lands immediately; later changes ease in
      this.weather = { ...w };
      this.weatherSnapped = true;
    }
    if (place) this.setPlace(place);
  }

  /** The representative city for the user's time zone: sets latitude, longitude and clock. */
  setPlace(place: Place) {
    this.place = place;
    this.latitude = clamp(place.latitude, -89, 89);
    this.longitude = place.longitude;
    this.placeOffsetKey = -1;
    this.sunTimesCache.key = -1;
    this.lutValid = false;
  }

  getWeather(): SceneWeather {
    return this.weather;
  }

  /** Multiply the field of view (below 1 zooms in), clamped to the zoom limits. */
  zoomBy(factor: number) {
    this.fovTarget = clamp(this.fovTarget * factor, FOV_MIN, FOV_MAX);
  }

  setFov(fov: number) {
    this.fovTarget = clamp(fov, FOV_MIN, FOV_MAX);
  }

  /** Ask for a meteor on the next frame (used by tests; harmless in the app). */
  triggerMeteor() {
    this.meteorTimer = 0;
    this.meteorForced = true;
  }

  /* ---------------------------------------------------------- place clock */

  /** UTC offset (minutes east) of a zone at an instant, via Intl. */
  private zoneOffsetMin(tz: string, atMs: number): number {
    try {
      const parts = new Intl.DateTimeFormat("en-US", {
        timeZone: tz,
        hourCycle: "h23",
        year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", second: "2-digit",
      }).formatToParts(new Date(atMs));
      const get = (t: string) => Number(parts.find((x) => x.type === t)?.value ?? 0);
      const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour") % 24, get("minute"), get("second"));
      return Math.round((asUtc - atMs) / 60000);
    } catch {
      return -new Date(atMs).getTimezoneOffset();
    }
  }

  private refreshPlaceOffset() {
    const key = Math.floor(this.sim / 3.6e6);
    if (key === this.placeOffsetKey) return;
    this.placeOffsetKey = key;
    if (!this.place) {
      this.placeOffsetMin = null;
      this.placeStdOffsetMin = null;
      return;
    }
    const tz = this.place.timezone;
    this.placeOffsetMin = this.zoneOffsetMin(tz, this.sim);
    const year = new Date(this.sim).getUTCFullYear();
    const jan = this.zoneOffsetMin(tz, Date.UTC(year, 0, 15));
    const jul = this.zoneOffsetMin(tz, Date.UTC(year, 6, 15));
    this.placeStdOffsetMin = Math.min(jan, jul);
  }

  /** A Date whose device-local fields read as the place's local time. */
  private placeDate(): Date {
    this.refreshPlaceOffset();
    if (this.placeOffsetMin === null) return new Date(this.sim);
    const deviceOffsetEastMin = -new Date(this.sim).getTimezoneOffset();
    return new Date(this.sim + (this.placeOffsetMin - deviceOffsetEastMin) * 60000);
  }

  private astroOptions() {
    this.refreshPlaceOffset();
    if (this.placeOffsetMin === null || this.placeStdOffsetMin === null || this.longitude === null) return {};
    return {
      dstHours: (this.placeOffsetMin - this.placeStdOffsetMin) / 60,
      solarCorrectionHours: this.longitude / 15 - this.placeStdOffsetMin / 60,
    };
  }

  getSnapshot(): SkySnapshot {
    const d = this.placeDate();
    const key = Math.floor(this.sim / 3.6e6);
    if (key !== this.sunTimesCache.key) {
      const t = sunTimes(d, this.latitude, this.astroOptions());
      this.sunTimesCache = { rise: t.rise, set: t.set, key };
    }
    return {
      hours: clockHours(d),
      live: this.live,
      speed: this.speed,
      sunrise: this.weatherTarget.sunriseHours ?? this.sunTimesCache.rise,
      sunset: this.weatherTarget.sunsetHours ?? this.sunTimesCache.set,
      day: this.dayFactor,
      backend: this.backend,
      fov: this.fov,
      weather: this.weather,
      place: this.place,
    };
  }

  /* ---------------------------------------------------------------- input */

  private onPointerDown = (e: PointerEvent) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    this.canvas.setPointerCapture(e.pointerId);
    if (this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()];
      this.pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
      this.dragging = false;
    } else {
      this.dragging = true;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
    }
  };

  private onPointerMove = (e: PointerEvent) => {
    const tracked = this.pointers.get(e.pointerId);
    if (tracked) {
      tracked.x = e.clientX;
      tracked.y = e.clientY;
    }
    if (this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      if (this.pinchDist > 0 && dist > 0) this.zoomBy(this.pinchDist / dist);
      this.pinchDist = dist;
      return;
    }
    if (!this.dragging) return;
    const k = (2 * this.uTanFov.value) / Math.max(1, this.canvas.clientHeight);
    this.userYaw -= (e.clientX - this.lastX) * k;
    this.userPitch += (e.clientY - this.lastY) * k;
    this.userPitch = clamp(this.userPitch, -16 * DEG, 58 * DEG);
    this.lastX = e.clientX;
    this.lastY = e.clientY;
  };

  private onPointerUp = (e: PointerEvent) => {
    this.pointers.delete(e.pointerId);
    if (this.pointers.size < 2) this.pinchDist = 0;
    if (this.pointers.size === 1) {
      const [only] = [...this.pointers.values()];
      this.dragging = true;
      this.lastX = only.x;
      this.lastY = only.y;
    } else if (this.pointers.size === 0) {
      this.dragging = false;
    }
    if (this.canvas.hasPointerCapture(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId);
  };

  private onWheel = (e: WheelEvent) => {
    // multiplicative, so zooming feels the same at 6 degrees as at 60
    const delta = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY;
    this.zoomBy(Math.exp(clamp(delta, -240, 240) * 0.0016));
  };

  private onDoubleClick = () => {
    this.setFov(this.fovTarget > 20 ? 14 : FOV_DEFAULT);
  };

  private resize = () => {
    const w = Math.max(1, this.canvas.clientWidth);
    const h = Math.max(1, this.canvas.clientHeight);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(w, h, false);
    const pr = this.renderer.getPixelRatio();
    const W = w * pr, H = h * pr;
    // zoomed in, spend more pixels so small details stay crisp
    const zoomBoost = clamp(Math.pow(FOV_DEFAULT / Math.max(this.fov, FOV_MIN), 0.65), 1, 4.2);
    const budget = Math.min(this.budgetCap * zoomBoost, 2_600_000);
    const s = Math.min(1, Math.sqrt(budget / (W * H)));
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
    this.wallElapsed += Math.min(raw, 1);
    this.update(dt, Math.min(raw, 0.5));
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
    if (avg > 0.027 && this.budgetCap > 90_000) {
      this.budgetCap = Math.max(90_000, this.budgetCap * 0.7);
      this.perfSkip = 30;
      this.resize();
    }
  }

  private update(dt: number, wallDt = dt) {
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
    const astro = computeAstro(this.placeDate(), this.latitude, this.astroOptions());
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

    // a cloud deck dims and greys the light; precipitation darkens it further
    const wNow = this.weather;
    const deck = clamp(wNow.cloudLow * 0.75 + wNow.cloudMid * 0.4 + wNow.cloudHigh * 0.18, 0, 1);
    const dim = 1 - deck * 0.55 - clamp(wNow.rainMmH / 12, 0, 0.25);
    sk.uLightColor.value.multiplyScalar(dim);
    sk.uLightHigh.value.multiplyScalar(1 - deck * 0.35);
    const ambGrey = (sk.uAmbTop.value.x + sk.uAmbTop.value.y + sk.uAmbTop.value.z) / 3;
    sk.uAmbTop.value.lerp(this.tmpA.set(ambGrey, ambGrey, ambGrey), deck * 0.45);
    sk.uAmbBot.value.multiplyScalar(1 - deck * 0.3);

    // exposure follows the overall brightness of the sky, but lets night stay dark
    const lum = 0.2126 * (amb[0] + glow[0]) + 0.7152 * (amb[1] + glow[1]) + 0.0722 * (amb[2] + glow[2]);
    const targetExposure = clamp((0.41 / Math.pow(Math.max(lum, 1e-4), 0.52)) * (1 + deck * 0.3), 0.75, 8);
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
    cu.uFade.value = this.reducedMotion ? 1 : smooth(0.15, 2.6, this.wallElapsed);

    // the star field turns about the celestial pole once per sidereal day
    const lat = this.latitude * DEG;
    this.tmpA.set(0, Math.sin(lat), -Math.cos(lat));
    this.rot4.makeRotationAxis(this.tmpA, -(((this.sim / 86164090.5) % 1) * TAU));
    (cu.uStarRot.value as THREE.Matrix3).setFromMatrix4(this.rot4);

    // --- weather: ease toward the target, then drive every layer from it
    this.easeWeather(wallDt);
    const w = this.weather;
    const ct = this.cloudTime;
    sk.uCoverageLow.value = w.cloudLow;
    sk.uCoverageMid.value = w.cloudMid;
    sk.uCoverageHigh.value = w.cloudHigh;
    sk.uEvolve.value = ct * 0.0011 * (0.6 + clamp(w.cape / 1500, 0, 1.6));
    sk.uFrame.value = this.frameIndex % 1024;
    sk.uWindSpeed.value = w.windKmh;
    sk.uCloudDark.value = clamp(
      deck * 0.45 + clamp(w.rainMmH / 9, 0, 0.55) + clamp(w.snowCmH / 4, 0, 0.3) + w.thunderstorm * 0.35,
      0, 1,
    );
    sk.uStorm.value = clamp(w.thunderstorm * 0.8 + clamp(w.cape / 2600, 0, 0.6), 0, 1);
    sk.uFog.value = w.fog;
    sk.uHaze.value = w.haze;

    // Wind shear: each layer advects at its own speed and veered direction.
    // Meteorological direction is where wind comes FROM; scene x=east, z=south,
    // so the toward-vector is (-sin(from), +cos(from)).
    const gust = 1 + clamp((w.windGustKmh - w.windKmh) / 60, 0, 0.7) *
      (0.5 + 0.5 * Math.sin(this.elapsed * 0.35 + Math.sin(this.elapsed * 0.11) * 2.1));
    const advect = (offset: THREE.Vector2, dirUniform: { value: THREE.Vector2 }, kmh: number, fromDeg: number, scale: number) => {
      const from = fromDeg * DEG;
      const tx = -Math.sin(from);
      const tz = Math.cos(from);
      dirUniform.value.set(tx, tz);
      // km/h -> cloud-shell units/s, exaggerated so motion reads at a glance
      const speed = kmh * 0.00085 * scale * gust * lapse;
      offset.x += tx * speed * dt;
      offset.y += tz * speed * dt;
    };
    advect(this.windLow, sk.uWindDirLow, w.windKmh, w.windDirDeg, 1);
    advect(this.windMid, sk.uWindDirMid, w.windMidKmh, w.windMidDirDeg, 0.82);
    advect(this.windHigh, sk.uWindDirHigh, w.windHighKmh, w.windHighDirDeg, 0.62);
    this.uWaterRough.value = clamp(w.windKmh / 55 + w.rainMmH / 30, 0.04, 1);

    // lightning: irregular double-flashes while a thunderstorm is overhead
    this.updateLightning(dt);
    sk.uLightning.value = this.lightning;
    cu.uLightning.value = this.lightning;

    // precipitation for the composite pass
    cu.uRain.value = clamp(Math.sqrt(w.rainMmH / 8), 0, 1);
    cu.uSnow.value = clamp(Math.sqrt(w.snowCmH / 2.5), 0, 1);
    cu.uFog.value = w.fog;
    const towardAz = Math.atan2(-Math.sin(w.windDirDeg * DEG), -Math.cos(w.windDirDeg * DEG));
    cu.uPrecipSlant.value = clamp(Math.sin(angleDelta(this.viewYaw, towardAz)), -1, 1) *
      clamp(w.windKmh / 70, 0.04, 0.55);
    const precipLevel = (0.05 + 0.5 * this.dayFactor) * (1 - deck * 0.35);
    cu.uPrecipColor.value.set(precipLevel * 0.82, precipLevel * 0.9, precipLevel * 1.05);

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
    this.camera.fov = clamp(this.fov * portrait, FOV_MIN, 98);
    if (Math.abs(this.fov - this.budgetFov) / this.budgetFov > 0.25) {
      this.budgetFov = this.fov;
      this.resize();
    }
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

    // --- birds keep daylight hours, and stay home in foul weather
    const birdWeather = clamp(1 - w.rainMmH / 2 - w.snowCmH - w.fog * 0.8 - clamp((w.windKmh - 38) / 30, 0, 1), 0, 1);
    this.flock.setVisibility(smooth(-7 * DEG, -2 * DEG, sunAlt) * birdWeather);
    this.flock.update(dt);
    if (!this.flock.active) {
      this.flockTimer -= dt;
      if (this.flockTimer <= 0) {
        this.flockTimer = 26 + Math.random() * 50;
        if (sunAlt > -4 * DEG && birdWeather > 0.35) {
          const hfov = 2 * Math.atan(this.uTanFov.value * this.camera.aspect);
          this.flock.spawn(this.viewYaw, hfov);
          this.onFlock?.();
        }
      }
    }
  }

  /** Ease every numeric weather field toward its target; directions take the short way. */
  private easeWeather(dt: number) {
    const k = 1 - Math.exp(-dt * 0.55);
    const cur = this.weather as unknown as Record<string, number>;
    const tgt = this.weatherTarget as unknown as Record<string, number>;
    for (const key of Object.keys(tgt)) {
      const a = cur[key];
      const b = tgt[key];
      if (typeof a !== "number" || typeof b !== "number") continue;
      if (key.endsWith("DirDeg")) {
        let d = ((b - a) % 360 + 540) % 360 - 180;
        cur[key] = a + d * k;
      } else {
        cur[key] = a + (b - a) * k;
      }
    }
    this.weather.weatherCode = this.weatherTarget.weatherCode;
    this.weather.isDay = this.weatherTarget.isDay;
    this.weather.sunriseHours = this.weatherTarget.sunriseHours;
    this.weather.sunsetHours = this.weatherTarget.sunsetHours;
  }

  private updateLightning(dt: number) {
    const storm = this.weather.thunderstorm;
    if (this.lightningDecay > 0) {
      this.lightningDecay -= dt;
      this.lightning = Math.max(0, this.lightning - dt * 7);
      // restrike: most flashes flicker two or three times
      if (this.lightningDecay <= 0 && Math.random() < 0.45) {
        this.lightning = 0.5 + Math.random() * 0.8;
        this.lightningDecay = 0.05 + Math.random() * 0.12;
      }
      return;
    }
    this.lightning = 0;
    if (storm < 0.15) return;
    this.lightningTimer -= dt * storm;
    if (this.lightningTimer <= 0) {
      this.lightningTimer = 2.5 + Math.random() * 9;
      this.lightning = 0.7 + Math.random() * 0.9;
      this.lightningDecay = 0.06 + Math.random() * 0.16;
    }
  }

  /**
   * Meteors enter from off-screen and leave off-screen: the whole trajectory
   * is planned in camera space from a point beyond one edge (plus the trail
   * length, so even the tail starts invisible) to a point beyond the opposite
   * edge, then converted to a great-circle path on the sky. Brightness ramps
   * only during the off-screen margins, so on screen it simply streaks past.
   */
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
      cu.uMeteorTrail.value = m.trail;
      const margin = clamp((m.trail * 1.6) / Math.max(m.totalAngle, 0.01), 0.04, 0.3);
      const f = m.age / m.life;
      const envelope = smooth(0, margin, f) * (1 - smooth(1 - margin, 1, f));
      const cloudDim = 1 - clamp(this.weather.cloudLow + this.weather.cloudMid * 0.6, 0, 0.92);
      cu.uMeteorI.value = envelope * night * cloudDim * 0.5;
      return;
    }
    cu.uMeteorI.value = 0;
    this.meteorTimer -= dt;
    if (this.meteorTimer > 0) return;
    this.meteorTimer = 14 + Math.random() * 34;
    const forced = this.meteorForced;
    this.meteorForced = false;
    if (!forced && (night < 0.7 || this.weather.cloudLow > 0.85 || this.weather.fog > 0.5)) return;

    // camera-space half-extents of the frustum (tangent-plane coordinates)
    const halfH = this.uTanFov.value;
    const halfW = halfH * this.camera.aspect;
    m.trail = 0.1 + Math.random() * 0.09;
    // margin beyond the edge: enough for the full trail plus the fade-in
    const margin = m.trail * 1.7 + 0.05;

    // entry on the left or right edge, exit on the opposite edge, falling as it goes
    const side = Math.random() < 0.5 ? -1 : 1;
    const y0 = (Math.random() * 1.5 - 0.35) * halfH; // start in the upper sky
    const drop = (0.45 + Math.random() * 0.9) * halfH + margin * 0.4;
    const x0 = side * (halfW + margin);
    const x1 = -side * (halfW + margin);
    const y1 = y0 - drop;

    const start = new THREE.Vector3()
      .copy(this.uCamFwd.value)
      .addScaledVector(this.uCamRight.value, x0)
      .addScaledVector(this.uCamUp.value, y0)
      .normalize();
    const end = new THREE.Vector3()
      .copy(this.uCamFwd.value)
      .addScaledVector(this.uCamRight.value, x1)
      .addScaledVector(this.uCamUp.value, y1)
      .normalize();
    if (start.y < 0.04 && end.y < 0.04) return; // would skim the water, unseen

    m.origin.copy(start);
    const cosTotal = clamp(start.dot(end), -1, 1);
    m.totalAngle = Math.acos(cosTotal);
    m.tangent.copy(end).addScaledVector(start, -cosTotal).normalize();
    m.speed = 0.85 + Math.random() * 0.75; // rad/s across the sky
    m.life = m.totalAngle / m.speed;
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
