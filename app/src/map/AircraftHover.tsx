import { Marker } from "maplibre-gl";
import { useEffect, useMemo, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { fmtAlt, fmtSpeed } from "../lib/units";
import { useMapInstance } from "./MapProvider";

export interface HoverInfo {
  callsign: string;
  /** Source label and colour, e.g. VATSIM in sky blue. */
  source: string;
  color: string;
  aircraft?: string | null;
  from?: string | null;
  to?: string | null;
  altitudeFt?: number | null;
  speedKt?: number | null;
  sub?: ReactNode;
}

/**
 * A small card above a hovered aircraft. It is a map marker, so it moves with
 * the aircraft (positions update every second) and with the map.
 */
export function AircraftHover({ at, info }: { at: [number, number] | null; info: HoverInfo | null }) {
  const map = useMapInstance();
  const el = useMemo(() => {
    const d = document.createElement("div");
    d.style.pointerEvents = "none";
    return d;
  }, []);
  const marker = useRef<Marker | null>(null);

  useEffect(() => {
    if (!map) return;
    marker.current = new Marker({ element: el, anchor: "bottom", offset: [0, -16] });
    return () => {
      marker.current?.remove();
      marker.current = null;
    };
  }, [map, el]);

  useEffect(() => {
    const m = marker.current;
    if (!map || !m) return;
    if (!at || !info) {
      m.remove();
      return;
    }
    m.setLngLat(at);
    if (!m.getElement().isConnected) m.addTo(map);
  }, [map, at?.[0], at?.[1], info]);

  if (!info) return null;
  return createPortal(
    <div className="pop-enter min-w-[150px] rounded-xl border border-edge bg-panel px-3 py-2 text-[12px]">
      <div className="flex items-center gap-2">
        <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: info.color }} aria-hidden />
        <span className="display text-body text-text">{info.callsign}</span>
        {info.aircraft && <span className="pill ml-auto !text-[10px]">{info.aircraft}</span>}
      </div>
      {(info.from || info.to) && (
        <div className="tabular mt-1 text-text">
          {info.from ?? "····"} <span className="text-muted">→</span> {info.to ?? "····"}
        </div>
      )}
      <div className="tabular mt-0.5 text-muted">
        {[info.altitudeFt != null ? fmtAlt(info.altitudeFt) : null, info.speedKt != null ? fmtSpeed(info.speedKt) : null].filter(Boolean).join(" · ")}
      </div>
      {info.sub && <div className="mt-0.5 truncate text-muted">{info.sub}</div>}
      <div className="mt-1 text-[10px] uppercase tracking-wide text-muted">{info.source}</div>
    </div>,
    el,
  );
}
