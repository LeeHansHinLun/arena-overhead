/*
 * GLSL -> TSL transpilation via the Three.js transpiler addon.
 *
 * The GLSL in ./shaders/*.glsl is the source of truth and is what we keep
 * writing. For the WebGPU path each shader is transpiled at startup into TSL
 * and built into a NodeMaterial; the WebGL fallback uses the same GLSL
 * directly in ShaderMaterials. Nothing here is hand-written TSL.
 *
 * Uniforms must be supplied BEFORE transpilation: the transpiled code calls
 * reference('value', type, uniforms[name]) once, capturing that exact
 * { value } object. Replacing entries afterwards (the old code did
 * Object.assign on the returned uniforms) silently disconnects the engine
 * from the GPU, so buildPassMaterials/buildBirdMaterials take the caller's
 * uniform objects up front and return the very same objects.
 */
import * as THREE from "three";
import { NodeMaterial } from "three/webgpu";
import * as TSL from "three/tsl";
import Transpiler from "three/addons/transpiler/Transpiler.js";
import GLSLDecoder from "three/addons/transpiler/GLSLDecoder.js";
import TSLEncoder from "three/addons/transpiler/TSLEncoder.js";
import {
  ATMOSPHERE_FRAG,
  BIRD_FRAG,
  BIRD_VERT,
  COMPOSITE_FRAG,
  FULLSCREEN_VERT,
  SKY_FRAG,
  TAA_FRAG,
} from "./shaders";

export const GLSL = {
  fullscreenVert: FULLSCREEN_VERT,
  atmosphereFrag: ATMOSPHERE_FRAG,
  skyFrag: SKY_FRAG,
  taaFrag: TAA_FRAG,
  compositeFrag: COMPOSITE_FRAG,
  birdVert: BIRD_VERT,
  birdFrag: BIRD_FRAG,
};

type AnyNode = any;
type Uniforms = Record<string, { value: unknown }>;

const t = TSL as unknown as Record<string, any>;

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
    // r187 TSL built-ins are nodes, not factory functions
    position: t.positionGeometry,
    gl_Position: glPosition,
    gl_FragColor: glFragColor,
    viewMatrix: t.cameraViewMatrix,
    projectionMatrix: t.cameraProjectionMatrix,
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
  const raw = transpiler.parse(glsl);
  // Helper-function parameter types, from the Fn layouts we are about to
  // strip: inlined bodies assume node parameters, so plain JS numbers
  // passed at call sites (hg(mu, 0.75)) must be converted on entry.
  const paramTypes = new Map<string, [string, string][]>();
  for (const m of raw.matchAll(/const (\w+) = \/\*@__PURE__\*\/ Fn\([\s\S]*?, \{([^{}]*)\} \);/g)) {
    const params: [string, string][] = [];
    for (const pm of m[2].matchAll(/(\w+): '(\w+)'/g)) {
      if (pm[1] !== "return") params.push([pm[1], pm[2]]);
    }
    paramTypes.set(m[1], params);
  }
  // the encoder emits a few stray statements (`precision;`, `attribute;`) that are not valid JS
  let code = raw
    .replace(/^\s*(precision|attribute);\s*$/gm, "")
    // Sampler uniforms come out as reference('value', 'texture', ...), which
    // has no .sample() in r187; route them to real texture nodes instead.
    .replace(
      /reference\(\s*'value',\s*'(?:texture|texture3D)',\s*uniforms\[\s*'(\w+)'\s*\]\s*\)/g,
      "textureNodes['$1']",
    )
    // Vertex and fragment factories must share one varying node per name;
    // separate nodes leave the vertex assignment undeclared in the shader.
    .replace(
      /const (\w+) = varying\(\s*\w+\(\),\s*'\1'\s*\);/g,
      "const $1 = varyings['$1'];",
    )
    // A { return: 'void' } layout makes main a cached layout function whose
    // body may not capture uniforms/attributes/varyings; without it the
    // body inlines into the material graph and captures work.
    .replace(/,\s*\{ return: 'void' \}/g, "")
    // Inline helper functions into main: as separate Fn nodes their captured
    // uniforms/textures are not declared in the generated shader.
    .replace(/const (\w+) = \/\*@__PURE__\*\/ Fn\( /g, (m, name) =>
      name === "main" ? m : `const ${name} = (`)
    .replace(/,\s*\{[^{}]*return:\s*'\w+'[^{}]*\}\s*\)/g, ")")
    .replace(/const (\w+) = \(\( \[ ([^\]]*) \] \) =>/g, "const $1 = (($2) =>")
    .replace(/;\s*$/, "");
  for (const [name, params] of paramTypes) {
    if (name === "main" || params.length === 0) continue;
    code = code.replace(
      new RegExp(`const ${name} = \\(\\(([^)]*)\\) => \\{`),
      (m, sig: string) => {
        const convert = params
          .map(([n, t]) => {
            const actual = sig.includes(`${n}_immutable`) ? `${n}_immutable` : n;
            return `${actual} = TSL.${t}(${actual});`;
          })
          .join(" ");
        return `${m} ${convert}`;
      },
    );
  }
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
    "textureNodes",
    "varyings",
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
  options: { transparent?: boolean; side?: THREE.Side } = {},
): TslMaterial {
  // property nodes, so the assign() in the transpiled main and the read in
  // the material wrapper below resolve to the same shader variable
  const glPosition = t.property("vec4", "glPositionOut");
  const glFragColor = t.property("vec4", "glFragColorOut");
  const s = scope(glPosition, glFragColor);
  const uniforms: Uniforms = { ...parseUniforms(vertexGLSL), ...parseUniforms(fragmentGLSL), ...provided };

  // One texture node per sampler uniform, kept in sync with the caller's
  // { value } object so the engine can still swap render-target textures
  // (history/scene) by assigning uniforms[name].value each frame.
  const textureNodes: Record<string, AnyNode> = {};
  for (const glsl of [vertexGLSL, fragmentGLSL]) {
    for (const m of glsl.matchAll(/uniform\s+(sampler2D|sampler3D)\s+(\w+)\s*;/g)) {
      const [, type, name] = m;
      if (textureNodes[name]) continue;
      const node = type === "sampler3D"
        ? t.texture3D(uniforms[name].value)
        : t.uniformTexture(uniforms[name].value);
      textureNodes[name] = node;
      let current = uniforms[name].value;
      Object.defineProperty(uniforms[name], "value", {
        get: () => current,
        set: (v: unknown) => {
          current = v;
          node.value = v;
        },
        enumerable: true,
        configurable: true,
      });
    }
  }

  const varyings: Record<string, AnyNode> = {};
  for (const glsl of [vertexGLSL, fragmentGLSL]) {
    for (const m of glsl.matchAll(/varying\s+(float|vec2|vec3|vec4)\s+(\w+)\s*;/g)) {
      if (!varyings[m[2]]) varyings[m[2]] = t.varyingProperty(m[1], m[2]);
    }
  }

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
      textureNodes,
      varyings,
    );

  const v = run(vertexGLSL);
  const f = run(fragmentGLSL);

  const material = new NodeMaterial();
  // The transpiled mains are TSL Fn nodes: they only enter the shader graph
  // when called from inside another Fn that the material actually uses.
  // Calling them bare (as the old code did) discarded every statement, so
  // gl_Position/gl_FragColor stayed at their vec4() defaults and the
  // WebGPU path rendered black.
  const runMain = (m: unknown) => {
    // Inline the transpiled main body into this Fn: calling it as a nested
    // Fn drops its statements (no void layout) or breaks captures (with one).
    const jsFunc = (m as AnyNode)?.shaderNode?.jsFunc as (() => void) | undefined;
    if (jsFunc) jsFunc();
    else (m as () => void)();
  };
  material.vertexNode = t.Fn(() => {
    runMain(v.main);
    return glPosition;
  })();
  material.colorNode = t.Fn(() => {
    runMain(f.main);
    return glFragColor;
  })();
  material.depthTest = false;
  material.depthWrite = false;
  if (options.transparent) material.transparent = true;
  if (options.side !== undefined) material.side = options.side;
  return { material, uniforms };
}

export interface PassUniforms {
  lut: Uniforms;
  sky: Uniforms;
  taa: Uniforms;
  composite: Uniforms;
}

/** Create the four fullscreen passes as NodeMaterials, wired to the caller's uniforms. */
export function buildPassMaterials(u: PassUniforms) {
  return {
    lut: buildTslMaterial(GLSL.fullscreenVert, GLSL.atmosphereFrag, u.lut),
    sky: buildTslMaterial(GLSL.fullscreenVert, GLSL.skyFrag, u.sky),
    taa: buildTslMaterial(GLSL.fullscreenVert, GLSL.taaFrag, u.taa),
    composite: buildTslMaterial(GLSL.fullscreenVert, GLSL.compositeFrag, u.composite),
  };
}

/** Create the bird materials (normal and mirrored) as NodeMaterials. */
export function buildBirdMaterials(normal: Uniforms, mirrored: Uniforms) {
  const opts = { transparent: true, side: THREE.DoubleSide };
  return {
    normal: buildTslMaterial(GLSL.birdVert, GLSL.birdFrag, normal, opts),
    mirrored: buildTslMaterial(GLSL.birdVert, GLSL.birdFrag, mirrored, opts),
  };
}
