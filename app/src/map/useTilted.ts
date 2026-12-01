import { useEffect, useState } from "react";
import { useLayers } from "../lib/networks";
import { useMapInstance } from "./MapProvider";

/**
 * True in the 3D view, and as soon as the map is tilted by hand (before the
 * gesture ends and 3D switches on), so the flight path rises while you drag.
 * Re-renders only when the answer changes.
 */
export function useTilted() {
  const map = useMapInstance();
  const { terrain3d } = useLayers();
  const [tilted, setTilted] = useState(false);
  useEffect(() => {
    if (!map) return;
    const on = () => setTilted(map.getPitch() > 2);
    on();
    map.on("pitch", on);
    return () => {
      map.off("pitch", on);
    };
  }, [map]);
  return terrain3d || tilted;
}
