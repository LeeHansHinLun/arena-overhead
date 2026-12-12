import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AMBIENCE_LAYERS, type AmbienceLayer } from "../sky/audio";
import type { SkySnapshot } from "../sky/engine";

export const SPEEDS = [1, 120, 1200];

interface Props {
  visible: boolean;
  snapshot: SkySnapshot;
  soundLayers: ReadonlySet<AmbienceLayer>;
  fullscreen: boolean;
  canFullscreen: boolean;
  onHours: (h: number) => void;
  onLive: () => void;
  onSpeed: () => void;
  onToggleLayer: (l: AmbienceLayer) => void;
  onAllLayers: (on: boolean) => void;
  onFullscreen: () => void;
  /** true while a control is hovered, focused or dragged, so the HUD stays up */
  onHold: (held: boolean) => void;
}

const icon = {
  width: 20,
  height: 20,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.25,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true,
};

export default function Controls(p: Props) {
  const { snapshot: s } = p;
  const track = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  const fmt = useMemo(() => new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }), []);
  const label = useMemo(() => {
    const total = Math.floor(s.hours * 60);
    return fmt.format(new Date(2001, 0, 1, Math.floor(total / 60) % 24, total % 60));
  }, [fmt, s.hours]);

  const fromPointer = useCallback(
    (clientX: number) => {
      const el = track.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      p.onHours(Math.min(0.99999, Math.max(0, (clientX - r.left) / r.width)) * 24);
    },
    [p],
  );

  // an open menu keeps the HUD alive
  useEffect(() => {
    p.onHold(menuOpen);
  }, [menuOpen, p]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const pct = (h: number) => `${(Math.min(24, Math.max(0, h)) / 24) * 100}%`;
  const speedIndex = Math.max(0, SPEEDS.indexOf(s.speed));
  const soundOn = p.soundLayers.size > 0;
  const soundLabel = AMBIENCE_LAYERS.filter((l) => p.soundLayers.has(l.id))
    .map((l) => l.label)
    .join(", ");

  return (
    <div className="hud" data-on={p.visible} >
      <div className="hud-scrim" />
      <div
        className="hud-bar"
        onPointerEnter={() => p.onHold(true)}
        onPointerLeave={() => p.onHold(false)}
        onFocus={() => p.onHold(true)}
        onBlur={() => p.onHold(false)}
      >
        <div className="hud-side hud-left">
          <button
            type="button"
            className="hud-btn"
            onClick={() => setMenuOpen((o) => !o)}
            aria-pressed={soundOn}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-label="Ambience layers"
            title={soundOn ? `Ambience · ${soundLabel}` : "Ambience"}
          >
            <svg {...icon}>
              <path d="M4 9.5v5h3.2L12 18.5v-13L7.2 9.5H4Z" />
              {soundOn ? (
                <>
                  <path d="M15.5 9.2a4 4 0 0 1 0 5.6" />
                  <path d="M18 6.8a7.4 7.4 0 0 1 0 10.4" />
                </>
              ) : (
                <path d="m16 9.8 4.4 4.4m0-4.4L16 14.2" />
              )}
            </svg>
          </button>

          {menuOpen && (
            <>
              <button type="button" className="hud-backdrop" aria-label="Close" onClick={() => setMenuOpen(false)} />
              <div className="hud-menu" role="menu" aria-label="Ambience layers">
                <div className="hud-menu-title">Ambience</div>
                {AMBIENCE_LAYERS.map((l) => {
                  const active = p.soundLayers.has(l.id);
                  return (
                    <button
                      key={l.id}
                      type="button"
                      role="menuitemcheckbox"
                      aria-checked={active}
                      className="hud-menu-item"
                      data-active={active}
                      title={l.hint}
                      onClick={() => p.onToggleLayer(l.id)}
                    >
                      <span className="hud-toggle" data-on={active} aria-hidden="true">
                        <i />
                      </span>
                      <span className="hud-menu-label">
                        {l.label}
                        <small>{l.hint}</small>
                      </span>
                    </button>
                  );
                })}
                <div className="hud-menu-sep" />
                <div className="hud-menu-row">
                  <button type="button" className="hud-menu-item hud-menu-mini" onClick={() => p.onAllLayers(true)}>
                    All on
                  </button>
                  <button type="button" className="hud-menu-item hud-menu-mini" onClick={() => p.onAllLayers(false)}>
                    All off
                  </button>
                </div>
              </div>
            </>
          )}
        </div>

        <div className="hud-time">
          <div className="hud-clock">
            <span className="hud-clock-text">{label}</span>
            <button
              type="button"
              className="hud-btn hud-now"
              data-show={!s.live}
              onClick={p.onLive}
              tabIndex={s.live ? -1 : 0}
              aria-hidden={s.live}
              aria-label="Return to the present"
              title="Now"
            >
              <svg {...icon} width={17} height={17}>
                <path d="M4.5 12a7.5 7.5 0 1 0 2.4-5.5" />
                <path d="M4.5 4.8v3.6h3.6" />
              </svg>
            </button>
          </div>

          <div
            ref={track}
            className="hud-track"
            data-drag={dragging}
            data-live={s.live}
            role="slider"
            tabIndex={0}
            aria-label="Time of day"
            aria-valuemin={0}
            aria-valuemax={24}
            aria-valuenow={Math.round(s.hours * 100) / 100}
            aria-valuetext={label}
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              setDragging(true);
              fromPointer(e.clientX);
            }}
            onPointerMove={(e) => {
              if (dragging) fromPointer(e.clientX);
            }}
            onPointerUp={(e) => {
              setDragging(false);
              if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
            }}
            onPointerCancel={() => setDragging(false)}
            onKeyDown={(e) => {
              const step = e.shiftKey ? 1 : 1 / 6;
              let h: number | null = null;
              if (e.key === "ArrowLeft" || e.key === "ArrowDown") h = s.hours - step;
              else if (e.key === "ArrowRight" || e.key === "ArrowUp") h = s.hours + step;
              else if (e.key === "Home") h = 0;
              else if (e.key === "End") h = 23.9999;
              if (h === null) return;
              e.preventDefault();
              p.onHours(((h % 24) + 24) % 24);
            }}
          >
            <div className="hud-line" />
            <div
              className="hud-daylight"
              style={{ left: pct(s.sunrise), width: `${(Math.max(0, s.sunset - s.sunrise) / 24) * 100}%` }}
            />
            <div className="hud-thumb" style={{ left: pct(s.hours) }} />
          </div>
        </div>

        <div className="hud-side hud-right">
          <button
            type="button"
            className="hud-btn"
            onClick={p.onSpeed}
            aria-label={`Passage of time, ×${s.speed}`}
            title={`×${s.speed}`}
          >
            <svg {...icon}>
              {[0, 1, 2].map((i) => (
                <path
                  key={i}
                  d={`m${5.5 + i * 5} 7.5 4.5 4.5-4.5 4.5`}
                  opacity={i <= speedIndex ? 1 : 0.28}
                />
              ))}
            </svg>
          </button>
          {p.canFullscreen && (
            <button
              type="button"
              className="hud-btn"
              onClick={p.onFullscreen}
              aria-pressed={p.fullscreen}
              aria-label="Full screen"
              title="Full screen"
            >
              <svg {...icon}>
                {p.fullscreen ? (
                  <path d="M9 4.5V9H4.5M15 4.5V9h4.5M9 19.5V15H4.5M15 19.5V15h4.5" />
                ) : (
                  <path d="M4.5 9V4.5H9M19.5 9V4.5H15M4.5 15v4.5H9M19.5 15v4.5H15" />
                )}
              </svg>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
