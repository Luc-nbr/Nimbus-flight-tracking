import type { CustomLayerInterface, CustomRenderMethodInput, Map as MlMap } from "maplibre-gl";
import { useEffect, useRef } from "react";
import { unwrap } from "../lib/map";
import { ELEVATION, PROJECTION_UNIFORMS, mercator } from "./FlightPath3D";
import { useMapInstance } from "./MapProvider";

/**
 * A route in the 3D view. A line layer of the map lies on the ground there, so
 * it went up and down with every mountain. This one goes straight from one
 * waypoint to the next, whatever is in between, and is never hidden by the
 * relief. At a waypoint it is as high as the ground: there the map draws its
 * dot and its name.
 */
export interface FlatLine {
  coords: [number, number][];
  /** "#rrggbb" */
  color: string;
  width: number;
  opacity: number;
  dashed?: boolean;
}

/** Room for the bend of the globe: at most this much of the world in one piece. */
const PIECE = 1 / 720;
// Per vertex: x, y, alt, prev x, y, alt, next x, y, alt, side (-1 / 1), distance along the line, r, g, b, opacity, half width, dashed
const LAYOUT: [string, number][] = [["a_pos", 2], ["a_alt", 1], ["a_prev", 2], ["a_prev_alt", 1], ["a_next", 2], ["a_next_alt", 1], ["a_side", 1], ["a_along", 1], ["a_color", 4], ["a_half", 1], ["a_dashed", 1]];
const STRIDE = LAYOUT.reduce((s, [, n]) => s + n, 0);
const UNIFORMS = [...PROJECTION_UNIFORMS, "u_exag", "u_viewport", "u_dpr", "u_dash"];
const FT = 0.3048;

const VERT = (prelude: string, define: string) => `#version 300 es
${prelude}
${define}
in vec2 a_pos;
in float a_alt;
in vec2 a_prev;
in float a_prev_alt;
in vec2 a_next;
in float a_next_alt;
in float a_side;
in float a_along;
in vec4 a_color;
in float a_half;
in float a_dashed;
uniform float u_exag;
uniform vec2 u_viewport;
uniform float u_dpr;
uniform float u_dash;
out vec4 v_color;
out float v_dist;
out float v_half;
out float v_along;
out float v_dashed;
out float v_front;
${ELEVATION}
vec2 toScreen(vec4 c) { return c.xy / c.w * u_viewport * 0.5; }
void main() {
  vec4 c = project3d(a_pos, a_alt);
  vec4 p = project3d(a_prev, a_prev_alt);
  vec4 n = project3d(a_next, a_next_alt);
  v_color = a_color;
  v_half = a_half * u_dpr;
  v_along = a_along * u_dash;
  v_dashed = a_dashed;
  v_front = 1.0;
  #ifdef GLOBE
  // The other side of the globe: there is no depth test to hide it.
  if (u_projection_transition > 0.5) v_front = dot(projectToSphereOffset(a_pos, a_pos), u_projection_clipping_plane.xyz) + u_projection_clipping_plane.w;
  #endif
  float wide = v_half + 1.0; // one pixel more for the soft edge
  v_dist = a_side * wide;
  if (c.w <= 0.0) { gl_Position = c; return; }
  vec2 d1 = p.w > 0.0 ? toScreen(c) - toScreen(p) : vec2(0.0);
  vec2 d2 = n.w > 0.0 ? toScreen(n) - toScreen(c) : vec2(0.0);
  vec2 t1 = length(d1) > 1e-3 ? normalize(d1) : vec2(0.0);
  vec2 t2 = length(d2) > 1e-3 ? normalize(d2) : vec2(0.0);
  vec2 t = t1 + t2;
  if (length(t) < 1e-3) t = length(t1) > 0.0 ? t1 : (length(t2) > 0.0 ? t2 : vec2(1.0, 0.0));
  t = normalize(t);
  vec2 side = vec2(-t.y, t.x);
  vec2 ref = length(t1) > 0.0 ? t1 : (length(t2) > 0.0 ? t2 : t);
  // Wider at a bend so the line keeps its width, at most twice.
  float miter = 1.0 / max(0.5, dot(side, vec2(-ref.y, ref.x)));
  c.xy += side * a_side * wide * miter / (u_viewport * 0.5) * c.w;
  gl_Position = c;
}`;

const FRAG = `#version 300 es
precision highp float;
in vec4 v_color;
in float v_dist;
in float v_half;
in float v_along;
in float v_dashed;
in float v_front;
out vec4 fragColor;
void main() {
  if (v_front < 0.0 || (v_dashed > 0.5 && fract(v_along) > 0.5)) discard;
  float a = clamp(v_half + 0.5 - abs(v_dist), 0.0, 1.0) * v_color.a;
  fragColor = vec4(v_color.rgb * a, a);
}`;

type Program = { program: WebGLProgram; loc: Record<string, WebGLUniformLocation | null>; attr: Record<string, number> };
/** A place on a line: between two waypoints, or at one. */
type Spot = { x: number; y: number; along: number; from: number; to: number; t: number };

class FlatRouteLayer implements CustomLayerInterface {
  type = "custom" as const;
  renderingMode = "3d" as const;
  private map: MlMap | null = null;
  private buffer: WebGLBuffer | null = null;
  private programs = new Map<string, Program | null>();
  private lines: { spots: Spot[]; line: FlatLine }[] = [];
  /** The waypoints, and how high the ground is there (feet, as drawn). */
  private stops: [number, number][] = [];
  private heights: number[] = [];
  private strips: [first: number, count: number][] = [];
  private dirty = true;

  constructor(public id: string) {}

  setLines(lines: FlatLine[]) {
    this.stops = [];
    this.lines = lines
      .filter((l) => l.coords.length > 1)
      .map((line) => {
        const coords = unwrap(line.coords);
        const first = this.stops.length;
        this.stops.push(...coords);
        const xy = coords.map(([lon, lat]) => mercator(lon, lat) as [number, number]);
        const spots: Spot[] = [{ x: xy[0]![0], y: xy[0]![1], along: 0, from: first, to: first, t: 0 }];
        let along = 0;
        for (let i = 1; i < xy.length; i++) {
          const [a, b] = [xy[i - 1]!, xy[i]!];
          const long = Math.hypot(b[0] - a[0], b[1] - a[1]);
          const pieces = Math.max(1, Math.ceil(long / PIECE));
          for (let k = 1; k <= pieces; k++) {
            const t = k / pieces;
            spots.push({ x: a[0] + (b[0] - a[0]) * t, y: a[1] + (b[1] - a[1]) * t, along: along + long * t, from: first + i - 1, to: first + i, t });
          }
          along += long;
        }
        return { spots, line };
      });
    this.heights = this.stops.map(() => 0);
    this.dirty = true;
    this.map?.triggerRepaint();
  }

  onAdd(map: MlMap, gl: WebGLRenderingContext | WebGL2RenderingContext) {
    this.map = map;
    this.buffer = gl.createBuffer();
    this.dirty = true;
  }

  onRemove(_map: MlMap, gl: WebGLRenderingContext | WebGL2RenderingContext) {
    for (const p of this.programs.values()) if (p) gl.deleteProgram(p.program);
    this.programs.clear();
    if (this.buffer) gl.deleteBuffer(this.buffer);
    this.buffer = null;
    this.map = null;
  }

  /** The relief comes in while you look: the waypoints go up with it, so the line does too. */
  private measure(map: MlMap) {
    this.stops.forEach((at, i) => {
      const feet = (map.queryTerrainElevation(at) ?? 0) / FT;
      if (Math.abs(feet - this.heights[i]!) < 3) return;
      this.heights[i] = feet;
      this.dirty = true;
    });
  }

  private vertices() {
    const out: number[] = [];
    this.strips = [];
    for (const { spots, line } of this.lines) {
      const n = Number.parseInt(line.color.slice(1), 16);
      const rgb = [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
      const place = (s: Spot) => [s.x, s.y, this.heights[s.from]! + (this.heights[s.to]! - this.heights[s.from]!) * s.t];
      this.strips.push([out.length / STRIDE, spots.length * 2]);
      spots.forEach((s, i) => {
        const [here, prev, next] = [place(s), place(spots[Math.max(0, i - 1)]!), place(spots[Math.min(spots.length - 1, i + 1)]!)];
        for (const side of [-1, 1]) out.push(...here, ...prev, ...next, side, s.along, ...rgb, line.opacity, line.width / 2, line.dashed ? 1 : 0);
      });
    }
    return new Float32Array(out);
  }

  private program(g: WebGL2RenderingContext, shader: CustomRenderMethodInput["shaderData"]): Program | null {
    const known = this.programs.get(shader.variantName);
    if (known !== undefined) return known;
    const program = g.createProgram()!;
    for (const [type, source] of [[g.VERTEX_SHADER, VERT(shader.vertexShaderPrelude, shader.define)], [g.FRAGMENT_SHADER, FRAG]] as const) {
      const s = g.createShader(type)!;
      g.shaderSource(s, source);
      g.compileShader(s);
      if (!g.getShaderParameter(s, g.COMPILE_STATUS)) console.error("FlatRoute shader:", g.getShaderInfoLog(s));
      g.attachShader(program, s);
    }
    g.linkProgram(program);
    const ok = g.getProgramParameter(program, g.LINK_STATUS);
    if (!ok) console.error("FlatRoute link:", g.getProgramInfoLog(program));
    const made = ok
      ? {
          program,
          loc: Object.fromEntries(UNIFORMS.map((n) => [n, g.getUniformLocation(program, n)])),
          attr: Object.fromEntries(LAYOUT.map(([n]) => [n, g.getAttribLocation(program, n)])),
        }
      : null;
    this.programs.set(shader.variantName, made);
    return made;
  }

  render(gl: WebGLRenderingContext | WebGL2RenderingContext, args: CustomRenderMethodInput) {
    const g = gl as WebGL2RenderingContext;
    if (!this.map || !this.buffer || !this.lines.length) return;
    const p = this.program(g, args.shaderData);
    if (!p) return;
    this.measure(this.map);
    g.bindBuffer(g.ARRAY_BUFFER, this.buffer);
    if (this.dirty) g.bufferData(g.ARRAY_BUFFER, this.vertices(), g.DYNAMIC_DRAW);
    this.dirty = false;

    const d = args.defaultProjectionData;
    g.useProgram(p.program);
    g.uniformMatrix4fv(p.loc.u_projection_matrix!, false, d.mainMatrix as Float32Array);
    g.uniform4f(p.loc.u_projection_tile_mercator_coords!, ...d.tileMercatorCoords);
    g.uniform4f(p.loc.u_projection_clipping_plane!, ...d.clippingPlane);
    g.uniform4f(p.loc.u_projection_tile_origin!, ...d.tileOrigin);
    g.uniform2f(p.loc.u_projection_tile_origin_position!, ...d.tileOriginPosition);
    g.uniform1f(p.loc.u_projection_transition!, d.projectionTransition);
    g.uniformMatrix4fv(p.loc.u_projection_fallback_matrix!, false, d.fallbackMatrix as Float32Array);
    g.uniform1f(p.loc.u_exag!, 1); // the heights come from the relief as it is drawn
    const canvas = this.map.getCanvas();
    g.uniform2f(p.loc.u_viewport!, canvas.width, canvas.height);
    g.uniform1f(p.loc.u_dpr!, window.devicePixelRatio || 1);
    // Dashes of 6 to 12 pixels, that do not creep while you zoom.
    g.uniform1f(p.loc.u_dash!, (512 * 2 ** Math.floor(this.map.getZoom())) / 12);

    g.enable(g.BLEND);
    g.blendFunc(g.ONE, g.ONE_MINUS_SRC_ALPHA);
    g.disable(g.DEPTH_TEST);
    g.depthMask(false);
    g.disable(g.CULL_FACE);
    let offset = 0;
    for (const [name, size] of LAYOUT) {
      const l = p.attr[name]!;
      if (l >= 0) {
        g.enableVertexAttribArray(l);
        g.vertexAttribPointer(l, size, g.FLOAT, false, STRIDE * 4, offset * 4);
      }
      offset += size;
    }
    for (const [first, count] of this.strips) g.drawArrays(g.TRIANGLE_STRIP, first, count);
    for (const l of Object.values(p.attr)) if (l >= 0) g.disableVertexAttribArray(l);
    g.depthMask(true);
    g.enable(g.DEPTH_TEST);
  }
}

/** Draws these lines straight over the relief, under the names on the map. Nothing for null. */
export function useFlatRoute(id: string, lines: FlatLine[] | null) {
  const map = useMapInstance();
  const layer = useRef<FlatRouteLayer | null>(null);
  const on = Boolean(lines?.length);
  useEffect(() => {
    if (!map || !on || map.getLayer(id)) return;
    const l = (layer.current = new FlatRouteLayer(id));
    map.addLayer(l, map.getStyle().layers?.find((s) => s.type === "symbol")?.id);
    return () => {
      layer.current = null;
      if (map.getLayer(id)) map.removeLayer(id);
    };
  }, [map, id, on]);
  useEffect(() => {
    if (lines) layer.current?.setLines(lines);
  }, [map, id, on, lines]);
}
