import type { ComponentType, SVGProps } from "react";
import { Link, useLocation } from "react-router";
import { AddonsIcon, CabinPaIcon, CommunityIcon, ControlsIcon, LogbookIcon, PlaneIcon, RouteIcon } from "../components/icons";
import { placeOf, SOON, usePlaces } from "./places";

const ICONS: Record<string, ComponentType<SVGProps<SVGSVGElement>>> = { Fly: PlaneIcon, Live: PlaneIcon, Plan: RouteIcon, Logbook: LogbookIcon, "Add-ons": AddonsIcon, Controls: ControlsIcon, Cabin: CabinPaIcon, Community: CommunityIcon };

/** On a phone the places do not fit in the title bar: they are under your thumb. */
export function BottomBar() {
  const { pathname } = useLocation();
  const { places } = usePlaces();
  const here = placeOf(pathname, places);
  return (
    <nav aria-label="Main" className="frame bottom-bar">
      {places.map((p) => {
        const Icon = ICONS[p.label];
        if (p.locked)
          return (
            <button key={p.label} disabled title={SOON}>
              <Icon width={23} height={23} />
              {p.label}
            </button>
          );
        return (
          <Link key={p.label} to={p.screens[0].to} aria-current={p === here ? "page" : undefined}>
            <Icon width={23} height={23} />
            {p.label}
          </Link>
        );
      })}
    </nav>
  );
}
