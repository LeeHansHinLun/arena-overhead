precision highp float;
precision highp sampler3D;
varying vec2 vUv;

uniform sampler3D uNoise;
uniform sampler2D uWeather;
uniform sampler2D uSkyLUT;
uniform float uFrame;
uniform float uTime;
/* layered cloud cover, 0..1, from the weather feed (or the override) */
uniform float uCoverageLow;
uniform float uCoverageMid;
uniform float uCoverageHigh;
uniform float uAurora;
uniform float uEvolve;
/* advection offsets per layer: integrated wind, sheared with altitude */
uniform vec2 uWindLow;
uniform vec2 uWindMid;
uniform vec2 uWindHigh;
/* unit vectors the wind blows toward, in scene xz (x east, z south) */
uniform vec2 uWindDirLow;
uniform vec2 uWindDirMid;
uniform vec2 uWindDirHigh;
uniform float uWindSpeed;   // km/h at the surface, drives cloud streets
uniform float uCloudDark;   // 0..1 precipitation / overcast darkening
uniform float uStorm;       // 0..1 towering convection
uniform float uFog;         // 0..1
uniform float uHaze;        // 0..1 humidity + aerosol
uniform float uLightning;   // flash intensity, animated on the CPU
uniform vec3 uSunDir;
uniform vec3 uMoonDir;
uniform vec3 uLightDir;
uniform vec3 uLightColor;
uniform vec3 uLightHigh;
uniform vec3 uMoonLight;
uniform vec3 uAmbTop;
uniform vec3 uAmbBot;
uniform vec3 uNightGlow;
//__COMMON__

const float PI = 3.14159265;
const float RC = 3200.0;     // radius the cloud shells curve around
const float CB = 1.7;        // cumulus base
const float CT = 4.3;        // cumulus top
const float MAXD = 85.0;
const float SIGMA = 14.0;
const int STEPS = 44;

float ign(vec2 p) {
  return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
}

float hg(float mu, float g) {
  float g2 = g * g;
  return (1.0 - g2) / (4.0 * PI * pow(max(1.0 + g2 - 2.0 * g * mu, 1e-4), 1.5));
}

vec3 skyLUT(vec3 d) {
  float u = atan(d.x, -d.z) / (2.0 * PI) + 0.5;
  float v = sqrt(clamp(d.y, 0.0, 1.0));
  return textureLod(uSkyLUT, vec2(u, v), 0.0).rgb;
}

float shellHit(float y0, vec3 rd, float r) {
  float b = y0 * rd.y;
  float c = y0 * y0 - r * r;
  return -b + sqrt(max(b * b - c, 0.0));
}

/* Rotate a ground-plane position into a wind frame: x along-wind, y across. */
vec2 windFrame(vec2 p, vec2 dir) {
  return vec2(dot(p, dir), dot(p, vec2(-dir.y, dir.x)));
}

/*
 * Mesoscale organisation of the low cloud field. Real decks are not uniform
 * noise: they cluster into cells and, in a steady wind, stretch into streets
 * aligned with the flow. The coverage field is therefore domain-warped by a
 * broad cluster field, anisotropically stretched along the wind when it is
 * strong, and slowly cross-faded between two offsets so systems grow and
 * decay in place instead of only sliding past.
 */
float coverageField(vec2 ground) {
  vec2 wf = windFrame(ground, uWindDirLow);
  float street = smoothstep(14.0, 42.0, uWindSpeed) * smoothstep(0.95, 0.55, uCoverageLow);
  vec2 stretched = vec2(wf.x * mix(1.0, 0.42, street), wf.y * mix(1.0, 1.65, street));
  vec2 p = mix(ground, stretched, street);

  vec2 wuv = p * 0.0105;
  // slow growth/decay: two readings of the field, cross-faded by uEvolve
  float morph = fract(uEvolve * 0.35);
  vec2 drift = vec2(0.37, 0.71) * floor(uEvolve * 0.35);
  float a1 = textureLod(uWeather, wuv + drift, 0.0).r;
  float a2 = textureLod(uWeather, wuv + drift + vec2(0.37, 0.71), 0.0).r;
  float broad = mix(a1, a2, smoothstep(0.0, 1.0, morph));
  float fine = textureLod(uWeather, wuv * 4.7 + vec2(0.37, 0.71), 0.0).g;
  float cells = textureLod(uWeather, wuv * 1.9 + vec2(0.13, 0.53), 0.0).b;
  // cluster mask: whole districts of sky favour cloud, others stay clear
  float cluster = textureLod(uWeather, ground * 0.0021 + vec2(0.61, 0.19), 0.0).a;
  float field = broad * 0.52 + fine * 0.26 + cells * 0.22;
  field = field * mix(0.72, 1.28, cluster);
  return field;
}

// Single return per function throughout: helper functions are inlined into
// main on the TSL path, where an early return would exit the whole shader.
vec2 cloudDensity(vec3 p, bool detailed) { // (density, height fraction)
  float r = length(p);
  float hf = (r - RC - CB) / (CT - CB);
  float density = 0.0;
  if (hf >= 0.0 && hf <= 1.0 && uCoverageLow >= 0.005) {
  vec3 q = vec3(p.x + uWindLow.x, r - RC, p.z + uWindLow.y);

  float field = coverageField(q.xz);
  float cov = clamp((field - (1.0 - uCoverageLow)) * 2.6 + 0.5, 0.0, 1.0) * 0.92;
  cov = max(cov, smoothstep(0.82, 1.0, uCoverageLow) * 0.96); // true overcast closes over
  if (cov >= 0.02) {

  // flat bases, billowing tops; convection towers higher
  float top = (0.3 + 0.7 * smoothstep(0.3, 0.86, cov)) * mix(0.82, 1.0, uStorm);
  top = clamp(top, 0.12, 1.0);
  float hgrad = smoothstep(0.0, 0.045, hf) * (1.0 - smoothstep(top * 0.25, top, hf));
  if (hgrad >= 0.01) {

  // shape noise is sheared by the wind and rises as it evolves (thermal lift)
  vec2 shear = uWindDirLow * hf * mix(0.15, 0.85, clamp(uWindSpeed / 60.0, 0.0, 1.0));
  vec3 sp = vec3(q.x + shear.x, q.y, q.z + shear.y) * 0.145;
  sp.y += uEvolve;
  sp.xz += vec2(sin(uEvolve * 0.7), cos(uEvolve * 0.6)) * 0.05;
  float base = textureLod(uNoise, sp, 0.0).r;
  float shape = clamp((base * hgrad - (1.0 - cov) * 0.55) / max(cov, 0.05), 0.0, 1.0) * cov;

  if (detailed) {
    vec3 dp = q * 0.83 + vec3(uEvolve * 3.0, -uEvolve * 2.0, uEvolve);
    float det = textureLod(uNoise, dp, 0.0).g * 0.68 + textureLod(uNoise, dp * 3.1, 0.0).g * 0.32;
    float dm = mix(det, 1.0 - det, clamp(hf / top * 2.0, 0.0, 1.0)) * 0.46;
    shape = clamp((shape - dm) / (1.0 - dm), 0.0, 1.0);
  }
  // Stratus deck: as coverage approaches overcast the gaps close entirely,
  // leaving a continuous sheet whose thickness still varies with the field.
  float deck = smoothstep(0.56, 0.94, uCoverageLow);
  if (deck > 0.001) {
    float deckShape = deck * (0.34 + 0.58 * smoothstep(0.12, 0.78, field))
      * smoothstep(0.0, 0.07, hf) * (1.0 - smoothstep(0.42, 0.96, hf));
    shape = max(shape, deckShape);
  }
  if (shape > 0.0) {
    density = clamp(shape * 2.4, 0.0, 1.0) * mix(0.7, 1.2, clamp(hf / top, 0.0, 1.0))
      * mix(0.75, 1.45, uCloudDark);
  }
  }
  }
  }
  return vec2(density, hf);
}

vec4 marchClouds(vec3 rd, float jitter, vec3 skyCol) {
  float y0 = RC + 0.002;
  float t0 = shellHit(y0, rd, RC + CB);
  float t1 = min(shellHit(y0, rd, RC + CT), MAXD);
  vec4 result = vec4(0.0, 0.0, 0.0, 1.0);
  if (t0 < t1 && uCoverageLow >= 0.005) {

  float dt = (t1 - t0) / float(STEPS);
  float t = t0 + dt * jitter;
  vec3 ro = vec3(0.0, y0, 0.0);
  float mu = dot(rd, uLightDir);
  float phase = hg(mu, 0.75) * 0.25 + hg(mu, -0.2) * 0.3 + 0.045;

  vec3 L = vec3(0.0);
  float T = 1.0;
  for (int i = 0; i < STEPS; i++) {
    vec3 p = ro + rd * t;
    vec2 dh = cloudDensity(p, true);
    float hf = dh.y;
    float d = dh.x;
    d *= 1.0 - smoothstep(36.0, MAXD, t);
    if (d > 0.002) {
      float od = 0.0;
      float ls = 0.11;
      float lt = 0.05;
      for (int j = 0; j < 4; j++) {
        od += cloudDensity(p + uLightDir * lt, false).x * ls;
        lt += ls * 0.5;
        ls *= 1.7;
        lt += ls * 0.5;
      }
      float tau = od * SIGMA;
      float beer = max(exp(-tau), 0.7 * exp(tau * -0.25));
      vec3 amb = mix(uAmbBot, uAmbTop, hf) * (0.4 + 0.6 * hf);
      amb *= mix(1.0, 0.62, uCloudDark * (1.0 - hf)); // rain-dark bases
      vec3 S = uLightColor * beer * phase + amb;
      S += vec3(0.72, 0.8, 1.0) * uLightning * (0.35 + 0.65 * hf);
      float grey = dot(S, vec3(0.3333));
      S = mix(S, vec3(grey), uCloudDark * 0.8);
      S *= mix(1.0, 0.74, uCloudDark * (1.0 - hf * 0.55));
      S = mix(S, skyCol, 1.0 - exp(-t * 0.016));
      float a = 1.0 - exp(-d * SIGMA * dt);
      L += T * a * S;
      T *= 1.0 - a;
      if (T < 0.015) { T = 0.0; break; }
    }
    t += dt;
  }
  result = vec4(L, T);
  }
  return result;
}

/* Altocumulus: a cellular mid-level sheet, waved across the wind (undulatus). */
vec4 midClouds(vec3 rd) {
  vec4 result = vec4(0.0);
  if (uCoverageMid >= 0.01) {
  float y0 = RC + 0.002;
  float t = shellHit(y0, rd, RC + 5.9);
  vec2 ground = rd.xz * t + uWindMid;
  vec2 wf = windFrame(ground, uWindDirMid);
  vec2 uv = vec2(wf.x * 0.016, wf.y * 0.030);
  float cells = textureLod(uWeather, uv, 0.0).b;
  float fbm = textureLod(uWeather, uv * 2.3 + vec2(0.31, 0.77), 0.0).g;
  float wave = 0.5 + 0.5 * sin(wf.y * 0.55 + fbm * 5.0);
  float field = cells * 0.55 + fbm * 0.3 + wave * 0.15;
  float m = smoothstep(1.0 - uCoverageMid - 0.16, 1.0 - uCoverageMid + 0.2, field);
  float alpha = m * mix(0.22, 0.62, uCoverageMid) * exp(-t * 0.0075);
  alpha *= smoothstep(0.0, 0.08, rd.y);
  vec3 col = uLightHigh * (0.035 + 0.4 * hg(dot(rd, uSunDir), 0.65))
           + uMoonLight * (0.05 + 0.5 * hg(dot(rd, uMoonDir), 0.65))
           + uAmbTop * mix(0.95, 0.55, uCloudDark)
           + vec3(0.72, 0.8, 1.0) * uLightning * 0.5;
  result = vec4(col, clamp(alpha, 0.0, 0.85));
  }
  return result;
}

/* Cirrus: ice streaks drawn out along the high wind, with falling virga. */
vec4 cirrus(vec3 rd) {
  vec4 result = vec4(0.0);
  if (uCoverageHigh >= 0.01) {
  float y0 = RC + 0.002;
  float tc = shellHit(y0, rd, RC + 10.0);
  vec2 ground = rd.xz * tc + uWindHigh;
  vec2 wf = windFrame(ground, uWindDirHigh);
  float cm = textureLod(uWeather, ground * 0.0025 + 0.5, 0.0).r;
  // long along-wind, narrow across: streaks, slanted by fallstreak shear
  vec2 st = vec2(wf.x * 0.0045, wf.y * 0.021 + wf.x * 0.0016);
  float c1 = textureLod(uWeather, st + vec2(0.0, cm * 0.3), 0.0).g;
  float c2 = textureLod(uWeather, st * vec2(2.2, 3.1) + c1 * 0.15, 0.0).a;
  float field = c1 * 0.65 + c2 * 0.35;
  float ci = smoothstep(1.0 - uCoverageHigh - 0.1, 1.0 - uCoverageHigh + 0.28, field)
           * smoothstep(0.3, 0.75, cm + uCoverageHigh * 0.55);
  float alpha = ci * mix(0.16, 0.5, uCoverageHigh) * exp(-tc * 0.011);
  alpha *= smoothstep(0.0, 0.06, rd.y);
  vec3 col = uLightHigh * (0.03 + 0.45 * hg(dot(rd, uSunDir), 0.7))
           + uMoonLight * (0.05 + 0.6 * hg(dot(rd, uMoonDir), 0.7))
           + uAmbTop * 0.9;
  result = vec4(col, clamp(alpha, 0.0, 0.7));
  }
  return result;
}

vec3 aurora(vec3 rd, float jitter) {
  vec3 acc = vec3(0.0);
  for (int i = 0; i < 10; i++) {
    float fi = float(i) + jitter;
    float hgt = 90.0 + fi * 9.0;
    float t = hgt / (rd.y + 0.12);
    vec2 p = rd.xz * t * 0.0016 + vec2(uTime * 0.0011, 0.0);
    float n = textureLod(uWeather, p, 0.0).r;
    float ridge = 1.0 - abs(n * 2.0 - 1.0);
    float n2 = textureLod(uWeather, p * 4.0 + vec2(0.0, uTime * 0.004), 0.0).g;
    float band = smoothstep(0.86, 1.0, ridge) * smoothstep(0.3, 0.75, n2);
    vec3 c = mix(vec3(0.15, 1.0, 0.45), vec3(0.45, 0.25, 1.0), fi / 10.0);
    acc += c * band * exp(-fi * 0.16);
  }
  return acc * smoothstep(0.02, 0.3, rd.y) * 0.011;
}

void main() {
  vec3 rd0 = camRay(vUv);
  float water = rd0.y < 0.0 ? 1.0 : 0.0;
  vec3 rd = mirrorDir(rd0);
  float jitter = fract(ign(gl_FragCoord.xy) + uFrame * 0.61803398875);

  vec3 sky = skyLUT(rd);
  sky += uNightGlow * (0.75 + 1.6 * pow(1.0 - rd.y, 5.0));

  // humidity / aerosol haze pales the horizon and eats the blue
  float horizon = pow(1.0 - clamp(rd.y, 0.0, 1.0), 3.0);
  vec3 hazeCol = mix(uAmbTop * 1.5, uLightHigh * 0.05 + uAmbTop, 0.5);
  sky = mix(sky, hazeCol, uHaze * horizon * 0.65);
  vec3 haze = sky;

  float cloudiness = clamp(uCoverageLow + uCoverageMid * 0.6 + uCoverageHigh * 0.35, 0.0, 1.0);
  if (uAurora > 0.003) sky += aurora(rd, jitter) * uAurora * (1.0 - cloudiness) * (1.0 - uFog);
  sky += vec3(0.7, 0.78, 1.0) * uLightning * (0.12 + 0.5 * cloudiness);

  vec4 ci = cirrus(rd);
  sky = mix(sky, ci.rgb, ci.a);
  vec4 mid = midClouds(rd);
  sky = mix(sky, mid.rgb, mid.a);

  vec4 cl = marchClouds(rd, jitter, haze);
  vec3 col = sky * cl.a + cl.rgb;
  float T = cl.a * (1.0 - ci.a * 0.85) * (1.0 - mid.a * 0.9);

  // fog: a luminous blanket, thickest toward the horizon
  if (uFog > 0.003) {
    vec3 fogCol = uAmbTop * 2.1 + uLightColor * 0.012 + uMoonLight * 0.25
                + vec3(0.72, 0.8, 1.0) * uLightning * 0.4;
    float f = uFog * clamp(0.62 + 0.38 * horizon, 0.0, 1.0);
    col = mix(col, fogCol, f * 0.92);
    T *= 1.0 - f;
  }

  if (water > 0.5) {
    float F = waterRefl(-rd0.y);
    col = col * F + uAmbTop * 0.04 * (1.0 - F);
    T *= F;
  }
  gl_FragColor = vec4(clamp(col, 0.0, 200.0), clamp(T, 0.0, 1.0));
}
