import { MercatorCoordinate, type CustomLayerInterface, type CustomRenderMethodInput, type Map as MlMap } from "maplibre-gl";
import { useEffect, useMemo, useRef } from "react";
import { altScale, pxMetres, unwrap } from "../lib/map";
import { useMapInstance } from "./MapProvider";

/**
 * The flight path in 3D, drawn with WebGL in a custom map layer: a smooth
 * curtain from the ground up to the altitude flown, coloured by altitude and
 * fading towards the ground, with a crisp top edge (the path itself) and thin
 * vertical lines. Altitudes are exaggerated by zoom (altScale), so a whole
 * route reads in 3D; works on the flat map and on the globe.
 */

type Pt = { lon: number; lat: number; alt: number };

/** Same stops as ALTITUDE_COLOR (feet → colour). */
const STOPS: [number, [number, number, number]][] = [
  [0, [0x22, 0xc5, 0x5e]],
  [5000, [0xa3, 0xe6, 0x35]],
  [15000, [0xfa, 0xcc, 0x15]],
  [25000, [0xf9, 0x73, 0x16]],
  [35000, [0xef, 0x44, 0x44]],
  [45000, [0xa7, 0x8b, 0xfa]],
];
function colour(ft: number): [number, number, number] {
  if (ft <= STOPS[0][0]) return STOPS[0][1].map((c) => c / 255) as [number, number, number];
  for (let i = 1; i < STOPS.length; i++) {
    const [f1, c1] = STOPS[i];
    const [f0, c0] = STOPS[i - 1];
    if (ft <= f1) {
      const k = (ft - f0) / (f1 - f0);
      return [0, 1, 2].map((j) => (c0[j] + (c1[j] - c0[j]) * k) / 255) as [number, number, number];
    }
  }
  return STOPS[STOPS.length - 1][1].map((c) => c / 255) as [number, number, number];
}

// Per vertex: x, y (mercator 0..1), altitude ft, top (0 ground / 1 path), band (1 = lower edge of the top band), r, g, b, kind (0 curtain, 1 band, 2 line)
const STRIDE = 9;

function build(points: Pt[]) {
  const coords = unwrap(points.map((p) => [p.lon, p.lat]));
  const xy = coords.map(([lon, lat]) => {
    const m = MercatorCoordinate.fromLngLat([lon, Math.max(-85, Math.min(85, lat))]);
    return [m.x, m.y];
  });
  const curtain: number[] = [];
  const band: number[] = [];
  const lines: number[] = [];
  const v = (out: number[], i: number, top: number, b: number, kind: number) => {
    const alt = Math.max(0, points[i].alt);
    out.push(xy[i][0], xy[i][1], alt, top, b, ...colour(alt), kind);
  };
  for (let i = 0; i < points.length; i++) {
    v(curtain, i, 0, 0, 0);
    v(curtain, i, 1, 0, 0);
    v(band, i, 1, 1, 1);
    v(band, i, 1, 0, 1);
  }
  // A vertical line every few points (about every 25 in long flights).
  const every = Math.max(1, Math.round(points.length / 40));
  for (let i = 0; i < points.length; i += every) {
    if (points[i].alt <= 0) continue;
    v(lines, i, 0, 0, 2);
    v(lines, i, 1, 0, 2);
  }
  return { curtain: new Float32Array(curtain), band: new Float32Array(band), lines: new Float32Array(lines) };
}

const FRAG = `#version 300 es
precision mediump float;
in vec3 v_color;
in float v_top;
in float v_kind;
out vec4 fragColor;
void main() {
  float a = v_kind < 0.5 ? mix(0.06, 0.42, v_top * v_top) : v_kind < 1.5 ? 0.95 : 0.22 * v_top;
  fragColor = vec4(v_color * a, a);
}`;

const vert = (prelude: string, define: string) => `#version 300 es
${prelude}
${define}
in vec2 a_pos;
in float a_alt;
in float a_top;
in float a_band;
in vec3 a_color;
in float a_kind;
uniform float u_exag;
uniform float u_band;
out vec3 v_color;
out float v_top;
out float v_kind;
void main() {
  float h = a_alt * 0.3048 * u_exag;
  float e = max(0.0, a_top * h - a_band * min(u_band, h));
  #ifndef GLOBE
  // On the flat map the height is in mercator units, not metres.
  e *= cosh(3.14159265 * (1.0 - 2.0 * a_pos.y)) / 40075016.686;
  #endif
  gl_Position = projectTileFor3D(a_pos, e);
  v_color = a_color;
  v_top = a_top;
  v_kind = a_kind;
}`;

type Program = { program: WebGLProgram; loc: Record<string, WebGLUniformLocation | null>; attr: Record<string, number> };

class FlightPathLayer implements CustomLayerInterface {
  type = "custom" as const;
  renderingMode = "3d" as const;
  private map: MlMap | null = null;
  private programs = new Map<string, Program>();
  private buffers: { curtain: WebGLBuffer; band: WebGLBuffer; lines: WebGLBuffer } | null = null;
  private counts = { curtain: 0, band: 0, lines: 0 };
  private data: ReturnType<typeof build> | null = null;
  private dirty = false;

  constructor(public id: string) {}

  setPoints(points: Pt[]) {
    this.data = build(points);
    this.dirty = true;
    this.map?.triggerRepaint();
  }

  onAdd(map: MlMap, gl: WebGLRenderingContext | WebGL2RenderingContext) {
    this.map = map;
    this.buffers = { curtain: gl.createBuffer()!, band: gl.createBuffer()!, lines: gl.createBuffer()! };
    this.dirty = true;
  }

  onRemove(_map: MlMap, gl: WebGLRenderingContext | WebGL2RenderingContext) {
    for (const p of this.programs.values()) gl.deleteProgram(p.program);
    if (this.buffers) for (const b of Object.values(this.buffers)) gl.deleteBuffer(b);
    this.programs.clear();
    this.buffers = null;
    this.map = null;
  }

  private program(gl: WebGL2RenderingContext, shader: CustomRenderMethodInput["shaderData"]): Program | null {
    const cached = this.programs.get(shader.variantName);
    if (cached) return cached;
    const compile = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        console.error("FlightPath3D shader:", gl.getShaderInfoLog(s));
        return null;
      }
      return s;
    };
    const vs = compile(gl.VERTEX_SHADER, vert(shader.vertexShaderPrelude, shader.define));
    const fs = compile(gl.FRAGMENT_SHADER, FRAG);
    if (!vs || !fs) return null;
    const program = gl.createProgram()!;
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      console.error("FlightPath3D link:", gl.getProgramInfoLog(program));
      return null;
    }
    const names = [
      "u_projection_matrix",
      "u_projection_tile_mercator_coords",
      "u_projection_clipping_plane",
      "u_projection_tile_origin",
      "u_projection_tile_origin_position",
      "u_projection_transition",
      "u_projection_fallback_matrix",
      "u_exag",
      "u_band",
    ];
    const loc = Object.fromEntries(names.map((n) => [n, gl.getUniformLocation(program, n)]));
    const attr = Object.fromEntries(["a_pos", "a_alt", "a_top", "a_band", "a_color", "a_kind"].map((n) => [n, gl.getAttribLocation(program, n)]));
    const p = { program, loc, attr };
    this.programs.set(shader.variantName, p);
    return p;
  }

  render(gl: WebGLRenderingContext | WebGL2RenderingContext, args: CustomRenderMethodInput) {
    const g = gl as WebGL2RenderingContext;
    if (!this.map || !this.buffers || !this.data) return;
    if (this.dirty) {
      for (const k of ["curtain", "band", "lines"] as const) {
        g.bindBuffer(g.ARRAY_BUFFER, this.buffers[k]);
        g.bufferData(g.ARRAY_BUFFER, this.data[k], g.STATIC_DRAW);
        this.counts[k] = this.data[k].length / STRIDE;
      }
      this.dirty = false;
    }
    if (this.counts.curtain < 4) return;
    const p = this.program(g, args.shaderData);
    if (!p) return;
    const d = args.defaultProjectionData;
    const zoom = this.map.getZoom();
    g.useProgram(p.program);
    g.uniformMatrix4fv(p.loc.u_projection_matrix, false, d.mainMatrix as Float32Array);
    g.uniform4f(p.loc.u_projection_tile_mercator_coords, ...d.tileMercatorCoords);
    g.uniform4f(p.loc.u_projection_clipping_plane, ...d.clippingPlane);
    g.uniform4f(p.loc.u_projection_tile_origin, ...d.tileOrigin);
    g.uniform2f(p.loc.u_projection_tile_origin_position, ...d.tileOriginPosition);
    g.uniform1f(p.loc.u_projection_transition, d.projectionTransition);
    g.uniformMatrix4fv(p.loc.u_projection_fallback_matrix, false, d.fallbackMatrix as Float32Array);
    g.uniform1f(p.loc.u_exag, altScale(zoom));
    g.uniform1f(p.loc.u_band, pxMetres(zoom, 3));

    g.enable(g.BLEND);
    g.blendFunc(g.ONE, g.ONE_MINUS_SRC_ALPHA);
    g.enable(g.DEPTH_TEST);
    g.depthFunc(g.LEQUAL);
    g.depthMask(false);
    g.disable(g.CULL_FACE);

    const draw = (buf: WebGLBuffer, mode: number, count: number) => {
      g.bindBuffer(g.ARRAY_BUFFER, buf);
      const f = 4;
      const set = (name: string, size: number, offset: number) => {
        const l = p.attr[name];
        if (l < 0) return;
        g.enableVertexAttribArray(l);
        g.vertexAttribPointer(l, size, g.FLOAT, false, STRIDE * f, offset * f);
      };
      set("a_pos", 2, 0);
      set("a_alt", 1, 2);
      set("a_top", 1, 3);
      set("a_band", 1, 4);
      set("a_color", 3, 5);
      set("a_kind", 1, 8);
      g.drawArrays(mode, 0, count);
    };
    draw(this.buffers.curtain, g.TRIANGLE_STRIP, this.counts.curtain);
    if (this.counts.lines) draw(this.buffers.lines, g.LINES, this.counts.lines);
    draw(this.buffers.band, g.TRIANGLE_STRIP, this.counts.band);
    for (const l of Object.values(p.attr)) if (l >= 0) g.disableVertexAttribArray(l);
    g.depthMask(true);
  }
}

/** Shows the 3D flight path for `points` while `visible`, under the map labels. */
export function useFlightPath3D(id: string, points: Pt[], visible: boolean) {
  const map = useMapInstance();
  const layer = useRef<FlightPathLayer | null>(null);
  const pts = useMemo(() => points.filter((p) => Number.isFinite(p.lon) && Number.isFinite(p.lat) && Number.isFinite(p.alt)), [points]);

  useEffect(() => {
    if (!map || !visible) return;
    const l = new FlightPathLayer(id);
    layer.current = l;
    const firstSymbol = map.getStyle().layers?.find((s) => s.type === "symbol")?.id;
    map.addLayer(l, firstSymbol);
    return () => {
      layer.current = null;
      if (map.getLayer(id)) map.removeLayer(id);
    };
  }, [map, id, visible]);

  useEffect(() => {
    layer.current?.setPoints(pts);
  }, [pts, visible, map]);
}
