import test from "node:test";
import assert from "node:assert/strict";
// Node strips the types; weather.ts has no runtime imports.
import {
  OVERRIDE_PRESETS,
  applyOverride,
  compass,
  conditionKind,
  deriveScene,
  parseClockHours,
  placeForTimezone,
  timezoneCity,
  weatherCodeLabel,
  DEFAULT_SCENE_WEATHER,
} from "../src/sky/weather.ts";

test("timezone names its representative city", () => {
  assert.equal(timezoneCity("America/New_York"), "New York");
  assert.equal(timezoneCity("America/North_Dakota/Center"), "Center");
  const winnipeg = placeForTimezone("America/Winnipeg");
  assert.equal(winnipeg.name, "Winnipeg");
  assert.ok(Math.abs(winnipeg.latitude - 49.88) < 0.01);
  assert.equal(placeForTimezone("Europe/London").name, "London");
  assert.equal(placeForTimezone("Nowhere/Special"), null);
  // Etc/GMT sign is inverted in the tz database
  assert.equal(placeForTimezone("Etc/GMT+5").longitude, -75);
  assert.equal(placeForTimezone("Etc/GMT-8").longitude, 120);
});

test("weather codes, compass and clock parsing", () => {
  assert.equal(weatherCodeLabel(95), "Thunderstorm");
  assert.equal(conditionKind(0), "clear");
  assert.equal(conditionKind(45), "fog");
  assert.equal(conditionKind(73), "snow");
  assert.equal(conditionKind(99), "thunder");
  assert.equal(compass(0), "N");
  assert.equal(compass(244), "WSW");
  assert.equal(compass(359), "N");
  assert.equal(parseClockHours("2026-12-12T09:17"), 9 + 17 / 60);
  assert.equal(parseClockHours("5:27:19 PM"), 17 + 27 / 60);
  assert.equal(parseClockHours(null), null);
});

function fakeData() {
  return {
    place: placeForTimezone("America/Winnipeg"),
    fetchedAt: 0,
    current: {
      time: "2026-12-12T11:00", temperature_2m: -6, apparent_temperature: -13,
      relative_humidity_2m: 55, is_day: 1, precipitation: 0, rain: 0, showers: 0,
      snowfall: 0, weather_code: 61, cloud_cover: 80, pressure_msl: 1001,
      wind_speed_10m: 23, wind_direction_10m: 244, wind_gusts_10m: 46,
    },
    currentUnits: {},
    hourly: {
      time: ["2026-12-12T10:00", "2026-12-12T11:00", "2026-12-12T12:00"],
      cloud_cover_low: [70, 75, 80], cloud_cover_mid: [40, 45, 50],
      cloud_cover_high: [20, 25, 30], visibility: [9000, 8000, 7000],
      wind_speed_80m: [30, 32, 34], wind_speed_120m: [36, 38, 40],
      wind_speed_180m: [55, 58, 60], wind_direction_120m: [250, 255, 260],
      wind_direction_180m: [262, 268, 272], cape: [0, 10, 20],
    },
    hourlyUnits: {},
    daily: {
      time: ["2026-12-12"], sunrise: ["2026-12-12T09:17"], sunset: ["2026-12-12T17:27"],
    },
    dailyUnits: {}, minutely: {}, minutelyUnits: {},
    airCurrent: { uv_index: 0.3, aerosol_optical_depth: 0.04 },
    airCurrentUnits: {}, airHourly: {}, airHourlyUnits: {}, sources: [],
  };
}

test("deriveScene maps API fields to scene weather, with wind shear", () => {
  const scene = deriveScene(fakeData());
  assert.equal(scene.cloudLow, 0.75);
  assert.equal(scene.cloudMid, 0.45);
  assert.equal(scene.cloudHigh, 0.25);
  assert.ok(scene.rainMmH >= 0.7, "coded light rain is visible even at 0 mm reported");
  assert.equal(scene.windKmh, 23);
  assert.ok(scene.windMidKmh > scene.windKmh);
  assert.ok(scene.windHighKmh > scene.windMidKmh);
  assert.ok(scene.windHighDirDeg > scene.windDirDeg, "wind veers with altitude");
  assert.equal(scene.sunriseHours, 9 + 17 / 60);
  assert.equal(scene.visibilityM, 8000);
});

test("override presets and applyOverride", () => {
  const storm = applyOverride(DEFAULT_SCENE_WEATHER, OVERRIDE_PRESETS.Thunderstorm);
  assert.equal(storm.weatherCode, 95);
  assert.equal(storm.thunderstorm, 1);
  assert.ok(storm.rainMmH > 5);
  assert.ok(storm.cloudTotal > 0.95);
  const clear = applyOverride(DEFAULT_SCENE_WEATHER, OVERRIDE_PRESETS.Clear);
  assert.ok(clear.cloudTotal < 0.25);
  assert.equal(clear.rainMmH, 0);
  const fog = applyOverride(DEFAULT_SCENE_WEATHER, OVERRIDE_PRESETS.Fog);
  assert.equal(fog.weatherCode, 45);
  assert.ok(fog.visibilityM < 1000);
});
