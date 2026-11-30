import type { GeoJSONSource, GeoJSONSourceSpecification, LayerSpecification, MapLayerMouseEvent } from "maplibre-gl";
import { useEffect, useRef } from "react";
import { useMapInstance } from "./MapProvider";

type Layer = Omit<LayerSpecification, "source"> & { id: string };

/**
 * Adds a GeoJSON source with layers while the calling component is mounted,
 * updates its data on change and removes everything on unmount.
 */
export function useGeoJsonLayer(
  id: string,
  data: GeoJSONSourceSpecification["data"],
  layers: Layer[],
  opts: { beforeId?: string; onClick?: (e: MapLayerMouseEvent) => void } = {},
) {
  const map = useMapInstance();
  const layersRef = useRef(layers);
  const clickRef = useRef(opts.onClick);
  clickRef.current = opts.onClick;

  useEffect(() => {
    if (!map) return;
    map.addSource(id, { type: "geojson", data });
    const before = opts.beforeId && map.getLayer(opts.beforeId) ? opts.beforeId : undefined;
    for (const l of layersRef.current) map.addLayer({ ...l, source: id } as LayerSpecification, before);
    const clickable = layersRef.current.map((l) => l.id);
    const onClick = (e: MapLayerMouseEvent) => clickRef.current?.(e);
    const enter = () => clickRef.current && (map.getCanvas().style.cursor = "pointer");
    const leave = () => (map.getCanvas().style.cursor = "");
    for (const l of clickable) {
      map.on("click", l, onClick);
      map.on("mouseenter", l, enter);
      map.on("mouseleave", l, leave);
    }
    return () => {
      for (const l of clickable) {
        map.off("click", l, onClick);
        map.off("mouseenter", l, enter);
        map.off("mouseleave", l, leave);
      }
      for (const l of layersRef.current) if (map.getLayer(l.id)) map.removeLayer(l.id);
      if (map.getSource(id)) map.removeSource(id);
    };
    // data updates are handled below; the layer set is fixed per mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, id]);

  useEffect(() => {
    (map?.getSource(id) as GeoJSONSource | undefined)?.setData(data);
  }, [map, id, data]);
}
