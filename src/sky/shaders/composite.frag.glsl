
precision highp float;
varying vec2 vUv;
uniform sampler2D uScene;
uniform sampler2D uWeather;
uniform vec3 uSunDir;
uniform vec3 uSunDisc;
uniform vec3 uMoonDir;
uniform vec3 uMoonTint;
uniform float uMoonRadius;
uniform float uMoonGlow;
uniform mat3 uStarRot;
uniform float uStarAmt;
uniform float uExposure;
uniform float uPix;
uniform float uTime;
uniform float uFade;
uniform vec3 uMeteorPos;
uniform vec3 uMeteorDir;
uniform float uMeteorI;
uniform float uMeteorTrail;
/* precipitation, normalised 0..1 on the CPU from mm/h and cm/h */
uniform float uRain;
uniform float uSnow;
uniform float uPrecipSlant; // screen-space lean from the wind
uniform vec3 uPrecipColor;
uniform float uFog;
uniform float uLightning;
//__COMMON__

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float hash13(vec3 p3) {
  p3 = fract(p3 * 0.1031);
  p3 += dot(p3, p3.zyx + 31.32);
  return fract((p3.x + p3.y) * p3.z);
}
vec3 hash33(vec3 p3) {
  p3 = fract(p3 * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yxz + 33.33);
  return fract((p3.xxy + p3.yxx) * p3.zyx);
}

vec3 starLayer(vec3 d, float scale, float thresh, float seed) {
  vec3 p = d * scale + seed;
  vec3 ip = floor(p);
  vec3 fp = p - ip;
  float h = hash13(ip);
  vec3 result = vec3(0.0);
  if (h >= thresh) {
  vec3 o = 0.3 + 0.4 * hash33(ip);
  float dist = length(fp - o);
  float m = (h - thresh) / (1.0 - thresh);
  float rad = max(0.03 + 0.05 * m, 1.4 * uPix * scale);
  float s = clamp(1.0 - dist / rad, 0.0, 1.0);
  s = s * s * s;
  float tw = 0.72 + 0.28 * sin(uTime * (1.2 + h * 4.0) + h * 97.0);
  vec3 tint = mix(vec3(1.0, 0.8, 0.62), vec3(0.68, 0.8, 1.0), hash13(ip + 3.7));
  result = tint * s * (0.25 + 2.2 * m * m * m) * tw;
  }
  return result;
}

vec3 milkyWay(vec3 sd) {
  const vec3 nmw = vec3(0.3509, 0.2506, 0.9023);
  float b = dot(sd, nmw);
  vec3 e1 = normalize(cross(nmw, vec3(0.0, 1.0, 0.0)));
  vec3 e2 = cross(nmw, e1);
  float along = atan(dot(sd, e1), dot(sd, e2));
  vec2 uv = vec2(along * 0.63662, b * 1.4);
  float n1 = textureLod(uWeather, uv, 0.0).g;
  float n2 = textureLod(uWeather, uv * vec2(2.0, 2.3) + 0.4, 0.0).r;
  float band = exp(-b * b * 22.0);
  float glow = band * (0.3 + 1.4 * smoothstep(0.3, 0.9, n1 * 0.6 + n2 * 0.4));
  float lanes = smoothstep(0.45, 0.75, textureLod(uWeather, uv * vec2(1.0, 1.3) + 0.17, 0.0).a) * exp(-b * b * 90.0);
  glow *= 1.0 - 0.7 * lanes;
  return mix(vec3(0.42, 0.52, 1.0), vec3(1.0, 0.72, 0.62), n2) * glow;
}

vec4 moon(vec3 rd) { // (colour, disc mask)
  vec4 result = vec4(0.0);
  if (dot(rd, uMoonDir) >= 0.985) {
  vec3 mu = normalize(cross(vec3(0.0, 1.0, 0.001), uMoonDir));
  vec3 mv = cross(uMoonDir, mu);
  vec2 q = vec2(dot(rd, mu), dot(rd, mv)) / sin(uMoonRadius);
  float r = length(q);
  float aa = 1.5 * uPix / uMoonRadius;
  float mask = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, r);
  if (mask > 0.0) {
  float z = sqrt(max(1.0 - r * r, 0.0));
  vec3 n = q.x * mu + q.y * mv - z * uMoonDir;
  float lit = smoothstep(-0.04, 0.22, dot(n, uSunDir));
  float tex = textureLod(uWeather, q * 0.11 + 0.3, 0.0).r * 0.6 + textureLod(uWeather, q * 0.37 + 0.7, 0.0).g * 0.4;
  float albedo = 0.55 + 0.45 * smoothstep(0.28, 0.75, tex);
  result = vec4(uMoonTint * albedo * (lit * (0.72 + 0.28 * z) + 0.018) * mask, mask);
  }
  }
  return result;
}

vec3 aces(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

void main() {
  vec3 rd0 = camRay(vUv);
  float water = rd0.y < 0.0 ? 1.0 : 0.0;
  vec3 rd = mirrorDir(rd0);
  vec4 scene = texture2D(uScene, vUv);
  vec3 col = scene.rgb;
  float T = scene.a;
  vec3 beyond = vec3(0.0);

  // sun
  float smu = dot(rd, uSunDir);
  if (smu > 0.0) {
    float sa = length(cross(rd, uSunDir));
    float aa = 1.5 * uPix;
    float disc = 1.0 - smoothstep(0.0125 - aa, 0.0125 + aa, sa);
    beyond += uSunDisc * (disc + 0.16 * exp(-sa * sa * 1800.0) + 0.01 * exp(-sa * sa * 130.0));
  }

  // moon
  vec4 moonCol = moon(rd);
  float moonMask = moonCol.a;
  beyond += moonCol.rgb;
  float ma = length(cross(rd, uMoonDir));
  if (dot(rd, uMoonDir) > 0.0) {
    beyond += uMoonTint * uMoonGlow * (0.10 * exp(-ma * ma * 700.0) + 0.022 * exp(-ma * ma * 40.0));
  }

  // stars
  if (uStarAmt > 0.0005) {
    vec3 sd = uStarRot * rd;
    vec3 st = starLayer(sd, 58.0, 0.55, 0.0) + 0.55 * starLayer(sd, 131.0, 0.72, 17.3);
    st += milkyWay(sd) * 0.06;
    beyond += st * uStarAmt * (1.0 - moonMask) * smoothstep(0.0, 0.22, rd.y + 0.04);
  }

  // meteor: a short, thin streak with a bright head and a fading tail
  if (uMeteorI > 0.001 && dot(rd, uMeteorPos) > 0.8) {
    vec3 dl = rd - uMeteorPos;
    float along = dot(dl, uMeteorDir);
    float perp = length(dl - along * uMeteorDir);
    float w = max(0.0006, 0.9 * uPix);
    float trailLen = uMeteorTrail;
    float body = smoothstep(-trailLen, -trailLen * 0.25, along) * step(along, 0.0);
    float taper = exp(along * 26.0);
    float core = 1.0 - smoothstep(0.0, w, perp);
    float halo = exp(-(perp * perp) / (w * w * 10.0)) * 0.4;
    float head = exp(-dot(dl, dl) / (w * w * 4.0));
    float flicker = 0.85 + 0.15 * sin(uTime * 47.0 + along * 260.0);
    vec3 mcol = vec3(0.88, 0.94, 1.0) * (core * 1.4 + halo * 0.7) * body * taper
              + vec3(1.0) * head * 0.9;
    beyond += mcol * uMeteorI * flicker;
  }

  col += beyond * T;

  // sun and moon glitter on the water, only where the reflected sky is clear
  if (water > 0.5) {
    float inv = 1.0 / max(-rd0.y, 0.02);
    vec2 gp = rd0.xz * inv;
    gp += 0.35 * sin(gp.yx * 0.63 + uWaterTime * 0.21);
    vec2 g = waterGrad(gp, uWaterTime) * 0.02 * exp(-inv * 0.05);
    vec3 wn = normalize(vec3(g.x, 1.0, g.y));
    vec3 rv = reflect(rd0, wn);
    float sg = pow(max(dot(rv, uSunDir), 0.0), 800.0);
    float mg = pow(max(dot(rv, uMoonDir), 0.0), 1200.0);
    col += (uSunDisc * sg * 1.4 + uMoonTint * uMoonGlow * mg * 2.0) * T;
  }

  // precipitation: three depth layers of streaks / flakes, leaning with the wind.
  // Drawn in screen space, in front of the sky but behind nothing else.
  if (uRain > 0.003) {
    float rainA = 0.0;
    for (int i = 0; i < 3; i++) {
      float fi = float(i);
      float depth = 1.0 - fi * 0.28;
      vec2 p = vec2(vUv.x * uAspect + uPrecipSlant * (1.0 - vUv.y) * depth, vUv.y);
      float cols = mix(115.0, 52.0, fi);
      float colId = floor(p.x * cols);
      float h = hash12(vec2(colId, fi * 17.0));
      float fall = fract(p.y * mix(2.6, 1.5, fi) + uTime * mix(1.5, 0.85, fi) * (0.75 + h * 0.5) + h * 7.0);
      float streak = smoothstep(0.14, 0.0, abs(fract(p.x * cols) - 0.5));
      float body = smoothstep(0.0, 0.05, fall) * smoothstep(0.3, 0.12, fall);
      rainA += streak * body * step(h, uRain * 0.62) * depth;
    }
    rainA = clamp(rainA, 0.0, 1.0) * mix(0.05, 0.3, uRain);
    col = mix(col, uPrecipColor, rainA);
    col += uPrecipColor * rainA * 0.18;
  }
  if (uSnow > 0.003) {
    float snowA = 0.0;
    for (int i = 0; i < 3; i++) {
      float fi = float(i);
      float scale = mix(46.0, 20.0, fi);
      vec2 p = vec2(vUv.x * uAspect, vUv.y);
      p.x += uPrecipSlant * 0.35 * (1.0 - vUv.y) + sin(uTime * (0.5 + fi * 0.23) + vUv.y * 9.0) * 0.006;
      p.y += uTime * mix(0.055, 0.028, fi);
      vec2 cell = floor(p * scale);
      float h = hash12(cell + fi * 31.0);
      vec2 centre = vec2(h, fract(h * 7.31)) + vec2(sin(uTime * (0.8 + h) + h * 40.0) * 0.16, 0.0);
      float d = length(fract(p * scale) - centre);
      float flake = smoothstep(mix(0.07, 0.15, h), 0.015, d) * step(h, uSnow * 0.62);
      snowA += flake * (1.0 - fi * 0.25);
    }
    snowA = clamp(snowA, 0.0, 1.0) * mix(0.14, 0.5, uSnow);
    col = mix(col, uPrecipColor * 1.25, snowA);
  }
  if (uFog > 0.003 && water < 0.5) {
    float horizon = pow(1.0 - clamp(rd.y, 0.0, 1.0), 2.0);
    col = mix(col, uPrecipColor * 0.9, uFog * horizon * 0.35);
  }
  col += vec3(0.72, 0.8, 1.0) * uLightning * 0.22;

  col = aces(col * uExposure);
  float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
  col = mix(vec3(l), col, 1.24);
  col += vec3(0.012, 0.0, 0.03) * (1.0 - l) * (1.0 - l);
  col = pow(max(col, 0.0), vec3(1.0 / 2.2));

  vec2 vg = vUv - 0.5;
  col *= 1.0 - dot(vg, vg) * 0.32;
  float n = hash12(gl_FragCoord.xy + fract(uTime * 0.37) * 211.0);
  col += (n - 0.5) * (2.6 / 255.0);
  gl_FragColor = vec4(col * uFade, 1.0);
}
