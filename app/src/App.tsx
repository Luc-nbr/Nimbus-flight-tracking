import { QueryCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { HashRouter, Navigate, Route, Routes, useLocation } from "react-router";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { BugReportHost } from "./components/BugReport";
import { ConfirmHost } from "./components/ConfirmDialog";
// Keeps the last errors on this device, also uncaught ones (lib/errorLog).
import "./lib/errorLog";
import { describe, log } from "./lib/log";
import "./shell/shell.css";
import { useLiftOff } from "./components/Loading";
import { ScreenshotPrompt } from "./components/ScreenshotPrompt";
import { PasswordRecoveryDialog, PilotNameDialog } from "./components/Account";
import { ControlsVoice } from "./components/ControlsVoice";
import { AuthProvider, useAuth } from "./lib/auth";
import { UpdateBanner } from "./components/UpdateBanner";
import { WelcomeWizard } from "./components/WelcomeWizard";
import { WhatsNew } from "./components/WhatsNew";
import { hasTracker, useTrackerStatus } from "./lib/tracker";
import { MapProvider } from "./map/MapProvider";
import { ThreeDController } from "./map/ThreeD";
import { DayNightLayer } from "./map/DayNight";
import { AirportBoard } from "./pages/AirportBoard";
import { AuthScreen } from "./pages/AuthScreen";
import { Community } from "./pages/Community";
import { FlightDetail } from "./pages/FlightDetail";
import { Flights } from "./pages/Flights";
import { MapHome } from "./pages/MapHome";
import { Pilot } from "./pages/Pilot";
import { Plan } from "./pages/Plan";
import { RosterPage } from "./pages/Roster";
import { Settings } from "./pages/Settings";
import { Stats } from "./pages/Stats";
import { TeamDetail, Teams } from "./pages/Teams";
import { BottomBar } from "./shell/BottomBar";
import { Wrapped } from "./pages/Wrapped";
import { CONTROLS_LOCKED } from "./shell/places";
import { OwnFlight } from "./shell/OwnFlight";
import { TitleBar } from "./shell/TitleBar";
import { usePrefs } from "./lib/prefs";
import { startOmroep } from "./lib/omroep/store";
import { startScenery, useSceneryAirports } from "./lib/scenery";
import { Omroep } from "./pages/Omroep";
import { AddonsPage } from "./pages/Addons";
import { Fly } from "./pages/Fly";
import { ProgramsPage } from "./pages/Programs";
import { ControlsPage } from "./pages/Controls";
import { SceneryPage } from "./pages/Scenery";
import { memo, useEffect, useMemo, useState } from "react";
import { change } from "./lib/motion";
import { preloadPlaces } from "./lib/addons";
import { usePilotFlights } from "./lib/queries";
import { useTick } from "./lib/useTick";
import { useLiveFlight } from "./lib/liveFlight";
import { useRemotePause } from "./lib/pause";

const queryClient = new QueryClient({
  queryCache: new QueryCache({ onError: (e, q) => log("warn", "data", `${String(q.queryKey[0])} could not be loaded: ${describe(e)}`) }),
  defaultOptions: { queries: { staleTime: 30_000, refetchOnWindowFocus: false, retry: 1 } },
});

// Only these screens follow the tracker's reports (twice a second while a
// simulator runs); the slow tick keeps "3 min ago" and flight times current.
function LiveMap() {
  useTick(5000);
  return <MapHome status={useTrackerStatus()} />;
}

/** While MSFS runs, the ground plans of the airports the pilot uses are kept, to choose a stand from the next time. */
const GroundPlans = memo(function GroundPlans({ sim }: { sim: boolean }) {
  const { session } = useAuth();
  const { data: flights } = usePilotFlights(session?.user.id);
  const sceneries = useSceneryAirports();
  const airports = useMemo(() => [...new Set([...(flights ?? []).slice(0, 200).flatMap((f) => [f.departure_icao, f.arrival_icao]), ...sceneries.keys()])].filter((x): x is string => Boolean(x)), [flights, sceneries]);
  useEffect(() => {
    if (!sim || !airports.length) return;
    // Not while the simulator is still busy starting.
    const t = setTimeout(() => void preloadPlaces(airports).catch(() => {}), 60_000);
    return () => clearTimeout(t);
  }, [sim, airports]);
  return null;
});

function LiveFly() {
  return <Fly status={useTrackerStatus()} />;
}

/** The screens, apart from the shell: a tracker report must not build them all again (a logbook of 800 flights took a quarter of a second). */
const Screens = memo(function Screens() {
  usePrefs(); // units, time zone: formatters read the current preferences
  const location = useLocation();
  const [shown, setShown] = useState(location);
  // Another screen: its panel grows out of the one that is there (styles.css). The map stays as it is, live.
  useEffect(() => {
    if (location === shown) return;
    if (location.pathname === shown.pathname || location.pathname === "/fly" || shown.pathname === "/fly") setShown(location);
    else change("screen", () => setShown(location));
    // Only where to go starts a change, not having arrived.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location]);
  return (
    <ErrorBoundary resetKey={shown.pathname} label={shown.pathname}>
      <Routes location={shown}>
        <Route path="/" element={<LiveMap />} />
        <Route path="/active" element={<Navigate to="/" replace />} />
        <Route path="/flights" element={<Flights />} />
        <Route path="/flights/:id" element={<FlightDetail />} />
        <Route path="/plan" element={<Plan />} />
        <Route path="/roster" element={<RosterPage />} />
        <Route path="/airports/:icao" element={<AirportBoard />} />
        <Route path="/community" element={<Community />} />
        <Route path="/pilots/:username" element={<Pilot />} />
        <Route path="/stats" element={<Stats />} />
        <Route path="/stats/:period" element={<Wrapped />} />
        <Route path="/teams" element={<Teams />} />
        <Route path="/teams/:id" element={<TeamDetail />} />
        <Route path="/cabin" element={<Omroep />} />
        <Route path="/scenery" element={<SceneryPage />} />
        <Route path="/addons" element={hasTracker ? <AddonsPage /> : <LiveMap />} />
        <Route path="/programs" element={hasTracker ? <ProgramsPage /> : <LiveMap />} />
        <Route path="/controls" element={hasTracker && !CONTROLS_LOCKED ? <ControlsPage /> : <LiveMap />} />
        <Route path="/fly" element={hasTracker ? <LiveFly /> : <LiveMap />} />
        <Route path="/settings" element={<Settings />} />
        <Route path="/settings/:section" element={<Settings />} />
        <Route path="*" element={<LiveMap />} />
      </Routes>
    </ErrorBoundary>
  );
});

function Shell() {
  const { session, loading, profile } = useAuth();
  // On the web: the flight in progress on your PC.
  useLiveFlight(session?.user.id, profile?.simbrief_username);
  // On the PC: pausing from the companion.
  useRemotePause(session?.user.id);
  useLiftOff(!loading);
  usePrefs(); // units, time zone: formatters read the current preferences

  const status = useTrackerStatus();
  // The cabin PA runs for the whole app (also in the tray), not only on its own screen.
  useEffect(() => {
    if (hasTracker) void startOmroep();
  }, []);
  // The sceneries on this PC (gold airports), once signed in: the airports come from the database.
  const signedIn = Boolean(session);
  useEffect(() => {
    if (signedIn) startScenery();
  }, [signedIn]);
  return (
    <div className="flex h-full flex-col bg-bg">
      <TitleBar status={status} />
      <div className="flex min-h-0 flex-1 flex-col">
        <main className="relative min-h-0 flex-1 overflow-hidden bg-[var(--background)]">
          <MapProvider>
            {/* Map extras and dialogs: one that fails must not blank the whole window. */}
            <ErrorBoundary label="map controls" silent>
              <ThreeDController />
            </ErrorBoundary>
            <ErrorBoundary label="day and night" silent>
              <DayNightLayer />
            </ErrorBoundary>
            <ErrorBoundary label="dialogs" silent>
              {session && <ScreenshotPrompt />}
              {session && <PasswordRecoveryDialog />}
              {session && <PilotNameDialog />}
              {session && <WelcomeWizard />}
              {session && <WhatsNew />}
              {hasTracker && <UpdateBanner />}
              {hasTracker && session && <GroundPlans sim={status?.sim === "msfs"} />}
              <ConfirmHost />
            </ErrorBoundary>
            {!loading && !session ? (
              <AuthScreen />
            ) : session ? (
              <>
                <Screens />
                <OwnFlight />
              </>
            ) : null}
          </MapProvider>
        </main>
        {session && <BottomBar />}
      </div>
    </div>
  );
}

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <HashRouter>
          {/* Anything outside the screens (title bar, sidebar, the map itself): a message and Reload instead of a white window. */}
          {/* Next to the app, not in it: also when the app itself is what crashed. */}
          <ErrorBoundary label="bug report" silent>
            <BugReportHost />
          </ErrorBoundary>
          <ErrorBoundary label="app" fullScreen>
            <Shell />
            <ControlsVoice />
          </ErrorBoundary>
        </HashRouter>
      </AuthProvider>
    </QueryClientProvider>
  );
}
