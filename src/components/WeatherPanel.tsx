import { useEffect, useMemo, useState } from "react";
import {
  COMMON_TIMEZONES,
  OVERRIDE_PRESETS,
  compass,
  conditionKind,
  currentHourIndex,
  isValidTimezone,
  variableLabel,
  weatherCodeLabel,
  type ConditionKind,
  type SceneWeather,
  type WeatherData,
  type WeatherOverride,
} from "../sky/weather";

export type Units = "metric" | "imperial";

interface Props {
  visible: boolean;
  data: WeatherData | null;
  scene: SceneWeather;
  loading: boolean;
  error: string | null;
  override: WeatherOverride | null;
  timezone: string;
  detectedTimezone: string;
  units: Units;
  backend: string;
  onOverride: (o: WeatherOverride | null) => void;
  onTimezone: (tz: string) => void;
  onReset: () => void;
  onUnits: (u: Units) => void;
  onHold: (held: boolean) => void;
}

/* ------------------------------------------------------------------ icons */

export function ConditionIcon({ kind, isDay, size = 22 }: { kind: ConditionKind; isDay: boolean; size?: number }) {
  const common = {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.3,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };
  const cloud = <path d="M7 18h9.5a4 4 0 0 0 .8-7.9A5.5 5.5 0 0 0 6.6 12 3.6 3.6 0 0 0 7 18Z" />;
  switch (kind) {
    case "clear":
      return isDay ? (
        <svg {...common}><circle cx="12" cy="12" r="4" /><path d="M12 2.5v2.4M12 19.1v2.4M2.5 12h2.4M19.1 12h2.4M5 5l1.7 1.7M17.3 17.3 19 19M19 5l-1.7 1.7M6.7 17.3 5 19" /></svg>
      ) : (
        <svg {...common}><path d="M20 14.5A8.5 8.5 0 1 1 9.5 4a7 7 0 0 0 10.5 10.5Z" /></svg>
      );
    case "partly":
      return (
        <svg {...common}>
          <circle cx="8" cy="8" r="3" /><path d="M8 2.2v1.8M2.2 8H4M3.9 3.9l1.3 1.3M12.1 3.9l-1.3 1.3" />
          <path d="M10.5 20h7a3.6 3.6 0 0 0 .7-7.1A5 5 0 0 0 8.7 14 3.2 3.2 0 0 0 10.5 20Z" />
        </svg>
      );
    case "cloudy":
      return <svg {...common}>{cloud}</svg>;
    case "fog":
      return <svg {...common}>{cloud}<path d="M5 21h14M7.5 23h9" transform="translate(0 -1.6)" /></svg>;
    case "drizzle":
      return <svg {...common}>{cloud}<path d="M8.5 20.5v.1M12.5 20.5v.1M16.5 20.5v.1" strokeWidth={2.2} /></svg>;
    case "rain":
      return <svg {...common}>{cloud}<path d="m8.5 19.8-1 2.2M12.5 19.8l-1 2.2M16.5 19.8l-1 2.2" /></svg>;
    case "snow":
      return <svg {...common}>{cloud}<path d="M8.5 20.2v.1M12.5 21v.1M16.5 20.2v.1" strokeWidth={2.4} /></svg>;
    case "thunder":
      return <svg {...common}>{cloud}<path d="M12.6 18.2 10.4 21h2l-1.2 2.2" /></svg>;
  }
}

/* ------------------------------------------------------------------ format */

function useFmt(units: Units) {
  return useMemo(() => {
    const temp = (c: number | null | undefined) =>
      c == null || !Number.isFinite(c) ? "—" : units === "metric" ? `${Math.round(c)}°` : `${Math.round(c * 1.8 + 32)}°`;
    const tempUnit = units === "metric" ? "°C" : "°F";
    const wind = (kmh: number | null | undefined) =>
      kmh == null || !Number.isFinite(kmh)
        ? "—"
        : units === "metric"
          ? `${Math.round(kmh)} km/h`
          : `${Math.round(kmh * 0.621)} mph`;
    const precip = (mm: number | null | undefined) =>
      mm == null || !Number.isFinite(mm)
        ? "—"
        : units === "metric"
          ? `${mm.toFixed(mm < 1 ? 2 : 1)} mm`
          : `${(mm / 25.4).toFixed(2)} in`;
    const dist = (m: number | null | undefined) =>
      m == null || !Number.isFinite(m)
        ? "—"
        : units === "metric"
          ? m >= 1000
            ? `${(m / 1000).toFixed(m >= 10000 ? 0 : 1)} km`
            : `${Math.round(m)} m`
          : `${(m / 1609).toFixed(1)} mi`;
    return { temp, tempUnit, wind, precip, dist };
  }, [units]);
}

function fmtValue(key: string, v: number, unit: string, units: Units): string {
  if (unit === "°C") return units === "metric" ? `${v.toFixed(1)}°C` : `${(v * 1.8 + 32).toFixed(1)}°F`;
  if (unit === "km/h") return units === "metric" ? `${v.toFixed(0)} km/h` : `${(v * 0.621).toFixed(0)} mph`;
  if (unit === "mm") return units === "metric" ? `${v.toFixed(2)} mm` : `${(v / 25.4).toFixed(3)} in`;
  if (unit === "cm") return units === "metric" ? `${v.toFixed(1)} cm` : `${(v / 2.54).toFixed(2)} in`;
  if (unit === "m" && v >= 1000)
    return units === "metric" ? `${(v / 1000).toFixed(1)} km` : `${(v / 1609).toFixed(1)} mi`;
  if (key.includes("direction")) return `${Math.round(v)}° ${compass(v)}`;
  if (unit === "%" || unit === "EAQI" || unit === "USAQI") return `${Math.round(v)}${unit === "%" ? "%" : ""}`;
  const shown = Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(2).replace(/0$/, "");
  return unit ? `${shown} ${unit}` : shown;
}

const hourLabel = (iso: string) => {
  const m = /T(\d{1,2}):(\d{2})/.exec(iso);
  if (!m) return iso;
  const h = Number(m[1]);
  return `${h % 12 === 0 ? 12 : h % 12}${h < 12 ? "am" : "pm"}`;
};
const dayLabel = (iso: string) => {
  const d = new Date(`${iso}T12:00:00`);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString(undefined, { weekday: "short" });
};
const clockLabel = (iso: string | null | undefined) => {
  if (!iso) return "—";
  const m = /T(\d{1,2}):(\d{2})/.exec(iso);
  if (m) {
    const h = Number(m[1]);
    return `${h % 12 === 0 ? 12 : h % 12}:${m[2]} ${h < 12 ? "AM" : "PM"}`;
  }
  return iso;
};
const durationLabel = (sec: number | null | undefined) => {
  if (sec == null || !Number.isFinite(sec)) return "—";
  const h = Math.floor(sec / 3600);
  const m = Math.round((sec % 3600) / 60);
  return `${h}h ${m}m`;
};

/* ------------------------------------------------------------------ panel */

export default function WeatherPanel(p: Props) {
  const [open, setOpen] = useState(false);
  const [tzInput, setTzInput] = useState(p.timezone);
  const fmt = useFmt(p.units);
  const d = p.data;
  const s = p.scene;

  useEffect(() => setTzInput(p.timezone), [p.timezone]);
  useEffect(() => {
    p.onHold(open);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
      if ((e.key === "w" || e.key === "W") && !(e.target instanceof HTMLInputElement)) setOpen((o) => !o);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const kind = conditionKind(s.weatherCode);
  const placeName = d ? [d.place.name, d.place.region, d.place.country].filter(Boolean).join(", ") : p.timezone;

  const detailRows = useMemo(() => {
    if (!d) return [] as { label: string; value: string }[];
    const rows: { label: string; value: string }[] = [];
    const seen = new Set<string>();
    const push = (key: string, v: unknown, unit: string) => {
      if (typeof v !== "number" || !Number.isFinite(v) || seen.has(key)) return;
      seen.add(key);
      rows.push({ label: variableLabel(key), value: fmtValue(key, v, unit, p.units) });
    };
    for (const [k, v] of Object.entries(d.current)) {
      if (["time", "interval", "is_day", "weather_code"].includes(k)) continue;
      push(k, v, d.currentUnits[k] ?? "");
    }
    const i = currentHourIndex(d);
    for (const k of Object.keys(d.hourly)) {
      if (k === "time" || k === "is_day" || k === "weather_code") continue;
      push(k, d.hourly[k]?.[i], d.hourlyUnits[k] ?? "");
    }
    return rows;
  }, [d, p.units]);

  const airRows = useMemo(() => {
    if (!d) return [] as { label: string; value: string }[];
    return Object.entries(d.airCurrent)
      .filter(([k, v]) => k !== "time" && k !== "interval" && typeof v === "number" && Number.isFinite(v))
      .map(([k, v]) => ({ label: variableLabel(k), value: fmtValue(k, v as number, d.airCurrentUnits[k] ?? "", p.units) }));
  }, [d, p.units]);

  const next24 = useMemo(() => {
    if (!d) return [];
    const i = currentHourIndex(d);
    const times = (d.hourly.time ?? []) as string[];
    return times.slice(i, i + 24).map((t, j) => ({
      time: t,
      temp: d.hourly.temperature_2m?.[i + j] as number,
      code: d.hourly.weather_code?.[i + j] as number,
      prob: d.hourly.precipitation_probability?.[i + j] as number,
      precip: d.hourly.precipitation?.[i + j] as number,
      wind: d.hourly.wind_speed_10m?.[i + j] as number,
      isDay: (d.hourly.is_day?.[i + j] as number) > 0,
    }));
  }, [d]);

  const days = useMemo(() => {
    if (!d) return [];
    const times = (d.daily.time ?? []) as string[];
    const today = typeof d.current.time === "string" ? d.current.time.slice(0, 10) : "";
    const start = Math.max(0, times.indexOf(today));
    return times.slice(start, start + 7).map((t, j) => {
      const i = start + j;
      const get = (k: string) => d.daily[k]?.[i];
      return {
        time: t,
        code: get("weather_code") as number,
        hi: get("temperature_2m_max") as number,
        lo: get("temperature_2m_min") as number,
        appHi: get("apparent_temperature_max") as number,
        appLo: get("apparent_temperature_min") as number,
        precip: get("precipitation_sum") as number,
        rain: get("rain_sum") as number,
        snow: get("snowfall_sum") as number,
        prob: get("precipitation_probability_max") as number,
        hours: get("precipitation_hours") as number,
        uv: get("uv_index_max") as number,
        uvClear: get("uv_index_clear_sky_max") as number,
        windMax: get("wind_speed_10m_max") as number,
        gustMax: get("wind_gusts_10m_max") as number,
        windDir: get("wind_direction_10m_dominant") as number,
        sunrise: get("sunrise") as string,
        sunset: get("sunset") as string,
        daylight: get("daylight_duration") as number,
        sunshine: get("sunshine_duration") as number,
        radiation: get("shortwave_radiation_sum") as number,
        et0: get("et0_fao_evapotranspiration") as number,
      };
    });
  }, [d]);

  const chart = useMemo(() => {
    const temps = next24.map((h) => h.temp).filter((v) => typeof v === "number");
    if (temps.length < 2) return null;
    const lo = Math.min(...temps);
    const hi = Math.max(...temps);
    const span = Math.max(1, hi - lo);
    const pts = next24
      .map((h, i) => `${(i / (next24.length - 1)) * 100},${34 - ((h.temp - lo) / span) * 28}`)
      .join(" ");
    const maxPrecip = Math.max(0.4, ...next24.map((h) => h.precip ?? 0));
    return { pts, lo, hi, maxPrecip };
  }, [next24]);

  const sliderBase: WeatherOverride =
    p.override ?? {
      preset: "Custom",
      cloudLow: s.cloudLow,
      cloudMid: s.cloudMid,
      cloudHigh: s.cloudHigh,
      rainMmH: s.rainMmH,
      snowCmH: s.snowCmH,
      windKmh: s.windKmh,
      windDirDeg: s.windDirDeg,
      fog: s.fog,
      thunderstorm: s.thunderstorm,
      temperature: s.temperature,
    };
  const setSlider = (patch: Partial<WeatherOverride>) =>
    p.onOverride({ ...sliderBase, ...patch, preset: "Custom" });

  const slider = (
    label: string,
    value: number,
    min: number,
    max: number,
    step: number,
    format: (v: number) => string,
    onChange: (v: number) => void,
  ) => (
    <label className="wx-slider" key={label}>
      <span>{label}</span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-label={label}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      <em>{format(value)}</em>
    </label>
  );

  return (
    <>
      <button
        type="button"
        className="wx-chip"
        data-on={p.visible || open}
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-label="Weather overhead"
        title="Weather overhead (W)"
      >
        <ConditionIcon kind={kind} isDay={s.isDay} size={20} />
        <span className="wx-chip-temp">{fmt.temp(s.temperature)}</span>
        <span className="wx-chip-place">{d?.place.name ?? (p.loading ? "…" : "Weather")}</span>
        {p.override && <span className="wx-chip-badge">override</span>}
      </button>

      {open && (
        <section className="wx-panel" aria-label="Weather details" onPointerEnter={() => p.onHold(true)}>
          <header className="wx-head">
            <div>
              <div className="wx-place">{placeName}</div>
              <div className="wx-sub">
                {p.timezone}
                {d?.timezoneAbbreviation ? ` · ${d.timezoneAbbreviation}` : ""}
                {d ? ` · approx. ${Math.abs(d.place.latitude).toFixed(2)}°${d.place.latitude >= 0 ? "N" : "S"}, ${Math.abs(d.place.longitude).toFixed(2)}°${d.place.longitude >= 0 ? "E" : "W"}` : ""}
                {d?.elevation != null ? ` · ${Math.round(d.elevation)} m` : ""}
              </div>
            </div>
            <div className="wx-head-actions">
              <button
                type="button"
                className="wx-units"
                onClick={() => p.onUnits(p.units === "metric" ? "imperial" : "metric")}
                title="Switch units"
              >
                {p.units === "metric" ? "°C" : "°F"}
              </button>
              <button type="button" className="wx-close" onClick={() => setOpen(false)} aria-label="Close weather">
                ×
              </button>
            </div>
          </header>

          {p.loading && !d && <p className="wx-note">Reading the sky over {p.timezone}…</p>}
          {p.error && !d && <p className="wx-note">Weather is unavailable right now ({p.error}). The sky keeps its own counsel.</p>}

          <div className="wx-now">
            <ConditionIcon kind={kind} isDay={s.isDay} size={54} />
            <div className="wx-now-main">
              <div className="wx-temp">
                {fmt.temp(s.temperature)}
                <span>{fmt.tempUnit.slice(1)}</span>
              </div>
              <div className="wx-cond">
                {weatherCodeLabel(s.weatherCode)}
                {p.override ? ` · override: ${p.override.preset}` : ""}
              </div>
              <div className="wx-feels">
                Feels like {fmt.temp(s.apparentTemperature)}
                {days[0] ? ` · H ${fmt.temp(days[0].hi)}  L ${fmt.temp(days[0].lo)}` : ""}
              </div>
            </div>
            <div className="wx-now-side">
              <div>
                <span>Wind</span>
                <strong>
                  {fmt.wind(s.windKmh)} {compass(s.windDirDeg)}
                </strong>
                <small>gusts {fmt.wind(s.windGustKmh)}</small>
              </div>
              <div>
                <span>Precipitation</span>
                <strong>
                  {s.snowCmH > 0.05
                    ? `${s.snowCmH.toFixed(1)} cm/h snow`
                    : s.rainMmH > 0.05
                      ? `${s.rainMmH.toFixed(1)} mm/h rain`
                      : "none"}
                </strong>
                <small>visibility {fmt.dist(s.visibilityM)}</small>
              </div>
            </div>
          </div>

          <div className="wx-clouds" aria-label="Cloud cover by layer">
            {(
              [
                ["Low", s.cloudLow],
                ["Mid", s.cloudMid],
                ["High", s.cloudHigh],
                ["Total", s.cloudTotal],
              ] as const
            ).map(([label, v]) => (
              <div className="wx-cloud" key={label}>
                <span>{label} cloud</span>
                <div className="wx-bar"><i style={{ width: `${Math.round(v * 100)}%` }} /></div>
                <em>{Math.round(v * 100)}%</em>
              </div>
            ))}
          </div>

          {chart && (
            <div className="wx-section">
              <h3>Next 24 hours</h3>
              <svg className="wx-chart" viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden="true">
                {next24.map((h, i) => (
                  <rect
                    key={i}
                    x={(i / next24.length) * 100}
                    y={40 - ((h.precip ?? 0) / chart.maxPrecip) * 16}
                    width={100 / next24.length - 0.7}
                    height={((h.precip ?? 0) / chart.maxPrecip) * 16}
                    className="wx-chart-rain"
                  />
                ))}
                <polyline points={chart.pts} className="wx-chart-line" />
              </svg>
              <div className="wx-hours">
                {next24.map((h) => (
                  <div className="wx-hour" key={h.time}>
                    <span>{hourLabel(h.time)}</span>
                    <ConditionIcon kind={conditionKind(h.code)} isDay={h.isDay} size={17} />
                    <strong>{fmt.temp(h.temp)}</strong>
                    <small>{h.prob != null ? `${Math.round(h.prob)}%` : "—"}</small>
                    <small>{fmt.precip(h.precip)}</small>
                    <small>{fmt.wind(h.wind)}</small>
                  </div>
                ))}
              </div>
            </div>
          )}

          {days.length > 0 && (
            <div className="wx-section">
              <h3>Seven days</h3>
              <div className="wx-days">
                {days.map((day, i) => (
                  <div className="wx-day" key={day.time} title={weatherCodeLabel(day.code)}>
                    <span>{i === 0 ? "Today" : dayLabel(day.time)}</span>
                    <ConditionIcon kind={conditionKind(day.code)} isDay size={19} />
                    <strong>
                      {fmt.temp(day.hi)} <small>{fmt.temp(day.lo)}</small>
                    </strong>
                    <small>{day.prob != null ? `${Math.round(day.prob)}% precip` : ""}</small>
                    <small>
                      {day.snow > 0 ? `${day.snow.toFixed(1)} cm snow` : fmt.precip(day.precip)}
                    </small>
                    <small>UV {day.uv?.toFixed(1) ?? "—"}</small>
                    <small>
                      wind {fmt.wind(day.windMax)} {compass(day.windDir)}
                    </small>
                  </div>
                ))}
              </div>
              {days[0] && (
                <p className="wx-note">
                  Today in full: feels {fmt.temp(days[0].appHi)} / {fmt.temp(days[0].appLo)}, rain{" "}
                  {fmt.precip(days[0].rain)}, snow {days[0].snow?.toFixed(1) ?? "—"} cm over{" "}
                  {days[0].hours ?? "—"} h, gusts {fmt.wind(days[0].gustMax)}, UV max {days[0].uv?.toFixed(1)}
                  {days[0].uvClear != null ? ` (clear-sky ${days[0].uvClear.toFixed(1)})` : ""}, sunshine{" "}
                  {durationLabel(days[0].sunshine)} of {durationLabel(days[0].daylight)} daylight, solar radiation{" "}
                  {days[0].radiation?.toFixed(1) ?? "—"} MJ/m², reference evapotranspiration{" "}
                  {days[0].et0?.toFixed(2) ?? "—"} mm.
                </p>
              )}
            </div>
          )}

          {detailRows.length > 0 && (
            <div className="wx-section">
              <h3>Conditions in detail</h3>
              <dl className="wx-grid">
                {detailRows.map((r) => (
                  <div key={r.label}>
                    <dt>{r.label}</dt>
                    <dd>{r.value}</dd>
                  </div>
                ))}
              </dl>
            </div>
          )}

          {airRows.length > 0 && (
            <div className="wx-section">
              <h3>Air</h3>
              <dl className="wx-grid">
                {airRows.map((r) => (
                  <div key={r.label}>
                    <dt>{r.label}</dt>
                    <dd>{r.value}</dd>
                  </div>
                ))}
              </dl>
            </div>
          )}

          {(d?.sun || days[0] || d?.wttr?.moonPhase) && (
            <div className="wx-section">
              <h3>Sun &amp; moon</h3>
              <dl className="wx-grid">
                <div><dt>Sunrise</dt><dd>{clockLabel(days[0]?.sunrise) !== "—" ? clockLabel(days[0]?.sunrise) : (d?.sun?.sunrise ?? "—")}</dd></div>
                <div><dt>Sunset</dt><dd>{clockLabel(days[0]?.sunset) !== "—" ? clockLabel(days[0]?.sunset) : (d?.sun?.sunset ?? "—")}</dd></div>
                {d?.sun?.solar_noon && <div><dt>Solar noon</dt><dd>{d.sun.solar_noon}</dd></div>}
                {d?.sun?.day_length && <div><dt>Day length</dt><dd>{d.sun.day_length}</dd></div>}
                {d?.sun?.civil_twilight_begin && <div><dt>Civil dawn</dt><dd>{d.sun.civil_twilight_begin}</dd></div>}
                {d?.sun?.civil_twilight_end && <div><dt>Civil dusk</dt><dd>{d.sun.civil_twilight_end}</dd></div>}
                {d?.sun?.nautical_twilight_begin && <div><dt>Nautical dawn</dt><dd>{d.sun.nautical_twilight_begin}</dd></div>}
                {d?.sun?.nautical_twilight_end && <div><dt>Nautical dusk</dt><dd>{d.sun.nautical_twilight_end}</dd></div>}
                {d?.sun?.astronomical_twilight_begin && <div><dt>Astronomical dawn</dt><dd>{d.sun.astronomical_twilight_begin}</dd></div>}
                {d?.sun?.astronomical_twilight_end && <div><dt>Astronomical dusk</dt><dd>{d.sun.astronomical_twilight_end}</dd></div>}
                {d?.wttr?.moonPhase && <div><dt>Moon</dt><dd>{d.wttr.moonPhase}</dd></div>}
                {d?.wttr?.moonIllumination != null && <div><dt>Moon illumination</dt><dd>{d.wttr.moonIllumination}%</dd></div>}
                {d?.wttr?.moonrise && <div><dt>Moonrise</dt><dd>{d.wttr.moonrise}</dd></div>}
                {d?.wttr?.moonset && <div><dt>Moonset</dt><dd>{d.wttr.moonset}</dd></div>}
              </dl>
            </div>
          )}

          {d?.wttr && (
            <div className="wx-section">
              <h3>Second opinion (wttr.in)</h3>
              <dl className="wx-grid">
                {d.wttr.description && <div><dt>Condition</dt><dd>{d.wttr.description}</dd></div>}
                {d.wttr.tempC != null && <div><dt>Temperature</dt><dd>{fmt.temp(d.wttr.tempC)}{fmt.tempUnit.slice(1)}</dd></div>}
                {d.wttr.feelsLikeC != null && <div><dt>Feels like</dt><dd>{fmt.temp(d.wttr.feelsLikeC)}{fmt.tempUnit.slice(1)}</dd></div>}
                {d.wttr.humidity != null && <div><dt>Humidity</dt><dd>{d.wttr.humidity}%</dd></div>}
                {d.wttr.cloudCover != null && <div><dt>Cloud cover</dt><dd>{d.wttr.cloudCover}%</dd></div>}
                {d.wttr.visibilityKm != null && <div><dt>Visibility</dt><dd>{fmt.dist(d.wttr.visibilityKm * 1000)}</dd></div>}
                {d.wttr.uvIndex != null && <div><dt>UV index</dt><dd>{d.wttr.uvIndex}</dd></div>}
                {d.wttr.pressureHpa != null && <div><dt>Pressure</dt><dd>{d.wttr.pressureHpa} hPa</dd></div>}
                {d.wttr.windKmh != null && (
                  <div><dt>Wind</dt><dd>{fmt.wind(d.wttr.windKmh)} {compass(d.wttr.windDirDeg)}</dd></div>
                )}
                {d.wttr.chanceOfRain != null && <div><dt>Chance of rain</dt><dd>{d.wttr.chanceOfRain}%</dd></div>}
                {d.wttr.chanceOfSnow != null && <div><dt>Chance of snow</dt><dd>{d.wttr.chanceOfSnow}%</dd></div>}
                {d.wttr.chanceOfFog != null && <div><dt>Chance of fog</dt><dd>{d.wttr.chanceOfFog}%</dd></div>}
                {d.wttr.chanceOfThunder != null && <div><dt>Chance of thunder</dt><dd>{d.wttr.chanceOfThunder}%</dd></div>}
              </dl>
            </div>
          )}

          <div className="wx-section wx-override">
            <h3>Override <small>for testing the sky</small></h3>
            <div className="wx-presets">
              {Object.values(OVERRIDE_PRESETS).map((preset) => (
                <button
                  key={preset.preset}
                  type="button"
                  data-active={p.override?.preset === preset.preset}
                  onClick={() => p.onOverride({ ...preset })}
                >
                  {preset.preset}
                </button>
              ))}
            </div>
            <div className="wx-sliders">
              {slider("Low cloud", sliderBase.cloudLow, 0, 1, 0.01, (v) => `${Math.round(v * 100)}%`, (v) => setSlider({ cloudLow: v }))}
              {slider("Mid cloud", sliderBase.cloudMid, 0, 1, 0.01, (v) => `${Math.round(v * 100)}%`, (v) => setSlider({ cloudMid: v }))}
              {slider("High cloud", sliderBase.cloudHigh, 0, 1, 0.01, (v) => `${Math.round(v * 100)}%`, (v) => setSlider({ cloudHigh: v }))}
              {slider("Rain", sliderBase.rainMmH, 0, 15, 0.1, (v) => `${v.toFixed(1)} mm/h`, (v) => setSlider({ rainMmH: v }))}
              {slider("Snow", sliderBase.snowCmH, 0, 5, 0.1, (v) => `${v.toFixed(1)} cm/h`, (v) => setSlider({ snowCmH: v }))}
              {slider("Wind", sliderBase.windKmh, 0, 90, 1, (v) => fmt.wind(v), (v) => setSlider({ windKmh: v }))}
              {slider("Wind from", sliderBase.windDirDeg, 0, 359, 1, (v) => `${Math.round(v)}° ${compass(v)}`, (v) => setSlider({ windDirDeg: v }))}
              {slider("Fog", sliderBase.fog, 0, 1, 0.01, (v) => `${Math.round(v * 100)}%`, (v) => setSlider({ fog: v }))}
              {slider("Thunderstorm", sliderBase.thunderstorm, 0, 1, 0.05, (v) => `${Math.round(v * 100)}%`, (v) => setSlider({ thunderstorm: v }))}
              {slider("Temperature", sliderBase.temperature, -30, 40, 0.5, (v) => `${fmt.temp(v)}${fmt.tempUnit.slice(1)}`, (v) => setSlider({ temperature: v }))}
            </div>
            <div className="wx-tz">
              <label>
                <span>Time zone</span>
                <input
                  value={tzInput}
                  list="wx-timezones"
                  spellCheck={false}
                  aria-label="Override time zone"
                  onChange={(e) => setTzInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && isValidTimezone(tzInput.trim())) p.onTimezone(tzInput.trim());
                  }}
                />
                <datalist id="wx-timezones">
                  {COMMON_TIMEZONES.map((tz) => (
                    <option key={tz} value={tz} />
                  ))}
                </datalist>
              </label>
              <button
                type="button"
                disabled={!isValidTimezone(tzInput.trim()) || tzInput.trim() === p.timezone}
                onClick={() => p.onTimezone(tzInput.trim())}
              >
                Apply
              </button>
              <button type="button" className="wx-reset" onClick={p.onReset}>
                Reset
              </button>
            </div>
            <p className="wx-note">
              Reset returns to live weather for your detected zone ({p.detectedTimezone}).
            </p>
          </div>

          <footer className="wx-foot">
            {d
              ? `Updated ${new Date(d.fetchedAt).toLocaleTimeString()} · ${d.sources.join(" · ")} · location is your time zone's city, never your precise position · renderer: ${p.backend === "webgpu" ? "WebGPU (GLSL→TSL)" : "WebGL (GLSL)"}`
              : `Renderer: ${p.backend}`}
          </footer>
        </section>
      )}
    </>
  );
}
