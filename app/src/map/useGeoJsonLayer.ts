import type { GeoJSONSource, GeoJSONSourceSpecification, LayerSpecification } from "maplibre-gl";
import { useEffect, useRef } from "react";
import { useMapInstance } from "./MapProvider";
import { addPointerTarget, type FeatureHit } from "./pointer";

// Omit per layer type, so type-specific keys such as `filter` stay allowed.
type WithoutSource<T> = T extends unknown ? Omit<T, "source"> : never;
type Layer = WithoutSource<LayerSpecification> & { id: string };

/** False for an empty collection: nothing there to draw, click or hover. */
const hasFeatures = (data: GeoJSONSourceSpecification["data"]) => typeof data === "string" || !("features" in data) || data.features.length > 0;

/**
 * Layers without data are switched off: the map keeps tiles for every source
 * with a visible layer, empty or not, and places each of them on the terrain
 * for every frame.
 */
const visibility = (on: boolean) => (on ? "visible" : "none") as "visible" | "none";

/**
 * Adds a GeoJSON source with layers while the calling component is mounted,
 * updates its data on change and removes everything on unmount.
 */
export function useGeoJsonLayer(
  id: string,
  data: GeoJSONSourceSpecification["data"],
  layers: Layer[],
  opts: {
    beforeId?: string;
    onClick?: (e: FeatureHit) => void;
    /** Pointer rests on (feature) or leaves (null) the clickable layers. */
    onHover?: (e: FeatureHit | null) => void;
    /** Which layers take clicks and hover (default: all). */
    clickLayers?: string[];
    /** Extra GeoJSON source options (maxzoom, buffer, …), fixed per mount. */
    source?: Omit<GeoJSONSourceSpecification, "type" | "data">;
  } = {},
) {
  const map = useMapInstance();
  const layersRef = useRef(layers);
  const clickRef = useRef(opts.onClick);
  clickRef.current = opts.onClick;
  const hoverRef = useRef(opts.onHover);
  hoverRef.current = opts.onHover;
  const clickLayersRef = useRef(opts.clickLayers);
  const sourceRef = useRef(opts.source);
  const dataRef = useRef(data);
  dataRef.current = data;
  /** The data the map has, so the same data is not sent (and cut into tiles) twice. */
  const sent = useRef<GeoJSONSourceSpecification["data"] | null>(null);

  useEffect(() => {
    if (!map) return;
    // Another mounted component already owns this id: never crash the app over it.
    if (map.getSource(id)) {
      console.warn(`map source "${id}" is already in use; layer skipped`);
      return;
    }
    map.addSource(id, { ...sourceRef.current, type: "geojson", data });
    sent.current = data;
    const before = opts.beforeId && map.getLayer(opts.beforeId) ? opts.beforeId : undefined;
    for (const l of layersRef.current) {
      try {
        if (!map.getLayer(l.id)) map.addLayer({ ...l, layout: { ...l.layout, visibility: visibility(hasFeatures(data)) }, source: id } as LayerSpecification, before);
      } catch (e) {
        console.warn(`map layer "${l.id}"`, e);
      }
    }
    const removeTarget = addPointerTarget(map, {
      layers: clickLayersRef.current ?? layersRef.current.map((l) => l.id),
      active: () => hasFeatures(dataRef.current),
      onClick: () => clickRef.current,
      onHover: () => hoverRef.current,
    });
    return () => {
      removeTarget();
      sent.current = null;
      for (const l of layersRef.current) if (map.getLayer(l.id)) map.removeLayer(l.id);
      if (map.getSource(id)) map.removeSource(id);
    };
    // data updates are handled below; the layer set is fixed per mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, id]);

  // New data while the pilot zooms waits for the end of the zoom: every
  // setData re-cuts the source's tiles and places all the map's symbols
  // again, which made zooming stutter with live traffic (updated every second).
  useEffect(() => {
    if (!map || sent.current === data) return;
    const apply = () => {
      const source = map.getSource(id) as GeoJSONSource | undefined;
      if (!source) return;
      const on = hasFeatures(data);
      const was = sent.current !== null && hasFeatures(sent.current);
      if (!on && !was) return; // still nothing (live traffic reports every second)
      if (on !== was) {
        for (const l of layersRef.current) if (map.getLayer(l.id)) map.setLayoutProperty(l.id, "visibility", visibility(on));
      }
      sent.current = data;
      source.setData(data);
    };
    if (!map.isZooming()) {
      apply();
      return;
    }
    map.once("zoomend", apply);
    return () => {
      map.off("zoomend", apply);
    };
  }, [map, id, data]);
}
