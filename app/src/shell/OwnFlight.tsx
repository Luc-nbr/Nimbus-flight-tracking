import { useLocation, useNavigate } from "react-router";
import { PlaneSolid } from "../components/icons";
import { startFlyAlong, useFlyAlongState } from "../lib/flyAlong";
import { useTrackerStatus } from "../lib/tracker";

/**
 * The blue aircraft at the bottom left, on every screen for as long as you fly:
 * back to your flight, with the camera flying along. Dragging the map lets go.
 */
export function OwnFlight() {
  const flying = Boolean(useTrackerStatus()?.flight);
  const { on } = useFlyAlongState();
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  if (!flying) return null;
  const following = on && pathname === "/";
  const label = following ? "The camera flies along with your aircraft" : "Back to your flight";
  return (
    <button
      className="own-flight press"
      data-following={following || undefined}
      aria-label={label}
      title={following ? `${label}. Drag the map to look around.` : label}
      onClick={() => {
        if (pathname !== "/" || search) navigate("/");
        startFlyAlong();
      }}
    >
      <PlaneSolid width={34} height={34} />
    </button>
  );
}
