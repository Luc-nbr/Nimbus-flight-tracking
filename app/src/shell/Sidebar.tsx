import { NavLink } from "react-router";
import { CabinPaIcon, CommunityIcon, LogbookIcon, MapIcon, PlaneIcon, PlanIcon, RosterIcon, SceneryIcon, SettingsIcon, StatsIcon, TeamIcon } from "../components/icons";
import { useAuth } from "../lib/auth";
import { hasTracker, type TrackerStatus } from "../lib/tracker";

const ITEMS = [
  { to: "/", label: "Map", icon: MapIcon, end: true },
  { to: "/flights", label: "Your flights", icon: LogbookIcon },
  { to: "/plan", label: "Plan a flight", icon: PlanIcon },
  { to: "/roster", label: "Roster", icon: RosterIcon },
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
        `icon-pop relative grid h-[52px] w-full place-items-center max-md:h-full max-md:flex-1 ${isActive ? "text-[#161616]" : "text-muted hover:text-text"}`
      }
    >
      {({ isActive }) => (
        <span className={`grid h-11 w-11 place-items-center rounded-full transition-colors ${isActive ? "nav-indicator bg-white" : "hover:bg-panel-3"}`}>
          <Icon width={21} height={21} />
        </span>
      )}
    </NavLink>
  );
}

/** The active flight, first: green and pulsing while a flight runs, a dot when the simulator is ready. */
function ActiveItem({ status }: { status: TrackerStatus | null }) {
  const flying = Boolean(status?.flight);
  const ready = !flying && Boolean(status?.sim);
  const label = flying ? "Active flight · flying now" : ready ? "Active flight · simulator ready" : "Active flight";
  return (
    <NavLink
      to="/active"
      title={label}
      aria-label={label}
      className={({ isActive }) =>
        `icon-pop relative grid h-[52px] w-full shrink-0 place-items-center max-md:h-full max-md:flex-1 ${isActive ? "text-[#161616]" : flying ? "text-text" : "text-muted hover:text-text"}`
      }
    >
      {({ isActive }) => (
        <>
          <span className={`grid h-11 w-11 place-items-center rounded-full ${isActive ? "nav-indicator bg-white" : flying ? "bg-accent text-accent-ink" : "hover:bg-panel-3"}`}>
            <PlaneIcon width={21} height={21} />
          </span>
          {(flying || ready) && (
            <span className="absolute right-3.5 top-2.5 flex h-2.5 w-2.5" aria-hidden>
              {flying && <span className="absolute inset-0 rounded-full bg-good opacity-60 motion-safe:animate-ping" />}
              <span className={`relative h-2.5 w-2.5 rounded-full border-2 border-bg ${flying ? "bg-good" : "bg-accent"}`} />
            </span>
          )}
        </>
      )}
    </NavLink>
  );
}

export function Sidebar({ status }: { status: TrackerStatus | null }) {
  const { profile } = useAuth();
  const sim = status?.sim;
  return (
    <nav className="frame z-20 flex w-[76px] shrink-0 flex-col items-center bg-bg py-2 max-md:h-14 max-md:w-full max-md:flex-row max-md:border-r-0 max-md:border-t max-md:py-0 max-md:pb-[env(safe-area-inset-bottom)]">
      <ActiveItem status={status} />
      <div className="mx-auto my-1.5 h-px w-8 shrink-0 bg-line max-md:hidden" aria-hidden />
      {ITEMS.map((i) => (
        <Item key={i.to} {...i} />
      ))}
      {hasTracker && <Item to="/scenery" label="Your sceneries" icon={SceneryIcon} end={false} />}
      {hasTracker && <Item to="/cabin" label="Cabin PA" icon={CabinPaIcon} end={false} />}
      <div className="mt-auto flex w-full flex-col items-center gap-2 pb-1 max-md:mt-0 max-md:h-full max-md:w-auto max-md:flex-1 max-md:flex-row max-md:pb-0">
        {hasTracker && (
        <div
          className={`flex h-7 items-center gap-1.5 rounded-full px-2.5 text-[11.5px] font-medium ${sim ? "bg-accent text-accent-ink" : "bg-panel-3 text-muted"}`}
          title={sim ? status?.simDescription ?? "" : "Waiting for MSFS or X-Plane"}
          aria-label={sim ? `Connected: ${status?.simDescription ?? sim}` : "No simulator connected"}
        >
          <span className={`h-1.5 w-1.5 rounded-full ${sim ? "bg-[#161616]" : "bg-muted/60"}`} aria-hidden />
          {sim === "msfs" ? "MSFS" : sim === "xplane" ? "XP" : sim === "replay" ? "Demo" : "Sim"}
        </div>
        )}
        {profile && (
          <NavLink
            to={`/pilots/${profile.username}`}
            title="Your profile"
            className="press display grid h-11 w-11 place-items-center rounded-full bg-lavender text-[16px] uppercase text-[#161616] ring-2 ring-transparent hover:ring-accent max-md:hidden"
          >
            {profile.username.slice(0, 1)}
          </NavLink>
        )}
        <Item to="/settings" label="Settings" icon={SettingsIcon} end={false} />
      </div>
    </nav>
  );
}
