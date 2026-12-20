import type { GeoJSONSource, GeoJSONSourceSpecification, LayerSpecification, MapLayerMouseEvent } from "maplibre-gl";
import { useEffect, useRef } from "react";
import { useMapInstance } from "./MapProvider";

// Omit per layer type, so type-specific keys such as `filter` stay allowed.
type WithoutSource<T> = T extends unknown ? Omit<T, "source"> : never;
type Layer = WithoutSource<LayerSpecification> & { id: string };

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
    onClick?: (e: MapLayerMouseEvent) => void;
    /** Pointer moves over (feature) or off (null) the clickable layers. */
    onHover?: (e: MapLayerMouseEvent | null) => void;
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

  useEffect(() => {
    if (!map) return;
    // Another mounted component already owns this id: never crash the app over it.
    if (map.getSource(id)) {
      console.warn(`map source "${id}" is already in use; layer skipped`);
      return;
    }
    map.addSource(id, { ...sourceRef.current, type: "geojson", data });
    const before = opts.beforeId && map.getLayer(opts.beforeId) ? opts.beforeId : undefined;
    for (const l of layersRef.current) {
      try {
        if (!map.getLayer(l.id)) map.addLayer({ ...l, source: id } as LayerSpecification, before);
      } catch (e) {
        console.warn(`map layer "${l.id}"`, e);
      }
    }
    const clickable = clickLayersRef.current ?? layersRef.current.map((l) => l.id);
    const onClick = (e: MapLayerMouseEvent) => clickRef.current?.(e);
    const enter = () => clickRef.current && (map.getCanvas().style.cursor = "pointer");
    const leave = () => {
      map.getCanvas().style.cursor = "";
      hoverRef.current?.(null);
    };
    const move = (e: MapLayerMouseEvent) => hoverRef.current?.(e);
    for (const l of clickable) {
      map.on("click", l, onClick);
      map.on("mouseenter", l, enter);
      map.on("mouseleave", l, leave);
      map.on("mousemove", l, move);
    }
    return () => {
      for (const l of clickable) {
        map.off("click", l, onClick);
        map.off("mouseenter", l, enter);
        map.off("mouseleave", l, leave);
        map.off("mousemove", l, move);
      }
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
    if (!map) return;
    const apply = () => (map.getSource(id) as GeoJSONSource | undefined)?.setData(data);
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
