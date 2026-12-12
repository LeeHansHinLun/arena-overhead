
precision highp float;
precision highp sampler3D;
varying vec2 vUv;

uniform sampler3D uNoise;
uniform sampler2D uWeather;
uniform sampler2D uSkyLUT;
uniform float uFrame;
uniform float uTime;
uniform float uCoverage;
uniform float uCirrus;
uniform float uAurora;
uniform float uEvolve;
uniform vec2 uWind;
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

float cloudDensity(vec3 p, out float hf, bool detailed) {
  float r = length(p);
  hf = (r - RC - CB) / (CT - CB);
  if (hf < 0.0 || hf > 1.0) return 0.0;
  vec3 q = vec3(p.x + uWind.x, r - RC, p.z + uWind.y);

  vec2 wuv = q.xz * 0.0105;
  float w1 = textureLod(uWeather, wuv, 0.0).r;
  float w2 = textureLod(uWeather, wuv * 4.7 + vec2(0.37, 0.71), 0.0).g;
  float c = w1 * 0.65 + w2 * 0.35;
  float cov = clamp((c - (1.0 - uCoverage)) * 2.6 + 0.5, 0.0, 1.0) * 0.86;
  if (cov < 0.02) return 0.0;

  float top = 0.3 + 0.7 * smoothstep(0.3, 0.86, cov);
  float hgrad = smoothstep(0.0, 0.08, hf) * (1.0 - smoothstep(top * 0.25, top, hf));
  if (hgrad < 0.01) return 0.0;

  vec3 sp = q * 0.145;
  sp.x += q.y * 0.02;
  sp.y += uEvolve;
  float base = textureLod(uNoise, sp, 0.0).r;
  float shape = clamp((base * hgrad - (1.0 - cov)) / cov, 0.0, 1.0) * cov;
  if (shape <= 0.0) return 0.0;

  if (detailed) {
    vec3 dp = q * 0.83 + vec3(uEvolve * 3.0, -uEvolve * 2.0, uEvolve);
    float det = textureLod(uNoise, dp, 0.0).g * 0.68 + textureLod(uNoise, dp * 3.1, 0.0).g * 0.32;
    float dm = mix(det, 1.0 - det, clamp(hf / top * 2.0, 0.0, 1.0)) * 0.46;
    shape = clamp((shape - dm) / (1.0 - dm), 0.0, 1.0);
  }
  return clamp(shape * 2.4, 0.0, 1.0) * mix(0.7, 1.2, clamp(hf / top, 0.0, 1.0));
}

vec4 marchClouds(vec3 rd, float jitter, vec3 skyCol) {
  float y0 = RC + 0.002;
  float t0 = shellHit(y0, rd, RC + CB);
  float t1 = min(shellHit(y0, rd, RC + CT), MAXD);
  if (t0 >= t1) return vec4(0.0, 0.0, 0.0, 1.0);

  float dt = (t1 - t0) / float(STEPS);
  float t = t0 + dt * jitter;
  vec3 ro = vec3(0.0, y0, 0.0);
  float mu = dot(rd, uLightDir);
  float phase = hg(mu, 0.75) * 0.25 + hg(mu, -0.2) * 0.3 + 0.045;

  vec3 L = vec3(0.0);
  float T = 1.0;
  for (int i = 0; i < STEPS; i++) {
    vec3 p = ro + rd * t;
    float hf;
    float d = cloudDensity(p, hf, true);
    d *= 1.0 - smoothstep(36.0, MAXD, t);
    if (d > 0.002) {
      float od = 0.0;
      float ls = 0.11;
      float lt = 0.05;
      float lh;
      for (int j = 0; j < 4; j++) {
        od += cloudDensity(p + uLightDir * lt, lh, false) * ls;
        lt += ls * 0.5;
        ls *= 1.7;
        lt += ls * 0.5;
      }
      float tau = od * SIGMA;
      float beer = max(exp(-tau), 0.7 * exp(-0.25 * tau));
      vec3 amb = mix(uAmbBot, uAmbTop, hf) * (0.4 + 0.6 * hf);
      vec3 S = uLightColor * beer * phase + amb;
      S = mix(S, skyCol, 1.0 - exp(-t * 0.016));
      float a = 1.0 - exp(-d * SIGMA * dt);
      L += T * a * S;
      T *= 1.0 - a;
      if (T < 0.015) { T = 0.0; break; }
    }
    t += dt;
  }
  return vec4(L, T);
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
  float water;
  vec3 rd = mirrorDir(rd0, water);
  float jitter = fract(ign(gl_FragCoord.xy) + uFrame * 0.61803398875);

  vec3 sky = skyLUT(rd);
  sky += uNightGlow * (0.75 + 1.6 * pow(1.0 - rd.y, 5.0));
  vec3 haze = sky;

  if (uAurora > 0.003) sky += aurora(rd, jitter) * uAurora;

  // cirrus: a thin sheet far above the cumulus
  float y0 = RC + 0.002;
  float tc = shellHit(y0, rd, RC + 10.0);
  vec2 cuv = (rd.xz * tc + uWind * 1.6) * 0.011;
  float cm = textureLod(uWeather, cuv * 0.23 + 0.5, 0.0).r;
  vec2 st = cuv * vec2(0.55, 1.9);
  float c1 = textureLod(uWeather, st + vec2(0.0, cm * 0.3), 0.0).g;
  float c2 = textureLod(uWeather, st * 2.7 + c1 * 0.15, 0.0).a;
  float ci = smoothstep(0.5, 0.98, c1 * 0.65 + c2 * 0.35) * smoothstep(0.42, 0.8, cm + uCirrus - 0.5);
  float ca = ci * 0.5 * exp(-tc * 0.011);
  vec3 cc = uLightHigh * (0.03 + 0.45 * hg(dot(rd, uSunDir), 0.7))
          + uMoonLight * (0.05 + 0.6 * hg(dot(rd, uMoonDir), 0.7))
          + uAmbTop * 0.9;
  sky = mix(sky, cc, ca);

  vec4 cl = marchClouds(rd, jitter, haze);
  vec3 col = sky * cl.a + cl.rgb;
  float T = cl.a * (1.0 - ca * 0.85);

  if (water > 0.5) {
    float F = waterRefl(-rd0.y);
    col = col * F + uAmbTop * 0.04 * (1.0 - F);
    T *= F;
  }
  gl_FragColor = vec4(clamp(col, 0.0, 200.0), clamp(T, 0.0, 1.0));
}
