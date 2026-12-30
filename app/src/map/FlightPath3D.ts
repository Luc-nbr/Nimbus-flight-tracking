import { MercatorCoordinate, type CustomLayerInterface, type CustomRenderMethodInput, type Map as MlMap } from "maplibre-gl";
import { useEffect, useMemo, useRef } from "react";
import { altitudeRgb, getAltitudeStops, useAltitudeStops, type AltitudeStop } from "../lib/altitudeColors";
import { getPrefs, usePrefs } from "../lib/prefs";
import { altScale, planeImage, unwrap } from "../lib/map";
import { useMapInstance } from "./MapProvider";

/**
 * The flight path in 3D, drawn with WebGL in a custom map layer: a solid
 * curtain from the ground up to the altitude flown, coloured by altitude (the
 * pilot's colours, lib/altitudeColors) and darker towards the ground, thin
 * vertical lines, and on top the path itself as a ribbon of constant screen
 * width with soft edges and a dark outline, so it stays visible from every
 * camera angle (also looking along the path, where the curtain is edge-on)
 * and never shows jagged edges. The aircraft sits on the path. Altitudes are
 * exaggerated a little when zoomed out (altScale) so a route reads in 3D.
 *
 * The layer stays on the map while its screen is open and only draws when
 * `visible`, so tilting into 3D never waits for shaders or a style change.
 */

type Pt = { lon: number; lat: number; alt: number };
/** The aircraft. `extend`: it is newer than the last point, so the path runs on to it (live flight). */
export type Head = { lon: number; lat: number; alt: number; heading: number; color: string; extend?: boolean };

/** Width of the path ribbon in CSS pixels (outline included). */
const RIBBON_PX = 6;

/** Length of the aircraft in CSS pixels: a little smaller when you see the whole globe. */
const planePx = (zoom: number) => 28 + 4 * Math.max(0, Math.min(1, (zoom - 3) / 3));
/** With the camera flying along: a little larger close in, but the airport around it stays in sight. */
const alongPx = (zoom: number) => planePx(zoom) + 16 * Math.max(0, Math.min(1, (zoom - 7) / 6));

// Curtain, lines and aircraft, per vertex: x, y (mercator 0..1), altitude ft, top (0 ground / 1 path), r, g, b, kind (0 curtain, 2 line, 3 aircraft)
const STRIDE = 8;
// Ribbon, per vertex: x, y, alt, prev x, y, alt, next x, y, alt, side (-1 / 1), r, g, b
const RSTRIDE = 13;

export function mercator(lon: number, lat: number) {
  const m = MercatorCoordinate.fromLngLat([lon, Math.max(-85, Math.min(85, lat))]);
  return [m.x, m.y];
}

function build(points: Pt[], head: Head | null, stops: AltitudeStop[]) {
  const all = head?.extend ? [...points, head] : points;
  const coords = unwrap(all.map((p) => [p.lon, p.lat]));
  const xy = coords.map(([lon, lat]) => mercator(lon, lat));
  // The aircraft, on the same side of the date line as the path.
  let headXy: number[] | null = null;
  if (head?.extend) headXy = xy[xy.length - 1];
  else if (head) {
    const last = coords.at(-1);
    const [lon] = unwrap(last ? [last, [head.lon, head.lat]] : [[head.lon, head.lat]]).at(-1)!;
    headXy = mercator(lon, head.lat);
  }
  const alts = all.map((p) => Math.max(0, p.alt));
  const colours = alts.map((a) => altitudeRgb(a, stops));
  const curtain: number[] = [];
  const lines: number[] = [];
  const ribbon: number[] = [];
  const v = (out: number[], i: number, top: number, kind: number) => out.push(xy[i][0], xy[i][1], alts[i], top, ...colours[i], kind);
  for (let i = 0; i < all.length; i++) {
    v(curtain, i, 0, 0);
    v(curtain, i, 1, 0);
    const p = Math.max(0, i - 1);
    const n = Math.min(all.length - 1, i + 1);
    for (const side of [-1, 1]) {
      ribbon.push(xy[i][0], xy[i][1], alts[i], xy[p][0], xy[p][1], alts[p], xy[n][0], xy[n][1], alts[n], side, ...colours[i]);
    }
  }
  // A vertical line every few points (about 40 along a long flight).
  const every = Math.max(1, Math.round(all.length / 40));
  for (let i = 0; i < all.length; i += every) {
    if (alts[i] <= 0) continue;
    v(lines, i, 0, 2);
    v(lines, i, 1, 2);
  }
  // The aircraft: a flat square at its altitude, the corners' icon coordinates in the colour slot.
  const plane: number[] = [];
  if (head && headXy) for (const [u, v] of [[0, 0], [1, 0], [0, 1], [1, 1]]) plane.push(headXy[0], headXy[1], Math.max(0, head.alt), 1, u, v, 0, 3);
  return { curtain: new Float32Array(curtain), lines: new Float32Array(lines), plane: new Float32Array(plane), ribbon: new Float32Array(ribbon) };
}

/**
 * A point at an altitude (feet) on screen. The globe wants the height in
 * metres; the flat map (and the flat part of the globe's blend into the flat
 * map when zoomed in close) in mercator units. MapLibre's projectTileFor3D
 * gives both parts the same number, which made the path shoot up into a
 * giant wall past zoom 10: so the globe variant mixes the two itself.
 */
export const ELEVATION = `
vec4 project3d(vec2 pos, float alt) {
  float metres = alt * 0.3048 * u_exag;
  float merc = metres * cosh(3.14159265 * (1.0 - 2.0 * pos.y)) / 40075016.686;
  #ifdef GLOBE
  vec3 sphere = projectToSphereOffset(pos, pos);
  vec3 raised = sphere * (1.0 + metres / GLOBE_RADIUS) + globeTileOrigin() * (metres / GLOBE_RADIUS);
  vec4 globe = u_projection_matrix * vec4(raised, 1.0);
  if (u_projection_transition > 0.999) return globe;
  vec4 flat_ = u_projection_fallback_matrix * vec4(pos, merc, 1.0);
  return mix(flat_, globe, u_projection_transition);
  #else
  return projectTileFor3D(pos, merc);
  #endif
}`;

const FRAG = `#version 300 es
precision mediump float;
in vec3 v_color;
in float v_top;
in float v_kind;
uniform sampler2D u_icon;
uniform float u_wall;
out vec4 fragColor;
void main() {
  if (v_kind > 2.5) {
    // The aircraft, lying flat on its path (icon coordinates in v_color).
    vec4 t = texture(u_icon, v_color.xy);
    if (t.a < 0.02) discard;
    fragColor = t;
    return;
  }
  // The wall at the pilot's opacity (premultiplied); its posts a little stronger.
  vec3 col = v_kind < 0.5 ? v_color * mix(0.22, 0.72, v_top * v_top) : v_color * 0.42;
  float a = v_kind < 0.5 ? u_wall : min(1.0, u_wall * 1.6);
  if (a < 0.004) discard;
  fragColor = vec4(col * a, a);
}`;

const vert = (prelude: string, define: string) => `#version 300 es
${prelude}
${define}
in vec2 a_pos;
in float a_alt;
in float a_top;
in vec3 a_color;
in float a_kind;
uniform float u_exag;
uniform float u_size;
uniform float u_heading;
uniform vec2 u_viewport;
uniform float u_plane_px;
out vec3 v_color;
out float v_top;
out float v_kind;
${ELEVATION}
vec2 toScreen(vec4 c) { return c.xy / c.w * u_viewport * 0.5; }
void main() {
  vec2 pos = a_pos;
  if (a_kind > 2.5) {
    // A corner of the aircraft square, turned to the heading on the map
    // (mercator y points south), so it lies flat whatever the camera does.
    vec2 fwd = vec2(sin(u_heading), -cos(u_heading));
    vec2 right = vec2(cos(u_heading), sin(u_heading));
    // The zoom only gives the size in the middle of the map: elsewhere on a turned
    // or tilted globe it came out several times too big or small. So see how long
    // u_size is on screen here (along its longest direction) and correct for it.
    vec4 c = project3d(a_pos, a_top * a_alt);
    vec4 r = project3d(a_pos + right * u_size, a_top * a_alt);
    vec4 f = project3d(a_pos + fwd * u_size, a_top * a_alt);
    float size = u_size;
    if (c.w > 0.0 && r.w > 0.0 && f.w > 0.0) {
      vec2 a = toScreen(r) - toScreen(c);
      vec2 b = toScreen(f) - toScreen(c);
      float half_sum = 0.5 * (dot(a, a) + dot(b, b));
      float area = a.x * b.y - a.y * b.x;
      float longest = sqrt(half_sum + sqrt(max(0.0, half_sum * half_sum - area * area)));
      if (longest > 0.01) size *= u_plane_px / longest;
    }
    pos += ((a_color.x - 0.5) * right + (0.5 - a_color.y) * fwd) * size;
  }
  gl_Position = project3d(pos, a_top * a_alt);
  v_color = a_color;
  v_top = a_top;
  v_kind = a_kind;
}`;

/**
 * The path ribbon: each point is projected with its neighbours, and the two
 * vertices of a point are pushed apart on screen, square to the path, by half
 * the ribbon width (mitred at bends). v_dist is the distance from the centre
 * line in pixels, for the soft edge and the outline.
 */
const ribbonVert = (prelude: string, define: string) => `#version 300 es
${prelude}
${define}
in vec2 a_pos;
in float a_alt;
in vec2 a_prev;
in float a_prev_alt;
in vec2 a_next;
in float a_next_alt;
in float a_side;
in vec3 a_color;
uniform float u_exag;
uniform vec2 u_viewport;
uniform float u_half;
out vec3 v_color;
out float v_dist;
${ELEVATION}
vec2 toScreen(vec4 c) { return c.xy / c.w * u_viewport * 0.5; }
void main() {
  vec4 c = project3d(a_pos, a_alt);
  vec4 p = project3d(a_prev, a_prev_alt);
  vec4 n = project3d(a_next, a_next_alt);
  v_color = a_color;
  float half_w = u_half + 1.0; // one pixel more for the soft edge
  v_dist = a_side * half_w;
  if (c.w <= 0.0) { gl_Position = c; return; }
  vec2 sc = toScreen(c);
  vec2 d1 = p.w > 0.0 ? sc - toScreen(p) : vec2(0.0);
  vec2 d2 = n.w > 0.0 ? toScreen(n) - sc : vec2(0.0);
  vec2 t1 = length(d1) > 1e-3 ? normalize(d1) : vec2(0.0);
  vec2 t2 = length(d2) > 1e-3 ? normalize(d2) : vec2(0.0);
  vec2 t = t1 + t2;
  if (length(t) < 1e-3) t = length(t1) > 0.0 ? t1 : (length(t2) > 0.0 ? t2 : vec2(1.0, 0.0));
  t = normalize(t);
  vec2 nrm = vec2(-t.y, t.x);
  vec2 ref = length(t1) > 0.0 ? t1 : (length(t2) > 0.0 ? t2 : t);
  // Mitre: wider at a bend so the ribbon keeps its width, at most twice.
  float miter = 1.0 / max(0.5, dot(nrm, vec2(-ref.y, ref.x)));
  vec2 off = nrm * a_side * half_w * miter;
  c.xy += off / (u_viewport * 0.5) * c.w;
  gl_Position = c;
}`;

// highp: u_half is shared with the vertex shader, and strict drivers refuse differing precisions.
const RIBBON_FRAG = `#version 300 es
precision highp float;
in vec3 v_color;
in float v_dist;
uniform float u_half;
uniform float u_outline;
out vec4 fragColor;
void main() {
  float d = abs(v_dist);
  // Soft outer edge over one pixel, then a dark outline, then the colour.
  float alpha = clamp(u_half + 0.5 - d, 0.0, 1.0);
  float core = clamp(u_half - u_outline + 0.5 - d, 0.0, 1.0);
  vec3 col = mix(vec3(0.04, 0.05, 0.08), mix(v_color, vec3(1.0), 0.12), core);
  float a = alpha * mix(0.75, 1.0, core);
  fragColor = vec4(col * a, a);
}`;

type Program = { program: WebGLProgram; loc: Record<string, WebGLUniformLocation | null>; attr: Record<string, number> };
type Buffers = { curtain: WebGLBuffer; lines: WebGLBuffer; plane: WebGLBuffer; ribbon: WebGLBuffer };
const KINDS = ["curtain", "lines", "plane", "ribbon"] as const;

export const PROJECTION_UNIFORMS = [
  "u_projection_matrix",
  "u_projection_tile_mercator_coords",
  "u_projection_clipping_plane",
  "u_projection_tile_origin",
  "u_projection_tile_origin_position",
  "u_projection_transition",
  "u_projection_fallback_matrix",
];

export class FlightPathLayer implements CustomLayerInterface {
  type = "custom" as const;
  renderingMode = "3d" as const;
  private map: MlMap | null = null;
  private programs = new Map<string, Program>();
  private buffers: Buffers | null = null;
  private counts = { curtain: 0, lines: 0, plane: 0, ribbon: 0 };
  private data: ReturnType<typeof build> | null = null;
  private dirty = false;
  private visible = false;
  private heading = 0;
  private texture: WebGLTexture | null = null;
  private textureColor: string | null = null;
  private wantColor: string | null = null;

  /** The aircraft while the camera flies along: where it is at this moment, between two reports. */
  private live: Omit<Head, "color"> | null = null;

  constructor(public id: string) {}

  setLive(head: Omit<Head, "color"> | null) {
    if (!head && !this.live) return;
    this.live = head;
    this.map?.triggerRepaint();
  }

  setPoints(points: Pt[], head: Head | null, stops: AltitudeStop[] = getAltitudeStops()) {
    this.data = build(points, head, stops);
    this.heading = head?.heading ?? 0;
    this.wantColor = head?.color ?? null;
    this.dirty = true;
    if (this.visible) this.map?.triggerRepaint();
  }

  setVisible(v: boolean) {
    if (v === this.visible) return;
    this.visible = v;
    this.map?.triggerRepaint();
  }

  onAdd(map: MlMap, gl: WebGLRenderingContext | WebGL2RenderingContext) {
    this.map = map;
    this.buffers = { curtain: gl.createBuffer()!, lines: gl.createBuffer()!, plane: gl.createBuffer()!, ribbon: gl.createBuffer()! };
    this.texture = gl.createTexture();
    this.textureColor = null;
    this.dirty = true;
  }

  onRemove(_map: MlMap, gl: WebGLRenderingContext | WebGL2RenderingContext) {
    for (const p of this.programs.values()) gl.deleteProgram(p.program);
    if (this.buffers) for (const b of Object.values(this.buffers)) gl.deleteBuffer(b);
    if (this.texture) gl.deleteTexture(this.texture);
    this.programs.clear();
    this.buffers = null;
    this.texture = null;
    this.map = null;
  }

  private program(gl: WebGL2RenderingContext, shader: CustomRenderMethodInput["shaderData"], kind: "main" | "ribbon"): Program | null {
    const key = `${shader.variantName}:${kind}`;
    const cached = this.programs.get(key);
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
    const ribbon = kind === "ribbon";
    const vs = compile(gl.VERTEX_SHADER, (ribbon ? ribbonVert : vert)(shader.vertexShaderPrelude, shader.define));
    const fs = compile(gl.FRAGMENT_SHADER, ribbon ? RIBBON_FRAG : FRAG);
    if (!vs || !fs) return null;
    const program = gl.createProgram()!;
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      console.error("FlightPath3D link:", gl.getProgramInfoLog(program));
      return null;
    }
    const names = [...PROJECTION_UNIFORMS, "u_exag", ...(ribbon ? ["u_viewport", "u_half", "u_outline"] : ["u_size", "u_icon", "u_heading", "u_wall", "u_viewport", "u_plane_px"])];
    const attrs = ribbon
      ? ["a_pos", "a_alt", "a_prev", "a_prev_alt", "a_next", "a_next_alt", "a_side", "a_color"]
      : ["a_pos", "a_alt", "a_top", "a_color", "a_kind"];
    const loc = Object.fromEntries(names.map((n) => [n, gl.getUniformLocation(program, n)]));
    const attr = Object.fromEntries(attrs.map((n) => [n, gl.getAttribLocation(program, n)]));
    const p = { program, loc, attr };
    this.programs.set(key, p);
    return p;
  }

  private uploadIcon(gl: WebGL2RenderingContext) {
    if (!this.texture || !this.wantColor || this.wantColor === this.textureColor) return;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, planeImage(this.wantColor, 128));
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.textureColor = this.wantColor;
  }

  private setProjection(g: WebGL2RenderingContext, p: Program, d: CustomRenderMethodInput["defaultProjectionData"], exag: number) {
    g.useProgram(p.program);
    g.uniformMatrix4fv(p.loc.u_projection_matrix, false, d.mainMatrix as Float32Array);
    g.uniform4f(p.loc.u_projection_tile_mercator_coords, ...d.tileMercatorCoords);
    g.uniform4f(p.loc.u_projection_clipping_plane, ...d.clippingPlane);
    g.uniform4f(p.loc.u_projection_tile_origin, ...d.tileOrigin);
    g.uniform2f(p.loc.u_projection_tile_origin_position, ...d.tileOriginPosition);
    g.uniform1f(p.loc.u_projection_transition, d.projectionTransition);
    g.uniformMatrix4fv(p.loc.u_projection_fallback_matrix, false, d.fallbackMatrix as Float32Array);
    g.uniform1f(p.loc.u_exag, exag);
  }

  render(gl: WebGLRenderingContext | WebGL2RenderingContext, args: CustomRenderMethodInput) {
    const g = gl as WebGL2RenderingContext;
    if (!this.map || !this.buffers || !this.data) return;
    // Ready the shaders, buffers and icon even while hidden, so showing is instant.
    const p = this.program(g, args.shaderData, "main");
    const r = this.program(g, args.shaderData, "ribbon");
    if (!p || !r) return;
    if (this.dirty) {
      for (const k of KINDS) {
        g.bindBuffer(g.ARRAY_BUFFER, this.buffers[k]);
        g.bufferData(g.ARRAY_BUFFER, this.data[k], g.STATIC_DRAW);
        this.counts[k] = this.data[k].length / (k === "ribbon" ? RSTRIDE : STRIDE);
      }
      this.dirty = false;
    }
    this.uploadIcon(g);
    const live = this.live;
    if (live) {
      const [x, y] = mercator(live.lon, live.lat);
      const corners = [[0, 0], [1, 0], [0, 1], [1, 1]].flatMap(([u, v]) => [x, y, Math.max(0, live.alt), 1, u, v, 0, 3]);
      g.bindBuffer(g.ARRAY_BUFFER, this.buffers.plane);
      g.bufferData(g.ARRAY_BUFFER, new Float32Array(corners), g.DYNAMIC_DRAW);
      this.counts.plane = 4;
      // The one of the last report comes back when the camera lets go.
      this.dirty = true;
    }
    // On the flat map there is only the aircraft, and only while the camera is with it.
    if (!this.visible && !live) return;
    const path = this.visible;
    if (this.counts.curtain < 4 && !this.counts.plane) return;

    const d = args.defaultProjectionData;
    const exag = altScale(this.map.getZoom());
    const dpr = window.devicePixelRatio || 1;

    g.enable(g.BLEND);
    g.blendFunc(g.ONE, g.ONE_MINUS_SRC_ALPHA);
    g.enable(g.DEPTH_TEST);
    g.depthFunc(g.LEQUAL);
    g.depthMask(true);
    g.disable(g.CULL_FACE);

    const draw = (prog: Program, buf: WebGLBuffer, mode: number, count: number, layout: [string, number][], stride: number) => {
      g.bindBuffer(g.ARRAY_BUFFER, buf);
      let offset = 0;
      for (const [name, size] of layout) {
        const l = prog.attr[name];
        if (l >= 0) {
          g.enableVertexAttribArray(l);
          g.vertexAttribPointer(l, size, g.FLOAT, false, stride * 4, offset * 4);
        }
        offset += size;
      }
      g.drawArrays(mode, 0, count);
      for (const l of Object.values(prog.attr)) if (l >= 0) g.disableVertexAttribArray(l);
    };
    const MAIN: [string, number][] = [["a_pos", 2], ["a_alt", 1], ["a_top", 1], ["a_color", 3], ["a_kind", 1]];
    const RIBBON: [string, number][] = [["a_pos", 2], ["a_alt", 1], ["a_prev", 2], ["a_prev_alt", 1], ["a_next", 2], ["a_next_alt", 1], ["a_side", 1], ["a_color", 3]];

    this.setProjection(g, p, d, exag);
    // Roughly the aircraft's length in mercator units (512 px world at zoom 0); the
    // shader makes it exactly planePx on screen (flatter when tilted: it lies flat).
    const zoom = this.map.getZoom();
    const px = live ? alongPx(zoom) : planePx(zoom);
    const canvas = this.map.getCanvas();
    g.uniform1f(p.loc.u_size, px / (512 * 2 ** zoom));
    g.uniform1f(p.loc.u_plane_px, px * dpr);
    g.uniform2f(p.loc.u_viewport, canvas.width, canvas.height);
    g.uniform1f(p.loc.u_heading, ((live?.heading ?? this.heading) * Math.PI) / 180);
    g.uniform1i(p.loc.u_icon, 0);
    const wall = Math.max(0, Math.min(1, getPrefs().pathWallOpacity ?? 0.5));
    g.uniform1f(p.loc.u_wall, wall);
    if (path && this.counts.curtain >= 4 && wall > 0.004) {
      // See-through: keep it out of the depth buffer, so the far side of a turn still shows.
      if (wall < 0.99) g.depthMask(false);
      draw(p, this.buffers.curtain, g.TRIANGLE_STRIP, this.counts.curtain, MAIN, STRIDE);
      if (this.counts.lines) draw(p, this.buffers.lines, g.LINES, this.counts.lines, MAIN, STRIDE);
      g.depthMask(true);
    }
    if (path && this.counts.ribbon >= 4) {
      // The ribbon lies at the curtain's top edge: pull it forward in depth, and
      // keep it out of the depth buffer so its soft edges blend cleanly.
      this.setProjection(g, r, d, exag);
      g.uniform2f(r.loc.u_viewport, canvas.width, canvas.height);
      g.uniform1f(r.loc.u_half, (RIBBON_PX / 2) * dpr);
      g.uniform1f(r.loc.u_outline, 1.25 * dpr);
      g.enable(g.POLYGON_OFFSET_FILL);
      g.polygonOffset(-4, -8);
      g.depthMask(false);
      draw(r, this.buffers.ribbon, g.TRIANGLE_STRIP, this.counts.ribbon, RIBBON, RSTRIDE);
      g.depthMask(true);
      g.disable(g.POLYGON_OFFSET_FILL);
    }
    if (this.counts.plane && this.textureColor) {
      // The aircraft on top of everything, so the path never hides it.
      g.useProgram(p.program);
      g.disable(g.DEPTH_TEST);
      g.activeTexture(g.TEXTURE0);
      g.bindTexture(g.TEXTURE_2D, this.texture);
      draw(p, this.buffers.plane, g.TRIANGLE_STRIP, this.counts.plane, MAIN, STRIDE);
    }

    // The globe's atmosphere haze is drawn after every layer, wherever nothing
    // wrote depth. The ribbon, the see-through wall and the aircraft write none
    // (for clean blending), so the haze band at the horizon covered them. Write
    // their depth now, colour off, so the haze goes around them, not over them.
    g.enable(g.DEPTH_TEST);
    g.colorMask(false, false, false, false);
    g.depthMask(true);
    if (path && this.counts.curtain >= 4 && wall > 0.004) {
      g.useProgram(p.program);
      draw(p, this.buffers.curtain, g.TRIANGLE_STRIP, this.counts.curtain, MAIN, STRIDE);
    }
    if (path && this.counts.ribbon >= 4) {
      g.useProgram(r.program);
      g.enable(g.POLYGON_OFFSET_FILL);
      g.polygonOffset(-4, -8);
      draw(r, this.buffers.ribbon, g.TRIANGLE_STRIP, this.counts.ribbon, RIBBON, RSTRIDE);
      g.disable(g.POLYGON_OFFSET_FILL);
    }
    if (this.counts.plane && this.textureColor) {
      g.useProgram(p.program);
      g.depthFunc(g.ALWAYS);
      draw(p, this.buffers.plane, g.TRIANGLE_STRIP, this.counts.plane, MAIN, STRIDE);
      g.depthFunc(g.LEQUAL);
    }
    g.colorMask(true, true, true, true);
  }
}

/**
 * Shows the 3D flight path for `points` while `visible`, under the map labels,
 * with the aircraft (`head`) sitting on its end.
 */
export function useFlightPath3D(id: string, points: Pt[], visible: boolean, head: Head | null = null) {
  const map = useMapInstance();
  const stops = useAltitudeStops();
  const layer = useRef<FlightPathLayer | null>(null);
  const pts = useMemo(() => points.filter((p) => Number.isFinite(p.lon) && Number.isFinite(p.lat) && Number.isFinite(p.alt)), [points]);
  const okHead = head && Number.isFinite(head.lon) && Number.isFinite(head.lat) && Number.isFinite(head.alt) ? head : null;
  const headKey = okHead ? `${okHead.lon},${okHead.lat},${okHead.alt},${okHead.heading},${okHead.color}` : "";
  const headRef = useRef(okHead);
  headRef.current = okHead;
  const visibleRef = useRef(visible);
  visibleRef.current = visible;

  // Added once per screen (not per tilt), so entering 3D needs no style change.
  useEffect(() => {
    if (!map) return;
    const l = new FlightPathLayer(id);
    layer.current = l;
    const firstSymbol = map.getStyle().layers?.find((s) => s.type === "symbol")?.id;
    map.addLayer(l, firstSymbol);
    l.setPoints(pts, headRef.current);
    l.setVisible(visibleRef.current);
    return () => {
      layer.current = null;
      if (map.getLayer(id)) map.removeLayer(id);
    };
    // points and visibility are pushed below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, id]);

  useEffect(() => {
    layer.current?.setPoints(pts, headRef.current, stops);
  }, [pts, headKey, map, stops]);

  useEffect(() => {
    layer.current?.setVisible(visible);
  }, [visible, map]);

  // The wall opacity is read while drawing: redraw when the pilot changes it.
  const wall = usePrefs().pathWallOpacity;
  useEffect(() => {
    if (visibleRef.current) map?.triggerRepaint();
  }, [wall, map]);
  return layer;
}
