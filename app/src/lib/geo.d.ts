// The little we use of two libraries that bring no types.
declare module "d3-geo" {
  type Point = [number, number];
  interface Projection {
    (p: Point): Point | null;
    rotate(angles: [number, number]): Projection;
    clipAngle(degrees: number): Projection;
    scale(k: number): Projection;
    translate(p: Point): Projection;
    precision(px: number): Projection;
  }
  interface Path {
    (shape: unknown): string | null;
  }
  /** From longitude and latitude in radians to a flat place. */
  export function geoProjection(raw: (x: number, y: number) => Point): Projection;
  export function geoOrthographic(): Projection;
  export function geoDistance(a: Point, b: Point): number;
  export function geoPath(projection: Projection, context?: CanvasRenderingContext2D): Path;
}
declare module "topojson-client" {
  export function feature(topology: unknown, object: unknown): unknown;
}
declare module "world-atlas/*.json" {
  const topology: { objects: { land: unknown } };
  export default topology;
}
