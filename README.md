# Overhead

A living sky: real weather, real sun and moon, layered clouds, rain, snow,
fog, lightning, birds, meteors and ambience — rendered with Three.js.

## Weather and location

Your approximate location is derived from your browser's IANA time zone.
No geolocation permission is requested and no precise position is ever used;
coordinates are the time zone's representative city, rounded to two decimal
places.

Weather is aggregated from free, key-less APIs:

- [Open-Meteo forecast](https://open-meteo.com/) — current, 15-minute,
  hourly and 7-day conditions, layered cloud cover, wind at several
  altitudes, radiation, soil, CAPE and more
- [Open-Meteo air quality](https://open-meteo.com/en/docs/air-quality-api) —
  AQI, particulates, gases, UV, pollen
- [Open-Meteo geocoding](https://open-meteo.com/en/docs/geocoding-api) —
  only to resolve time zones missing from the built-in city table
- [sunrise-sunset.org](https://sunrise-sunset.org/api) — twilights, solar noon
- [wttr.in](https://wttr.in/) — second opinion, moon phase and moonrise/set

The scene follows the data: low/mid/high cloud decks advect with wind shear
between altitudes, precipitation and fog render in the composite pass,
thunderstorms flash, and the ambience layers (wind, drone, bells, nature,
rain) can each be toggled independently.

Click the weather chip (or press `W`) for the full panel. Its override
section is for testing: condition presets, sliders, a time-zone override,
and reset back to live weather. URL parameters work too:
`?tz=Europe/London&weather=Rain&hour=15`.

## Rendering

Shaders are written in GLSL under `src/sky/shaders/` and that is the source
of truth. On the primary path they are transpiled to TSL with the Three.js
transpiler addon and run on WebGPU; if no WebGPU adapter is available the
same GLSL runs directly on WebGL. Force a path with `?backend=webgpu` or
`?backend=webgl`.

Zoom with the wheel, pinch, `+`/`-`, or double-click — down to a 6° field
of view for cloud detail, birds and the moon's face. `0` resets.

## Develop

```sh
npm ci
npm run dev
npm test        # weather module unit tests
npm run build   # typecheck + single-file bundle
```
