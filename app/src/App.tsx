import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { HashRouter, Route, Routes, useLocation } from "react-router";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { ConfirmHost } from "./components/ConfirmDialog";
// Keeps the last errors on this device, also uncaught ones (lib/errorLog).
import "./lib/errorLog";
import { ScreenshotPrompt } from "./components/ScreenshotPrompt";
import { PasswordRecoveryDialog, PilotNameDialog } from "./components/Account";
import { AuthProvider, useAuth } from "./lib/auth";
import { UpdateBanner } from "./components/UpdateBanner";
import { WelcomeWizard } from "./components/WelcomeWizard";
import { WhatsNew } from "./components/WhatsNew";
import { hasTracker, useTrackerStatus } from "./lib/tracker";
import { MapProvider } from "./map/MapProvider";
import { ThreeDController } from "./map/ThreeD";
import { DayNightLayer } from "./map/DayNight";
import { ActiveFlight } from "./pages/ActiveFlight";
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
import { Sidebar } from "./shell/Sidebar";
import { TitleBar } from "./shell/TitleBar";
import { usePrefs } from "./lib/prefs";
import { startOmroep } from "./lib/omroep/store";
import { startScenery } from "./lib/scenery";
import { Omroep } from "./pages/Omroep";
import { SceneryPage } from "./pages/Scenery";
import { memo, useEffect } from "react";
import { useTick } from "./lib/useTick";

const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, refetchOnWindowFocus: false, retry: 1 } } });

// Only these screens follow the tracker's reports (twice a second while a
// simulator runs); the slow tick keeps "3 min ago" and flight times current.
function LiveMap() {
  useTick(5000);
  return <MapHome status={useTrackerStatus()} />;
}
function LiveActiveFlight() {
  useTick(5000);
  return <ActiveFlight status={useTrackerStatus()} />;
}

/** The screens, apart from the shell: a tracker report must not build them all again (a logbook of 800 flights took a quarter of a second). */
const Screens = memo(function Screens() {
  usePrefs(); // units, time zone: formatters read the current preferences
  const location = useLocation();
  return (
    <ErrorBoundary resetKey={location.pathname} label={location.pathname}>
      <Routes>
        <Route path="/" element={<LiveMap />} />
        <Route path="/active" element={<LiveActiveFlight />} />
        <Route path="/flights" element={<Flights />} />
        <Route path="/flights/:id" element={<FlightDetail />} />
        <Route path="/plan" element={<Plan />} />
        <Route path="/roster" element={<RosterPage />} />
        <Route path="/airports/:icao" element={<AirportBoard />} />
        <Route path="/community" element={<Community />} />
        <Route path="/pilots/:username" element={<Pilot />} />
        <Route path="/stats" element={<Stats />} />
        <Route path="/teams" element={<Teams />} />
        <Route path="/teams/:id" element={<TeamDetail />} />
        <Route path="/cabin" element={<Omroep />} />
        <Route path="/scenery" element={<SceneryPage />} />
        <Route path="/settings" element={<Settings />} />
        <Route path="/settings/:section" element={<Settings />} />
        <Route path="*" element={<LiveMap />} />
      </Routes>
    </ErrorBoundary>
  );
});

function Shell() {
  const { session, loading } = useAuth();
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
      <div className="flex min-h-0 flex-1 max-md:flex-col-reverse">
        <Sidebar status={status} />
        <main className="relative min-w-0 flex-1 overflow-hidden bg-[var(--background)] md:rounded-tl-[26px]">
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
              <ConfirmHost />
            </ErrorBoundary>
            {!loading && !session ? (
              <AuthScreen />
            ) : session ? (
              <Screens />
            ) : null}
          </MapProvider>
        </main>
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
          <ErrorBoundary label="app" fullScreen>
            <Shell />
          </ErrorBoundary>
        </HashRouter>
      </AuthProvider>
    </QueryClientProvider>
  );
}
