
precision highp float;
varying vec2 vUv;
uniform vec3 uSunDir;

const float PI = 3.14159265;
const float RP = 6371.0;
const float RA = 6471.0;
const float HR = 8.0;
const float HM = 1.2;
const vec3 BR = vec3(5.5e-3, 13.0e-3, 22.4e-3);
const float BM = 8e-3;
const vec3 BO = vec3(0.65e-3, 1.881e-3, 0.085e-3);
const float G = 0.76;
const float ISUN = 22.0;

float exitDist(vec3 p, vec3 d) {
  float b = dot(p, d);
  float c = dot(p, p) - RA * RA;
  return -b + sqrt(max(b * b - c, 0.0));
}
float oz(float h) { return max(0.0, 1.0 - abs(h - 25.0) / 15.0); }

void main() {
  float phi = (vUv.x - 0.5) * 2.0 * PI;
  float y = vUv.y * vUv.y;
  float hz = sqrt(max(1.0 - y * y, 0.0));
  vec3 rd = vec3(sin(phi) * hz, y, -cos(phi) * hz);
  vec3 ro = vec3(0.0, RP + 0.3, 0.0);
  float L = exitDist(ro, rd);

  const int N = 20;
  const int M = 6;
  vec3 sumR = vec3(0.0);
  vec3 sumM = vec3(0.0);
  float odR = 0.0, odM = 0.0, odO = 0.0, tPrev = 0.0;

  for (int i = 0; i < N; i++) {
    float f = float(i + 1) / float(N);
    float t1 = L * f * f;
    // assignment form (not initialisers) so these become shader variables:
    // on the TSL path an initialiser is a lazy expression, re-evaluated
    // after tPrev has already been updated below
    float ds; ds = t1 - tPrev;
    float t; t = tPrev + 0.5 * ds;
    tPrev = t1;
    vec3 p = ro + rd * t;
    float h = max(length(p) - RP, 0.0);
    float dR = exp(-h / HR) * ds;
    float dM = exp(-h / HM) * ds;
    odR += dR; odM += dM; odO += oz(h) * ds;

    float L2 = exitDist(p, uSunDir);
    float jR = 0.0, jM = 0.0, jO = 0.0, sPrev = 0.0;
    for (int j = 0; j < M; j++) {
      float g = float(j + 1) / float(M);
      float s1 = L2 * g * g;
      float dss; dss = s1 - sPrev;
      float s; s = sPrev + 0.5 * dss;
      sPrev = s1;
      float hj = max(length(p + uSunDir * s) - RP, -40.0);
      jR += exp(-hj / HR) * dss;
      jM += exp(-hj / HM) * dss;
      jO += oz(max(hj, 0.0)) * dss;
    }
    vec3 att = exp(-(BR * (odR + jR) + BM * 1.1 * (odM + jM) + BO * (odO + jO)));
    sumR += dR * att;
    sumM += dM * att;
  }

  float mu = dot(rd, uSunDir);
  float pR = 3.0 / (16.0 * PI) * (1.0 + mu * mu);
  float g2 = G * G;
  float pM = 3.0 / (8.0 * PI) * ((1.0 - g2) * (1.0 + mu * mu)) / ((2.0 + g2) * pow(1.0 + g2 - 2.0 * G * mu, 1.5));
  vec3 col = ISUN * (pR * BR * sumR + pM * BM * sumM);
  gl_FragColor = vec4(min(col, vec3(200.0)), 1.0);
}
