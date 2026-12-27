import type { ComponentType, SVGProps } from "react";
import { Link, useLocation } from "react-router";
import { AddonsIcon, CabinPaIcon, CommunityIcon, LogbookIcon, PlaneIcon } from "../components/icons";
import { PLACES, placeOf } from "./places";

const ICONS: Record<string, ComponentType<SVGProps<SVGSVGElement>>> = { Fly: PlaneIcon, Logbook: LogbookIcon, "Add-ons": AddonsIcon, Cabin: CabinPaIcon, Community: CommunityIcon };

/** On a phone the places do not fit in the title bar: they are under your thumb. */
export function BottomBar() {
  const { pathname } = useLocation();
  const here = placeOf(pathname);
  return (
    <nav aria-label="Main" className="frame z-20 hidden h-14 shrink-0 bg-bg pb-[env(safe-area-inset-bottom)] max-md:flex">
      {PLACES.map((p) => {
        const Icon = ICONS[p.label];
        return (
          <Link key={p.label} to={p.screens[0].to} aria-current={p === here ? "page" : undefined} className={`grid flex-1 place-content-center justify-items-center gap-0.5 text-[11px] ${p === here ? "text-accent" : "text-muted"}`}>
            <Icon width={20} height={20} />
            {p.label}
          </Link>
        );
      })}
    </nav>
  );
}
