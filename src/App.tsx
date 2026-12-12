import { useCallback, useEffect, useRef, useState } from "react";
import Controls, { SPEEDS } from "./components/Controls";
import { Ambience, type AmbienceMode } from "./sky/audio";
import { SkyEngine, type SkySnapshot } from "./sky/engine";

const IDLE_MS = 2600;
const MODE_CYCLE: (AmbienceMode | null)[] = [null, "full", "atmosphere", "drone", "nature"];

export default function App() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const engine = useRef<SkyEngine | null>(null);
  const audio = useRef<Ambience | null>(null);
  const held = useRef(false);
  const idleTimer = useRef(0);

  const [snapshot, setSnapshot] = useState<SkySnapshot | null>(null);
  const [failed, setFailed] = useState(false);
  const [active, setActive] = useState(false);
  const [sound, setSound] = useState<AmbienceMode | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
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
        if (import.meta.env.DEV) (window as unknown as { __sky?: SkyEngine }).__sky = created;
      })
      .catch(() => {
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

  const refresh = useCallback(() => {
    if (engine.current) setSnapshot(engine.current.getSnapshot());
  }, []);

  /* ------------------------------------------------------------ actions */
  const applyMode = useCallback(async (m: AmbienceMode | null) => {
    const a = (audio.current ??= new Ambience());
    if (m === null) {
      a.disable();
      setSound(null);
      return;
    }
    try {
      await a.enable();
      a.setMode(m);
      a.setDay(engine.current?.getSnapshot().day ?? 1);
      setSound(m);
    } catch {
      setSound(null);
    }
  }, []);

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
        const i = MODE_CYCLE.indexOf(sound);
        void applyMode(MODE_CYCLE[(i + 1) % MODE_CYCLE.length]);
      } else if (ev.key === "f" || ev.key === "F") toggleFullscreen();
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
  }, [wake, applyMode, toggleFullscreen, sound]);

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
      {snapshot && !failed && (
        <Controls
          visible={active}
          snapshot={snapshot}
          sound={sound}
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
          onSoundMode={(m) => void applyMode(m)}
          onFullscreen={toggleFullscreen}
          onHold={onHold}
        />
      )}
    </div>
  );
}
