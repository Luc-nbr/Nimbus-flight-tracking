import { NavLink } from "react-router";
import { CommunityIcon, LogbookIcon, MapIcon, PlanIcon, SettingsIcon, StatsIcon, TeamIcon } from "../components/icons";
import { useAuth } from "../lib/auth";
import { hasTracker, type TrackerStatus } from "../lib/tracker";

const ITEMS = [
  { to: "/", label: "Map", icon: MapIcon, end: true },
  { to: "/flights", label: "Your flights", icon: LogbookIcon },
  { to: "/plan", label: "Plan a flight", icon: PlanIcon },
  { to: "/community", label: "Community", icon: CommunityIcon },
  { to: "/teams", label: "Teams", icon: TeamIcon },
  { to: "/stats", label: "Statistics", icon: StatsIcon },
];

function Item({ to, label, icon: Icon, end }: (typeof ITEMS)[number]) {
  return (
    <NavLink
      to={to}
      end={end}
      title={label}
      className={({ isActive }) =>
        `icon-pop relative grid h-11 w-full place-items-center max-md:h-full max-md:flex-1 ${isActive ? "text-text" : "text-muted hover:text-text"}`
      }
    >
      {({ isActive }) => (
        <>
          {isActive && <span className="nav-indicator absolute bottom-2 left-0 top-2 w-[3px] rounded-r-full bg-accent max-md:bottom-auto max-md:left-3 max-md:right-3 max-md:top-0 max-md:h-[3px] max-md:w-auto" />}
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
    <nav className="z-20 flex w-14 shrink-0 flex-col items-center border-r border-line bg-bg py-2 max-md:h-14 max-md:w-full max-md:flex-row max-md:border-r-0 max-md:border-t max-md:py-0 max-md:pb-[env(safe-area-inset-bottom)]">
      {ITEMS.map((i) => (
        <Item key={i.to} {...i} />
      ))}
      <div className="mt-auto flex w-full flex-col items-center gap-2 pb-1 max-md:mt-0 max-md:h-full max-md:w-auto max-md:flex-1 max-md:flex-row max-md:pb-0">
        {hasTracker && (
        <div
          className={`flex h-6 items-center gap-1 rounded-full px-2 text-[10px] font-medium ${sim ? "bg-good/15 text-good" : "bg-panel-3 text-muted"}`}
          title={sim ? status?.simDescription ?? "" : "Waiting for MSFS or X-Plane"}
          aria-label={sim ? `Connected: ${status?.simDescription ?? sim}` : "No simulator connected"}
        >
          <span className={`h-1.5 w-1.5 rounded-full ${sim ? "bg-good" : "bg-muted/60"}`} aria-hidden />
          {sim === "msfs" ? "MSFS" : sim === "xplane" ? "XP" : sim === "replay" ? "Demo" : "Sim"}
        </div>
        )}
        {profile && (
          <NavLink
            to={`/pilots/${profile.username}`}
            title="Your profile"
            className="press display grid h-9 w-9 place-items-center rounded-full border border-line bg-panel-2 text-[15px] uppercase text-accent hover:border-accent max-md:hidden"
          >
            {profile.username.slice(0, 1)}
          </NavLink>
        )}
        <Item to="/settings" label="Settings" icon={SettingsIcon} end={false} />
      </div>
    </nav>
  );
}
