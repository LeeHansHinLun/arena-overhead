
uniform vec3 uCamRight;
uniform vec3 uCamUp;
uniform vec3 uCamFwd;
uniform float uTanFov;
uniform float uAspect;
uniform float uWaterTime;
uniform float uWaterRough; // 0 glassy .. 1 storm-whipped, from the wind

vec3 camRay(vec2 uv) {
  vec2 p = uv * 2.0 - 1.0;
  return normalize(uCamFwd + p.x * uAspect * uTanFov * uCamRight + p.y * uTanFov * uCamUp);
}

vec2 waterGrad(vec2 p, float t) {
  vec2 g = vec2(0.0);
  vec2 d;
  d = vec2(0.80, 0.60);   g += d * cos(dot(p, d) * 1.7 + t * 0.9);
  d = vec2(-0.45, 0.89);  g += d * 0.8 * cos(dot(p, d) * 3.1 - t * 1.3);
  d = vec2(0.28, -0.96);  g += d * 0.6 * cos(dot(p, d) * 5.7 + t * 1.9);
  d = vec2(-0.93, -0.37); g += d * 0.45 * cos(dot(p, d) * 9.3 + t * 2.6);
  return g;
}

// No out parameters anywhere: the GLSL->TSL transpiler does not propagate
// them, so callers derive side values themselves (water = rd.y < 0 ? 1 : 0).
vec3 mirrorDir(vec3 rd) {
  float inv = 1.0 / max(-rd.y, 0.004);
  vec2 p = rd.xz * inv;
  float t = uWaterTime;
  p += 0.35 * sin(p.yx * 0.63 + t * 0.21);
  vec2 g = waterGrad(p * mix(0.7, 1.9, uWaterRough), t * mix(0.7, 1.8, uWaterRough)) * mix(0.008, 0.055, uWaterRough) * exp(-inv * 0.05);
  vec3 n = normalize(vec3(g.x, 1.0, g.y));
  vec3 r = reflect(rd, n);
  r.y = abs(r.y) + 0.0015;
  return rd.y >= 0.0 ? rd : normalize(r);
}

float waterRefl(float cy) {
  return mix(0.44, 0.95, pow(1.0 - clamp(cy, 0.0, 1.0), 4.0));
}
