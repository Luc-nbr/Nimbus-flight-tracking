import type { CustomLayerInterface, CustomRenderMethodInput, Map as MlMap } from "maplibre-gl";
import { subsolarPoint } from "../lib/sun";

/**
 * The glow around the globe: a bright rim that fades far into space. Blue where
 * the sun shines, warm where it rises and sets, dim on the night side. It is
 * worked out for every pixel from how far its line of sight passes the globe,
 * so it fits the globe at any tilt. A grain finer than one colour step hides
 * the rings that such a faint gradient would otherwise show.
 *
 * It is the lowest layer of the map: the globe, labels and markers lie over it.
 */
export const GLOW_LAYER = "nimbus-globe-glow";

/** Zoom at which it starts to fade, and is gone: the blue sky takes over there (Space.ts). */
const FADE = [4.5, 6];

const VERTEX = `#version 300 es
in vec2 a_pos;
uniform vec4 u_x, u_y, u_o; // screen to the globe's space, by column
uniform vec3 u_cam;
out vec3 v_dir;
void main() {
  vec4 p = u_x * a_pos.x + u_y * a_pos.y + u_o;
  v_dir = p.xyz - u_cam * p.w;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
in vec3 v_dir;
uniform vec3 u_cam, u_sun;
uniform float u_size, u_fade;
out vec4 color;

float grain(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }

void main() {
  // The globe is a ball of radius 1 around the origin. Where does this line of sight pass closest to it?
  vec3 dir = normalize(v_dir);
  float along = -dot(u_cam, dir);
  if (along <= 0.0) discard;
  vec3 near = u_cam + dir * along;
  float dist = length(near);
  float h = max(0.0, dist - 1.0) / u_size; // height above the edge
  if (dist < 0.985 || h > 1.0) discard;

  float lit = dot(near / dist, u_sun); // 1: noon, 0: sunrise or sunset, -1: midnight
  float day = smoothstep(-0.30, 0.55, lit);
  float dawn = exp(-pow((lit + 0.02) / 0.17, 2.0));

  float rim = exp(-h / 0.014);
  float haze = exp(-h / 0.075);
  float space = exp(-h / 0.30);
  float end = 1.0 - smoothstep(0.35, 1.0, h); // to exactly nothing, without an edge

  vec3 blue = vec3(0.16, 0.42, 1.0);
  vec3 pale = vec3(0.62, 0.82, 1.0);
  vec3 night = vec3(0.20, 0.32, 0.72);
  vec3 warm = vec3(1.0, 0.50, 0.24);

  vec3 light = mix(night * 0.75, pale * 0.95, day) * rim * 0.70;
  light += mix(night * 0.80, mix(blue, pale, 0.25), day) * haze * 0.46;
  light += mix(night * 0.85, mix(blue, pale, 0.12), day) * space * 0.34;
  light += warm * dawn * (rim * 0.34 + haze * 0.15);
  light *= end * u_fade;
  light = 1.0 - exp(-light * 1.25);

  float n = grain(gl_FragCoord.xy) + grain(gl_FragCoord.yx + 71.0) - 1.0;
  light = max(vec3(0.0), light + n / 255.0);
  color = vec4(light, max(light.r, max(light.g, light.b)));
}`;

/** The inverse of a 4x4 matrix (by column), or null when it has none. */
function invert(m: ArrayLike<number>): number[] | null {
  const a = Array.from({ length: 4 }, (_, r) => Array.from({ length: 8 }, (_, c) => (c < 4 ? m[c * 4 + r] : c - 4 === r ? 1 : 0)));
  for (let i = 0; i < 4; i++) {
    let p = i;
    for (let r = i + 1; r < 4; r++) if (Math.abs(a[r][i]) > Math.abs(a[p][i])) p = r;
    if (!a[p][i]) return null;
    [a[i], a[p]] = [a[p], a[i]];
    const d = a[i][i];
    for (let c = 0; c < 8; c++) a[i][c] /= d;
    for (let r = 0; r < 4; r++) {
      if (r === i) continue;
      const f = a[r][i];
      for (let c = 0; c < 8; c++) a[r][c] -= f * a[i][c];
    }
  }
  return Array.from({ length: 16 }, (_, i) => a[i % 4][4 + (i >> 2)]);
}

const UNIFORMS = ["u_x", "u_y", "u_o", "u_cam", "u_sun", "u_size", "u_fade"] as const;

class GlobeGlow implements CustomLayerInterface {
  readonly id = GLOW_LAYER;
  readonly type = "custom" as const;
  readonly renderingMode = "2d" as const;
  private map: MlMap | null = null;
  private program: WebGLProgram | null = null;
  private buffer: WebGLBuffer | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private at: Partial<Record<(typeof UNIFORMS)[number], WebGLUniformLocation | null>> = {};

  onAdd(map: MlMap, gl: WebGLRenderingContext | WebGL2RenderingContext) {
    const g = gl as WebGL2RenderingContext;
    this.map = map;
    const program = g.createProgram()!;
    for (const [type, source] of [
      [g.VERTEX_SHADER, VERTEX],
      [g.FRAGMENT_SHADER, FRAGMENT],
    ] as const) {
      const s = g.createShader(type)!;
      g.shaderSource(s, source);
      g.compileShader(s);
      g.attachShader(program, s);
      g.deleteShader(s); // goes with the program
    }
    g.linkProgram(program);
    if (!g.getProgramParameter(program, g.LINK_STATUS)) {
      console.warn("The globe's glow is off:", g.getProgramInfoLog(program));
      g.deleteProgram(program);
      return;
    }
    this.program = program;
    for (const u of UNIFORMS) this.at[u] = g.getUniformLocation(program, u);
    this.vao = g.createVertexArray();
    this.buffer = g.createBuffer();
    g.bindVertexArray(this.vao);
    g.bindBuffer(g.ARRAY_BUFFER, this.buffer);
    g.bufferData(g.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), g.STATIC_DRAW); // one triangle over the whole screen
    const pos = g.getAttribLocation(program, "a_pos");
    g.enableVertexAttribArray(pos);
    g.vertexAttribPointer(pos, 2, g.FLOAT, false, 0, 0);
    g.bindVertexArray(null);
  }

  onRemove(_: MlMap, gl: WebGLRenderingContext | WebGL2RenderingContext) {
    const g = gl as WebGL2RenderingContext;
    g.deleteProgram(this.program);
    g.deleteBuffer(this.buffer);
    g.deleteVertexArray(this.vao);
    this.program = this.buffer = this.vao = this.map = null;
  }

  render(gl: WebGLRenderingContext | WebGL2RenderingContext, { defaultProjectionData: d }: CustomRenderMethodInput) {
    const g = gl as WebGL2RenderingContext;
    if (!this.program || !this.map) return;
    // 1 on the globe, 0 on the flat map (which it turns into by itself, close to the ground).
    const zoom = this.map.getZoom();
    const fade = d.projectionTransition * Math.max(0, Math.min(1, (FADE[1] - zoom) / (FADE[1] - FADE[0])));
    if (fade <= 0) return;
    const inv = invert(d.mainMatrix as ArrayLike<number>);
    if (!inv || !inv[11]) return;
    const cam = [inv[8] / inv[11], inv[9] / inv[11], inv[10] / inv[11]];
    const height = Math.hypot(cam[0], cam[1], cam[2]) - 1;
    if (!(height > 0)) return;
    const sun = subsolarPoint(Date.now());
    const lng = (sun.lon * Math.PI) / 180;
    const lat = (sun.lat * Math.PI) / 180;

    g.useProgram(this.program);
    g.uniform4f(this.at.u_x!, inv[0], inv[1], inv[2], inv[3]);
    g.uniform4f(this.at.u_y!, inv[4], inv[5], inv[6], inv[7]);
    g.uniform4f(this.at.u_o!, inv[12], inv[13], inv[14], inv[15]);
    g.uniform3f(this.at.u_cam!, cam[0], cam[1], cam[2]);
    g.uniform3f(this.at.u_sun!, Math.sin(lng) * Math.cos(lat), Math.sin(lat), Math.cos(lng) * Math.cos(lat));
    // Closer to the globe it gets thinner, so it takes about as much of the screen.
    g.uniform1f(this.at.u_size!, 0.95 * Math.max(0.04, Math.min(1, height / 3)));
    g.uniform1f(this.at.u_fade!, fade);
    g.disable(g.DEPTH_TEST);
    g.disable(g.STENCIL_TEST);
    g.disable(g.CULL_FACE);
    g.enable(g.BLEND);
    g.blendFunc(g.ONE, g.ONE_MINUS_SRC_ALPHA);
    g.bindVertexArray(this.vao);
    g.drawArrays(g.TRIANGLES, 0, 3);
    g.bindVertexArray(null);
  }
}

/** Puts the glow under everything else on the map; returns the clean-up. */
export function addGlobeGlow(map: MlMap) {
  if (!map.getLayer(GLOW_LAYER)) map.addLayer(new GlobeGlow(), map.getLayersOrder()[0]);
  return () => {
    if (map.getLayer(GLOW_LAYER)) map.removeLayer(GLOW_LAYER);
  };
}
