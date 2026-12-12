/*
 * GLSL -> TSL transpilation via the Three.js transpiler addon.
 *
 * The GLSL in ./shaders/*.glsl is the source of truth. For the WebGPU path each shader is
 * transpiled at startup into TSL and built into a NodeMaterial; the WebGL fallback uses the
 * same GLSL directly in ShaderMaterials.
 */
import * as THREE from "three";
import { NodeMaterial } from "three/webgpu";
import * as TSL from "three/tsl";
import Transpiler from "three/addons/transpiler/Transpiler.js";
import GLSLDecoder from "three/addons/transpiler/GLSLDecoder.js";
import TSLEncoder from "three/addons/transpiler/TSLEncoder.js";
import common from "./shaders/common.glsl?raw";
import fullscreenVert from "./shaders/fullscreen.vert.glsl?raw";
import atmosphereFrag from "./shaders/atmosphere.frag.glsl?raw";
import skyFrag from "./shaders/sky.frag.glsl?raw";
import taaFrag from "./shaders/taa.frag.glsl?raw";
import compositeFrag from "./shaders/composite.frag.glsl?raw";
import birdVert from "./shaders/bird.vert.glsl?raw";
import birdFrag from "./shaders/bird.frag.glsl?raw";

export const GLSL = {
  fullscreenVert,
  atmosphereFrag,
  skyFrag: skyFrag.replace("//__COMMON__", common),
  taaFrag: taaFrag.replace("//__COMMON__", common),
  compositeFrag: compositeFrag.replace("//__COMMON__", common),
  birdVert,
  birdFrag,
};

type AnyNode = any;
type Uniforms = Record<string, { value: unknown }>;

const t = TSL as unknown as Record<string, (...args: any[]) => AnyNode>;

/** Default `{ value }` for a GLSL uniform type. */
function defaultFor(type: string): { value: unknown } {
  switch (type) {
    case "float":
    case "int":
    case "uint":
      return { value: 0 };
    case "bool":
      return { value: false };
    case "vec2":
      return { value: new THREE.Vector2() };
    case "vec3":
      return { value: new THREE.Vector3() };
    case "vec4":
      return { value: new THREE.Vector4() };
    case "mat3":
      return { value: new THREE.Matrix3() };
    case "mat4":
      return { value: new THREE.Matrix4() };
    default:
      return { value: new THREE.Texture() };
  }
}

/** Parse `uniform <type> <name>;` declarations out of GLSL source. */
function parseUniforms(glsl: string): Uniforms {
  const out: Uniforms = {};
  for (const m of glsl.matchAll(/uniform\s+(\w+)\s+(\w+)\s*;/g)) {
    out[m[2]] = defaultFor(m[1]);
  }
  return out;
}

/** Names the transpiled code expects to find in scope (GLSL built-ins and custom attributes). */
function scope(glPosition: AnyNode, glFragColor: AnyNode) {
  return {
    position: t.positionGeometry(),
    gl_Position: glPosition,
    gl_FragColor: glFragColor,
    viewMatrix: t.cameraViewMatrix(),
    projectionMatrix: t.cameraProjectionMatrix(),
    iPos: t.attribute("iPos", "vec3"),
    iDir: t.attribute("iDir", "vec3"),
    iFlap: t.attribute("iFlap", "vec3"),
  };
}

type Factory = (...args: unknown[]) => Record<string, unknown>;

/** Transpile one GLSL shader into a factory that produces its TSL nodes. */
function transpile(glsl: string): Factory {
  const encoder = new TSLEncoder();
  encoder.iife = true;
  encoder.reference = true;
  const transpiler = new Transpiler(new GLSLDecoder(), encoder);
  // the encoder emits a few stray statements (`precision;`, `attribute;`) that are not valid JS
  const code = transpiler
    .parse(glsl)
    .replace(/^\s*(precision|attribute);\s*$/gm, "")
    .replace(/;\s*$/, "");
  return new Function(
    "TSL",
    "uniforms",
    "position",
    "gl_Position",
    "gl_FragColor",
    "viewMatrix",
    "projectionMatrix",
    "iPos",
    "iDir",
    "iFlap",
    `return (${code})(TSL, uniforms);`,
  ) as Factory;
}

export interface TslMaterial {
  material: THREE.Material;
  uniforms: Uniforms;
}

/**
 * Build a NodeMaterial from a GLSL vertex/fragment pair.
 * Caller-provided uniforms win; any the shader declares but the caller did not
 * provide get a typed default. The returned `uniforms` can be mutated each frame.
 */
export function buildTslMaterial(
  vertexGLSL: string,
  fragmentGLSL: string,
  provided: Uniforms = {},
): TslMaterial {
  const glPosition = t.vec4();
  const glFragColor = t.vec4();
  const s = scope(glPosition, glFragColor);
  const uniforms: Uniforms = { ...parseUniforms(vertexGLSL), ...parseUniforms(fragmentGLSL), ...provided };

  const run = (glsl: string) =>
    transpile(glsl)(
      TSL,
      uniforms,
      s.position,
      s.gl_Position,
      s.gl_FragColor,
      s.viewMatrix,
      s.projectionMatrix,
      s.iPos,
      s.iDir,
      s.iFlap,
    );

  const v = run(vertexGLSL);
  const f = run(fragmentGLSL);
  (v.main as () => void)();
  (f.main as () => void)();

  const material = new NodeMaterial();
  material.vertexNode = glPosition;
  material.colorNode = glFragColor;
  return { material, uniforms };
}

/** Create the four fullscreen passes as NodeMaterials. */
export function buildPassMaterials() {
  return {
    lut: buildTslMaterial(GLSL.fullscreenVert, GLSL.atmosphereFrag),
    sky: buildTslMaterial(GLSL.fullscreenVert, GLSL.skyFrag),
    taa: buildTslMaterial(GLSL.fullscreenVert, GLSL.taaFrag),
    composite: buildTslMaterial(GLSL.fullscreenVert, GLSL.compositeFrag),
  };
}

/** Create the bird materials (normal and mirrored) as NodeMaterials. */
export function buildBirdMaterials() {
  return {
    normal: buildTslMaterial(GLSL.birdVert, GLSL.birdFrag),
    mirrored: buildTslMaterial(GLSL.birdVert, GLSL.birdFrag),
  };
}
