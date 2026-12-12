import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Controls, { SPEEDS } from "./components/Controls";
import WeatherPanel, { type Units } from "./components/WeatherPanel";
import { ALL_LAYERS, Ambience, type AmbienceLayer } from "./sky/audio";
import { SkyEngine, type SkySnapshot } from "./sky/engine";
import {
  DEFAULT_SCENE_WEATHER,
  OVERRIDE_PRESETS,
  applyOverride,
  deriveScene,
  detectedTimezone,
  fetchWeather,
  isValidTimezone,
  resolvePlace,
  type SceneWeather,
  type WeatherData,
  type WeatherOverride,
} from "./sky/weather";

const IDLE_MS = 2600;
const WEATHER_CACHE_KEY = "overhead-weather-v1";
const WEATHER_REFRESH_MS = 15 * 60 * 1000;

function initialOverride(): WeatherOverride | null {
  const name = new URLSearchParams(window.location.search).get("weather");
  if (!name) return null;
  const preset = Object.values(OVERRIDE_PRESETS).find(
    (o) => o.preset.toLowerCase() === name.toLowerCase(),
  );
  return preset ? { ...preset } : null;
}

function initialTimezone(detected: string): string {
  const tz = new URLSearchParams(window.location.search).get("tz");
  return tz && isValidTimezone(tz) ? tz : detected;
}

export default function App() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const engine = useRef<SkyEngine | null>(null);
  const audio = useRef<Ambience | null>(null);
  const held = useRef(false);
  const idleTimer = useRef(0);

  const [snapshot, setSnapshot] = useState<SkySnapshot | null>(null);
  const [failed, setFailed] = useState(false);
  const [active, setActive] = useState(false);
  const [soundLayers, setSoundLayers] = useState<ReadonlySet<AmbienceLayer>>(new Set());
  const prevLayers = useRef<ReadonlySet<AmbienceLayer>>(new Set(ALL_LAYERS));
  const [fullscreen, setFullscreen] = useState(false);

  const detectedTz = useMemo(() => detectedTimezone(), []);
  const [timezone, setTimezone] = useState(() => initialTimezone(detectedTz));
  const [weatherData, setWeatherData] = useState<WeatherData | null>(null);
  const [weatherLoading, setWeatherLoading] = useState(true);
  const [weatherError, setWeatherError] = useState<string | null>(null);
  const [override, setOverride] = useState<WeatherOverride | null>(() => initialOverride());
  const [units, setUnits] = useState<Units>(() => {
    try {
      const saved = window.localStorage.getItem("overhead-units");
      if (saved === "metric" || saved === "imperial") return saved;
    } catch { /* private mode */ }
    return /^en-US\b/i.test(navigator.language) ? "imperial" : "metric";
  });
  const weatherRequest = useRef(0);

  const liveScene: SceneWeather = useMemo(
    () => (weatherData ? deriveScene(weatherData) : DEFAULT_SCENE_WEATHER),
    [weatherData],
  );
  const scene: SceneWeather = useMemo(
    () => (override ? applyOverride(liveScene, override) : liveScene),
    [liveScene, override],
  );
  const canFullscreen = typeof document !== "undefined" && !!document.fullscreenEnabled;

  /* ------------------------------------------------------------ sky */
  useEffect(() => {
    if (!canvas.current) return;
    let cancelled = false;
    let e: SkyEngine | null = null;
    let id = 0;
    SkyEngine.create(canvas.current)
      .then((created) => {
        if (cancelled) {
          created.dispose();
          return;
        }
        e = created;
        engine.current = created;
        created.onFlock = () => audio.current?.flock();
        created.start();
        setSnapshot(created.getSnapshot());
        id = window.setInterval(() => {
          const s = created.getSnapshot();
          setSnapshot(s);
          audio.current?.setDay(s.day);
        }, 200);
        const params = new URLSearchParams(window.location.search);
        const hour = Number(params.get("hour"));
        if (params.has("hour") && Number.isFinite(hour)) created.setHours(hour);
        if (import.meta.env.DEV || params.has("debug")) {
          (window as unknown as { __sky?: SkyEngine }).__sky = created;
        }
      })
      .catch((err) => {
        console.error("Overhead: sky failed to start.", err);
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
      window.clearInterval(id);
      e?.dispose();
      engine.current = null;
    };
  }, []);

  useEffect(() => () => audio.current?.dispose(), []);

  /* ------------------------------------------------------------ weather */
  const loadWeather = useCallback(async (tz: string, useCache: boolean) => {
    const request = ++weatherRequest.current;
    setWeatherLoading(true);
    try {
      if (useCache) {
        try {
          const raw = window.localStorage.getItem(WEATHER_CACHE_KEY);
          if (raw) {
            const cached = JSON.parse(raw) as WeatherData;
            if (cached.place?.timezone === tz && Date.now() - cached.fetchedAt < WEATHER_REFRESH_MS) {
              if (weatherRequest.current === request) {
                setWeatherData(cached);
                setWeatherError(null);
                setWeatherLoading(false);
              }
              return;
            }
          }
        } catch { /* cache is optional */ }
      }
      const place = await resolvePlace(tz);
      engine.current?.setPlace(place);
      const data = await fetchWeather(place);
      if (weatherRequest.current !== request) return;
      setWeatherData(data);
      setWeatherError(null);
      try {
        window.localStorage.setItem(WEATHER_CACHE_KEY, JSON.stringify(data));
      } catch { /* cache is optional */ }
    } catch (err) {
      if (weatherRequest.current === request) {
        setWeatherError(err instanceof Error ? err.message : "fetch failed");
      }
    } finally {
      if (weatherRequest.current === request) setWeatherLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadWeather(timezone, true);
    const id = window.setInterval(() => void loadWeather(timezone, false), WEATHER_REFRESH_MS);
    return () => window.clearInterval(id);
  }, [timezone, loadWeather]);

  // push the effective weather (live or overridden) into sky and soundscape
  useEffect(() => {
    engine.current?.setWeather(scene, weatherData?.place);
    audio.current?.setWeather({
      rainMmH: scene.rainMmH,
      snowCmH: scene.snowCmH,
      windKmh: scene.windKmh,
      gustKmh: scene.windGustKmh,
      thunderstorm: scene.thunderstorm,
    });
  }, [scene, weatherData, snapshot?.backend]);

  useEffect(() => {
    try {
      window.localStorage.setItem("overhead-units", units);
    } catch { /* private mode */ }
  }, [units]);

  const resetWeather = useCallback(() => {
    setOverride(null);
    try {
      window.localStorage.removeItem(WEATHER_CACHE_KEY);
    } catch { /* private mode */ }
    if (timezone !== detectedTz) setTimezone(detectedTz);
    else void loadWeather(detectedTz, false);
  }, [timezone, detectedTz, loadWeather]);

  const refresh = useCallback(() => {
    if (engine.current) setSnapshot(engine.current.getSnapshot());
  }, []);

  /* ------------------------------------------------------------ actions */
  const applyLayers = useCallback(async (layers: ReadonlySet<AmbienceLayer>) => {
    const a = (audio.current ??= new Ambience());
    setSoundLayers(new Set(layers));
    if (layers.size === 0) {
      a.setLayers(layers);
      a.disable();
      return;
    }
    prevLayers.current = new Set(layers);
    try {
      a.setLayers(layers);
      await a.enable();
      a.setDay(engine.current?.getSnapshot().day ?? 1);
    } catch {
      setSoundLayers(new Set());
    }
  }, []);

  const toggleLayer = useCallback(
    (layer: AmbienceLayer) => {
      const next = new Set(soundLayers);
      if (next.has(layer)) next.delete(layer);
      else next.add(layer);
      void applyLayers(next);
    },
    [soundLayers, applyLayers],
  );

  const toggleFullscreen = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void document.documentElement.requestFullscreen?.().catch(() => undefined);
  }, []);

  const cycleSpeed = useCallback(() => {
    const e = engine.current;
    if (!e) return;
    const i = SPEEDS.indexOf(e.getSnapshot().speed);
    e.setSpeed(SPEEDS[(i + 1) % SPEEDS.length]);
    refresh();
  }, [refresh]);

  /* ------------------------------------------------------------ the HUD exists only while the pointer is alive */
  const wake = useCallback(() => {
    setActive(true);
    window.clearTimeout(idleTimer.current);
    const arm = () => {
      idleTimer.current = window.setTimeout(() => {
        if (held.current) arm();
        else setActive(false);
      }, IDLE_MS);
    };
    arm();
  }, []);

  useEffect(() => {
    let lx = -1, ly = -1;
    const onMove = (ev: PointerEvent) => {
      // browsers re-send a stationary pointer's position when things change beneath it
      if (ev.clientX === lx && ev.clientY === ly) return;
      lx = ev.clientX;
      ly = ev.clientY;
      wake();
    };
    const onKey = (ev: KeyboardEvent) => {
      wake();
      if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
      if (ev.key === "m" || ev.key === "M") {
        void applyLayers(soundLayers.size ? new Set() : prevLayers.current);
      } else if (ev.key === "f" || ev.key === "F") toggleFullscreen();
      else if (ev.key === "+" || ev.key === "=") engine.current?.zoomBy(0.78);
      else if (ev.key === "-" || ev.key === "_") engine.current?.zoomBy(1.28);
      else if (ev.key === "0") engine.current?.setFov(62);
    };
    const onLeave = () => {
      held.current = false;
      window.clearTimeout(idleTimer.current);
      setActive(false);
    };
    const onFullscreen = () => setFullscreen(!!document.fullscreenElement);

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerdown", wake);
    window.addEventListener("keydown", onKey);
    document.documentElement.addEventListener("mouseleave", onLeave);
    document.addEventListener("fullscreenchange", onFullscreen);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerdown", wake);
      window.removeEventListener("keydown", onKey);
      document.documentElement.removeEventListener("mouseleave", onLeave);
      document.removeEventListener("fullscreenchange", onFullscreen);
      window.clearTimeout(idleTimer.current);
    };
  }, [wake, applyLayers, toggleFullscreen, soundLayers]);

  const onHold = useCallback((v: boolean) => {
    held.current = v;
  }, []);

  return (
    <div className={`sky-root${active ? "" : " is-idle"}`}>
      {failed ? (
        <div className="sky-fallback" />
      ) : (
        <canvas ref={canvas} className="sky-canvas" role="img" aria-label="The sky" />
      )}
      {!failed && (
        <WeatherPanel
          visible={active}
          data={weatherData}
          scene={scene}
          loading={weatherLoading}
          error={weatherError}
          override={override}
          timezone={timezone}
          detectedTimezone={detectedTz}
          units={units}
          backend={snapshot?.backend ?? "…"}
          onOverride={setOverride}
          onTimezone={setTimezone}
          onReset={resetWeather}
          onUnits={setUnits}
          onHold={onHold}
        />
      )}
      {snapshot && !failed && (
        <Controls
          visible={active}
          snapshot={snapshot}
          soundLayers={soundLayers}
          fullscreen={fullscreen}
          canFullscreen={canFullscreen}
          onHours={(h) => {
            engine.current?.setHours(h);
            refresh();
          }}
          onLive={() => {
            engine.current?.goLive();
            refresh();
          }}
          onSpeed={cycleSpeed}
          onToggleLayer={toggleLayer}
          onAllLayers={(on) => void applyLayers(on ? new Set(ALL_LAYERS) : new Set())}
          onFullscreen={toggleFullscreen}
          onHold={onHold}
        />
      )}
    </div>
  );
}
