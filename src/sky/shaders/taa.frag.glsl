
precision highp float;
varying vec2 vUv;
uniform sampler2D uCurrent;
uniform sampler2D uHistory;
uniform vec3 uPrevRight;
uniform vec3 uPrevUp;
uniform vec3 uPrevFwd;
uniform float uPrevTanFov;
uniform float uBlend;
uniform vec2 uTexel;
//__COMMON__

void main() {
  vec4 cur = texture2D(uCurrent, vUv);
  vec3 rd = camRay(vUv);
  float z = dot(rd, uPrevFwd);
  vec2 puv = vec2(dot(rd, uPrevRight) / (z * uPrevTanFov * uAspect), dot(rd, uPrevUp) / (z * uPrevTanFov)) * 0.5 + 0.5;
  if (uBlend >= 1.0 || z <= 0.0 || puv.x < 0.0 || puv.x > 1.0 || puv.y < 0.0 || puv.y > 1.0) {
    gl_FragColor = cur;
    return;
  }
  vec4 hist = texture2D(uHistory, puv);
  vec4 a = texture2D(uCurrent, vUv + vec2(uTexel.x, 0.0));
  vec4 b = texture2D(uCurrent, vUv - vec2(uTexel.x, 0.0));
  vec4 c = texture2D(uCurrent, vUv + vec2(0.0, uTexel.y));
  vec4 d = texture2D(uCurrent, vUv - vec2(0.0, uTexel.y));
  vec4 mn = min(cur, min(min(a, b), min(c, d)));
  vec4 mx = max(cur, max(max(a, b), max(c, d)));
  vec4 pad = (mx - mn) * 0.3 + 0.002;
  hist = clamp(hist, mn - pad, mx + pad);
  gl_FragColor = mix(hist, cur, uBlend);
}
