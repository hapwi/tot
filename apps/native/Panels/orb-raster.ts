import type { MarbleRaster } from "../../../web/src/lib/astral-marble";

const vertex = `#version 300 es
void main() {
  vec2 point = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(2.0 * point - 1.0, 0.0, 1.0);
}
`;

// The large orb samples the same refracted field as astral-marble.ts on the GPU.
// Coverage is measured in device pixels so the silhouette stays sharp as the view grows.
const fragment = `#version 300 es
precision highp float;
uniform float uSize, uGlow;
uniform vec4 uRotation, uField, uHighlight;
uniform vec3 uTangent, uBitangent, uGlass, uMist, uAccent;
uniform int uSweepCount;
uniform vec4 uSweepGlass[3];
uniform vec3 uSweepMist[3], uSweepAccent[3];
out vec4 color;
const int steps = 7;
void main() {
  vec2 xy = gl_FragCoord.xy * (2.0 / uSize) - 1.0;
  float r = length(xy);
  float coverage = clamp((1.0 - r) * uSize * 0.5 + 0.5, 0.0, 1.0);
  if (coverage == 0.0) {
    color = vec4(0.0);
    return;
  }
  r = min(r, 1.0);
  vec3 normal = vec3(xy, sqrt(max(0.0, 1.0 - r * r)));
  vec2 refracted = xy * (0.8 - 0.12 * r * r);
  float stepSize = 1.84 * normal.z / float(steps);
  float veils = 0.0, threads = 0.0, hot = 0.0, transmit = 1.0;
  for (int i = 0; i < steps; ++i) {
    vec3 p = vec3(refracted, normal.z * (0.92 - 1.84 * (float(i) + 0.5) / float(steps)));
    float x0 = p.x * uRotation.y + p.z * uRotation.x;
    float z0 = -p.x * uRotation.x + p.z * uRotation.y;
    float y = p.y * uRotation.w - z0 * uRotation.z - uField.w;
    float z = p.y * uRotation.z + z0 * uRotation.w;
    vec3 q = 1.3 * vec3(x0, y, z);
    q.x += 0.62 * sin(1.4 * q.y + uField.x);
    q.y += 0.62 * sin(1.4 * q.z + uField.y);
    q.z += 0.62 * sin(1.4 * q.x + uField.z);
    q.x += 0.32 * sin(2.3 * q.z - uField.y);
    q.y += 0.32 * sin(2.3 * q.x + uField.z);
    float sheet = sin(q.x + 0.8 * q.y - 0.45 * q.z);
    float thread = sin(1.7 * q.y - 1.15 * q.z + 0.55 * q.x + 1.3);
    float haze = max(0.0, 1.0 / (1.0 + 3.0 * sheet * sheet) - 0.32);
    float veil = 2.2 * haze * haze;
    float filament = max(0.0, 1.0 / (1.0 + 10.0 * thread * thread) - 0.2);
    float radius = dot(p, p);
    float core = uGlow / (1.0 + 4.0 * radius);
    float gather = max(0.0, 1.0 - 1.1 * radius) * stepSize;
    float lit = filament * (0.15 + 0.85 * veil);
    veils += gather * transmit * veil * (0.12 + 1.3 * core);
    threads += gather * transmit * lit * (0.15 + 1.6 * core);
    hot += gather * transmit * lit * core * core;
    transmit *= 1.0 - min(0.9, gather * (1.1 * veil + 0.6 * filament));
  }

  vec3 glass = uGlass, mist = uMist, accent = uAccent;
  float front = dot(normal, vec3(0.86, 0.3, -0.4)) + 0.14 * sin(3.0 * xy.y + uField.x);
  for (int i = 0; i < uSweepCount; ++i) {
    float weight = clamp((uSweepGlass[i].w - front) / 0.45 + 0.5, 0.0, 1.0);
    glass = mix(glass, uSweepGlass[i].xyz, weight);
    mist = mix(mist, uSweepMist[i], weight);
    accent = mix(accent, uSweepAccent[i], weight);
  }

  float facing = dot(normal, uHighlight.xyz);
  float along = dot(normal, uTangent) / 0.55;
  float across = dot(normal, uBitangent) / 0.26;
  float reflection = max(0.0, dot(normal, vec3(-0.42, 0.56, 0.71)));
  float highlight = uHighlight.w * clamp(3.0 * facing, 0.0, 1.0) * exp(-along * along - across * across);
  float caustic = max(0.0, dot(xy, vec2(0.6, -0.8)));
  float ring = (r - 0.76) / 0.14;
  caustic *= caustic * exp(-ring * ring);
  float fresnel = 0.4 * pow(1.0 - normal.z, 2.5);
  float rim = max(0.0, (r - 0.9) / 0.1);
  float edge = 1.0 - 0.35 * rim * rim;
  float light = min(1.0, 0.12 * pow(reflection, 10.0) + highlight);
  vec3 tinted = glass * (0.5 + 0.5 * normal.z) * (0.35 + 0.65 * transmit)
    + 2.2 * veils * mist + 2.4 * threads * accent + 0.8 * hot * (0.5 + 0.5 * accent)
    + fresnel * (0.45 * accent + 0.25) + 0.45 * caustic * accent;
  vec3 mapped = (1.0 - exp(-1.6 * tinted * edge)) / (1.0 - exp(-1.6));
  color = vec4(mix(mapped, vec3(1.0), light), coverage);
}
`;

export function createOrbRaster(canvas: HTMLCanvasElement): MarbleRaster | undefined {
  const gl = canvas.getContext("webgl2", { antialias: false, premultipliedAlpha: false });
  if (!gl) return;
  const program = gl.createProgram();
  if (!program) return;
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(type);
    if (!shader) {
      gl.deleteProgram(program);
      return;
    }
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return;
  }
  gl.useProgram(program);
  const size = gl.getUniformLocation(program, "uSize");
  const rotation = gl.getUniformLocation(program, "uRotation");
  const field = gl.getUniformLocation(program, "uField");
  const highlight = gl.getUniformLocation(program, "uHighlight");
  const tangent = gl.getUniformLocation(program, "uTangent");
  const bitangent = gl.getUniformLocation(program, "uBitangent");
  const glow = gl.getUniformLocation(program, "uGlow");
  const glass = gl.getUniformLocation(program, "uGlass");
  const mist = gl.getUniformLocation(program, "uMist");
  const accent = gl.getUniformLocation(program, "uAccent");
  const sweepCount = gl.getUniformLocation(program, "uSweepCount");
  const sweepGlass = gl.getUniformLocation(program, "uSweepGlass[0]");
  const sweepMist = gl.getUniformLocation(program, "uSweepMist[0]");
  const sweepAccent = gl.getUniformLocation(program, "uSweepAccent[0]");
  const glassData = new Float32Array(12);
  const mistData = new Float32Array(9);
  const accentData = new Float32Array(9);
  let previousSize = 0;
  return (frame) => {
    const width = gl.drawingBufferWidth;
    if (previousSize !== width) {
      previousSize = width;
      gl.viewport(0, 0, width, gl.drawingBufferHeight);
      gl.uniform1f(size, width);
    }
    gl.uniform4f(rotation, ...frame.rotation);
    gl.uniform4f(field, ...frame.field);
    gl.uniform4f(highlight, ...frame.highlight);
    gl.uniform3f(tangent, ...frame.tangent);
    gl.uniform3f(bitangent, ...frame.bitangent);
    gl.uniform1f(glow, frame.glow);
    gl.uniform3f(glass, ...frame.base.glass);
    gl.uniform3f(mist, ...frame.base.mist);
    gl.uniform3f(accent, ...frame.base.accent);
    gl.uniform1i(sweepCount, frame.sweeps.length);
    if (frame.sweeps.length) {
      frame.sweeps.forEach(({ look, edge }, index) => {
        glassData.set(look.glass, index * 4);
        glassData[index * 4 + 3] = edge;
        mistData.set(look.mist, index * 3);
        accentData.set(look.accent, index * 3);
      });
      gl.uniform4fv(sweepGlass, glassData);
      gl.uniform3fv(sweepMist, mistData);
      gl.uniform3fv(sweepAccent, accentData);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
}
