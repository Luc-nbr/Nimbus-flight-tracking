import { NavLink } from "react-router";
import { CommunityIcon, LogbookIcon, MapIcon, PlanIcon, SettingsIcon, StatsIcon } from "../components/icons";
import { useAuth } from "../lib/auth";
import type { TrackerStatus } from "../lib/tracker";

const ITEMS = [
  { to: "/", label: "Map", icon: MapIcon, end: true },
  { to: "/flights", label: "Your flights", icon: LogbookIcon },
  { to: "/plan", label: "Plan a flight", icon: PlanIcon },
  { to: "/community", label: "Community", icon: CommunityIcon },
  { to: "/stats", label: "Statistics", icon: StatsIcon },
];

function Item({ to, label, icon: Icon, end }: (typeof ITEMS)[number]) {
  return (
    <NavLink
      to={to}
      end={end}
      title={label}
      className={({ isActive }) =>
        `relative grid h-11 w-full place-items-center ${isActive ? "text-text" : "text-muted hover:text-text"}`
      }
    >
      {({ isActive }) => (
        <>
          {isActive && <span className="absolute bottom-2 left-0 top-2 w-[3px] bg-accent" />}
          <Icon />
        </>
      )}
    </NavLink>
  );
}

export function Sidebar({ status }: { status: TrackerStatus | null }) {
  const { profile } = useAuth();
  const sim = status?.sim;
  return (
    <nav className="z-20 flex w-14 shrink-0 flex-col items-center border-r border-line bg-bg py-2">
      {ITEMS.map((i) => (
        <Item key={i.to} {...i} />
      ))}
      <div className="mt-auto flex w-full flex-col items-center gap-2 pb-1">
        <div
          className={`tabular grid h-8 w-10 place-items-center border text-[9px] ${sim ? "border-good/60 text-good" : "border-line text-muted"}`}
          title={sim ? status?.simDescription ?? "" : "Waiting for MSFS or X-Plane"}
        >
          {sim === "msfs" ? "MSFS" : sim === "xplane" ? "XP" : sim === "replay" ? "DEMO" : "SIM"}
        </div>
        {profile && (
          <NavLink
            to={`/pilots/${profile.username}`}
            title="Your profile"
            className="display grid h-9 w-9 place-items-center rounded-full border border-line bg-panel-2 text-[15px] uppercase text-accent hover:border-accent"
          >
            {profile.username.slice(0, 1)}
          </NavLink>
        )}
        <Item to="/settings" label="Settings" icon={SettingsIcon} end={false} />
      </div>
    </nav>
  );
}
