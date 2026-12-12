import * as THREE from "three";
import { GLSL, buildBirdMaterials } from "./tsl";
import type { Backend } from "./engine";

interface BirdMaterial {
  material: THREE.Material;
  uniforms: Record<string, { value: any }>;
}

const MAX = 72;
const SIZES = [1, 3, 5, 9, 13, 19, 27, 40, 64];

function birdShape(): Float32Array {
  // x: wingspan, z: nose to tail. The vertex shader folds the wings at |x| = 0.5.
  const tris: number[] = [];
  const tri = (a: number[], b: number[], c: number[]) => tris.push(a[0], 0, a[1], b[0], 0, b[1], c[0], 0, c[1]);

  const nose = [0, 0.55], sl = [-0.07, 0.15], sr = [0.07, 0.15];
  const hl = [-0.05, -0.3], hr = [0.05, -0.3], tl = [-0.11, -0.62], tr = [0.11, -0.62];
  tri(nose, sl, sr);
  tri(sl, hl, sr);
  tri(sr, hl, hr);
  tri(hl, tl, hr);
  tri(hr, tl, tr);

  for (const s of [1, -1]) {
    const A = [0.06 * s, 0.22], B = [0.06 * s, -0.14];
    const C = [0.5 * s, 0.3], D = [0.5 * s, -0.02];
    const E = [0.85 * s, 0.2], F = [0.8 * s, -0.08], T = [1.2 * s, -0.12];
    tri(A, C, B);
    tri(B, C, D);
    tri(C, E, D);
    tri(D, E, F);
    tri(E, T, F);
  }
  return new Float32Array(tris);
}

const gauss = () => (Math.random() + Math.random() + Math.random() - 1.5) / 1.5;

/** One flock crossing the view along a shallow curve, then gone. */
export class Flock {
  readonly group = new THREE.Group();
  active = false;

  private geometry = new THREE.InstancedBufferGeometry();
  private material: BirdMaterial;
  private mirrorMaterial: BirdMaterial;
  private iPos = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 3), 3);
  private iDir = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 3), 3);
  private iFlap = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 3), 3);

  private count = 0;
  private offsets = new Float32Array(MAX * 3);
  private seeds = new Float32Array(MAX * 4);
  private prev = new Float32Array(MAX * 3);
  private p0 = new THREE.Vector3();
  private p1 = new THREE.Vector3();
  private p2 = new THREE.Vector3();
  private progress = 0;
  private rate = 0;
  private clock = 0;
  private visibility = 1;

  private center = new THREE.Vector3();
  private tangent = new THREE.Vector3();
  private right = new THREE.Vector3();
  private upv = new THREE.Vector3();
  private tmp = new THREE.Vector3();

  constructor(backend: Backend) {
    this.geometry.setAttribute("position", new THREE.BufferAttribute(birdShape(), 3));
    for (const a of [this.iPos, this.iDir, this.iFlap]) a.setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute("iPos", this.iPos);
    this.geometry.setAttribute("iDir", this.iDir);
    this.geometry.setAttribute("iFlap", this.iFlap);
    this.geometry.instanceCount = 0;

    if (backend === "webgpu") {
      // uniforms go in before transpilation so the TSL nodes capture these objects
      const normalUniforms = {
        uMirror: { value: 1 },
        uAlpha: { value: 0 },
        uColor: { value: new THREE.Vector3(0.035, 0.04, 0.055) },
      };
      const mirrorUniforms = {
        uMirror: { value: -1 },
        uAlpha: { value: 0 },
        uColor: { value: new THREE.Vector3(0.035, 0.04, 0.055) },
      };
      const mats = buildBirdMaterials(normalUniforms, mirrorUniforms);
      this.material = { material: mats.normal.material, uniforms: mats.normal.uniforms };
      this.mirrorMaterial = { material: mats.mirrored.material, uniforms: mats.mirrored.uniforms };
    } else {
      const make = (mirror: number): BirdMaterial => {
        const material = new THREE.ShaderMaterial({
          vertexShader: GLSL.birdVert,
          fragmentShader: GLSL.birdFrag,
          uniforms: {
            uMirror: { value: mirror },
            uAlpha: { value: 0 },
            uColor: { value: new THREE.Color(0.035, 0.04, 0.055) },
          },
          transparent: true,
          depthTest: false,
          depthWrite: false,
          side: THREE.DoubleSide,
        });
        return { material, uniforms: material.uniforms };
      };
      this.material = make(1);
      this.mirrorMaterial = make(-1);
    }

    for (const m of [this.mirrorMaterial, this.material]) {
      const mesh = new THREE.Mesh(this.geometry, m.material);
      mesh.frustumCulled = false;
      this.group.add(mesh);
    }
    this.group.visible = false;
  }

  /** `yaw` is the compass heading the viewer faces, `hfov` the horizontal field of view. */
  spawn(yaw: number, hfov: number) {
    const side = Math.random() < 0.5 ? -1 : 1;
    const sweep = hfov * 0.5 + 0.5;
    const at = (az: number, r: number, h: number, out: THREE.Vector3) =>
      out.set(Math.sin(az) * r, h, -Math.cos(az) * r);

    const r0 = 170 + Math.random() * 260;
    const r2 = r0 * (0.7 + Math.random() * 0.7);
    const h0 = 45 + Math.random() * 130;
    const h2 = Math.max(35, h0 + (Math.random() - 0.4) * 90);
    at(yaw - side * sweep, r0, h0, this.p0);
    at(yaw + side * sweep, r2, h2, this.p2);
    at(yaw + (Math.random() - 0.5) * 0.5, (r0 + r2) * 0.5 * (0.75 + Math.random() * 0.6), (h0 + h2) * 0.5 + (Math.random() - 0.3) * 50, this.p1);

    const length = this.p0.distanceTo(this.p1) + this.p1.distanceTo(this.p2);
    this.rate = (13 + Math.random() * 6) / length;
    this.progress = 0;
    this.clock = Math.random() * 100;

    // usually a proper flock, now and then a straggler or two
    const pick = Math.random() < 0.14 ? Math.floor(Math.random() * 2) : 2 + Math.floor(Math.pow(Math.random(), 1.4) * 7);
    this.count = Math.min(MAX, SIZES[pick]);
    const skein = this.count >= 5 && this.count <= 27 && Math.random() < 0.6;
    const spread = Math.sqrt(this.count / 16);

    for (let i = 0; i < this.count; i++) {
      const o = i * 3;
      if (skein) {
        const k = Math.ceil(i / 2);
        const s = i % 2 ? 1 : -1;
        this.offsets[o] = s * k * 3.4 + gauss() * 0.5;
        this.offsets[o + 1] = gauss() * 0.7;
        this.offsets[o + 2] = -k * 2.9 + gauss() * 0.6;
      } else {
        this.offsets[o] = gauss() * 13 * spread;
        this.offsets[o + 1] = gauss() * 5 * spread;
        this.offsets[o + 2] = gauss() * 19 * spread;
      }
      const s4 = i * 4;
      this.seeds[s4] = Math.random() * 6.283;
      this.seeds[s4 + 1] = 0.5 + Math.random() * 0.6;
      this.seeds[s4 + 2] = 15 + Math.random() * 5;   // wingbeat, rad/s
      this.seeds[s4 + 3] = 1.25 + Math.random() * 0.5; // size, m (half wingspan)
      this.iFlap.array[o] = Math.random() * 6.283;
    }

    this.geometry.instanceCount = this.count;
    this.active = true;
    this.group.visible = true;
    this.place(0, true);
  }

  setVisibility(v: number) {
    this.visibility = v;
  }

  update(dt: number) {
    if (!this.active) return;
    this.progress += this.rate * dt;
    this.clock += dt;
    if (this.progress >= 1) {
      this.active = false;
      this.group.visible = false;
      return;
    }
    this.place(dt, false);
  }

  private place(dt: number, first: boolean) {
    const t = this.progress;
    const it = 1 - t;
    this.center
      .copy(this.p0).multiplyScalar(it * it)
      .addScaledVector(this.p1, 2 * it * t)
      .addScaledVector(this.p2, t * t);
    this.tangent
      .copy(this.p1).sub(this.p0).multiplyScalar(2 * it)
      .addScaledVector(this.tmp.copy(this.p2).sub(this.p1), 2 * t)
      .normalize();
    this.right.crossVectors(this.tangent, this.tmp.set(0, 1, 0)).normalize();
    this.upv.crossVectors(this.right, this.tangent);

    const pos = this.iPos.array as Float32Array;
    const dir = this.iDir.array as Float32Array;
    const flap = this.iFlap.array as Float32Array;
    const c = this.clock;

    for (let i = 0; i < this.count; i++) {
      const o = i * 3, s = i * 4;
      const ph = this.seeds[s], w = this.seeds[s + 1];
      const ox = this.offsets[o] + Math.sin(c * 0.31 * w + ph) * 1.6;
      const oy = this.offsets[o + 1] + Math.sin(c * 0.43 * w + ph * 1.7) * 1.1;
      const oz = this.offsets[o + 2] + Math.sin(c * 0.23 * w + ph * 2.3) * 2.2;

      const x = this.center.x + this.right.x * ox + this.upv.x * oy + this.tangent.x * oz;
      const y = this.center.y + this.right.y * ox + this.upv.y * oy + this.tangent.y * oz;
      const z = this.center.z + this.right.z * ox + this.upv.z * oy + this.tangent.z * oz;

      if (first) {
        dir[o] = this.tangent.x; dir[o + 1] = this.tangent.y; dir[o + 2] = this.tangent.z;
      } else {
        const dx = x - this.prev[o], dy = y - this.prev[o + 1], dz = z - this.prev[o + 2];
        const len = Math.hypot(dx, dy, dz);
        if (len > 1e-5) {
          const k = Math.min(1, dt * 6);
          dir[o] += (dx / len - dir[o]) * k;
          dir[o + 1] += (dy / len - dir[o + 1]) * k;
          dir[o + 2] += (dz / len - dir[o + 2]) * k;
        }
      }
      this.prev[o] = x; this.prev[o + 1] = y; this.prev[o + 2] = z;
      pos[o] = x; pos[o + 1] = y; pos[o + 2] = z;

      // every so often a bird stops beating and glides
      const glide = Math.sin(c * 0.37 * w + ph * 3.1);
      const amp = 0.3 + 0.7 * Math.min(1, Math.max(0, (glide + 0.55) * 2.5));
      flap[o] += dt * this.seeds[s + 2] * (0.55 + 0.45 * amp);
      flap[o + 1] = amp;
      flap[o + 2] = this.seeds[s + 3];
    }
    this.iPos.needsUpdate = true;
    this.iDir.needsUpdate = true;
    this.iFlap.needsUpdate = true;

    const edge = Math.min(1, t * 12, (1 - t) * 12);
    const alpha = edge * this.visibility;
    this.material.uniforms.uAlpha.value = 0.94 * alpha;
    this.mirrorMaterial.uniforms.uAlpha.value = 0.4 * alpha;
  }

  dispose() {
    this.geometry.dispose();
    this.material.material.dispose();
    this.mirrorMaterial.material.dispose();
  }
}
