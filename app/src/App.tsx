import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { HashRouter, Route, Routes } from "react-router";
import { ScreenshotPrompt } from "./components/ScreenshotPrompt";
import { PasswordRecoveryDialog, PilotNameDialog } from "./components/Account";
import { AuthProvider, useAuth } from "./lib/auth";
import { UpdateBanner } from "./components/UpdateBanner";
import { WelcomeWizard } from "./components/WelcomeWizard";
import { hasTracker, useTrackerStatus } from "./lib/tracker";
import { MapProvider } from "./map/MapProvider";
import { ThreeDController } from "./map/ThreeD";
import { AirportBoard } from "./pages/AirportBoard";
import { AuthScreen } from "./pages/AuthScreen";
import { Community } from "./pages/Community";
import { FlightDetail } from "./pages/FlightDetail";
import { Flights } from "./pages/Flights";
import { MapHome } from "./pages/MapHome";
import { Pilot } from "./pages/Pilot";
import { Plan } from "./pages/Plan";
import { Settings } from "./pages/Settings";
import { Stats } from "./pages/Stats";
import { TeamDetail, Teams } from "./pages/Teams";
import { Sidebar } from "./shell/Sidebar";
import { TitleBar } from "./shell/TitleBar";
import { usePrefs } from "./lib/prefs";

const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, refetchOnWindowFocus: false, retry: 1 } } });

function Shell() {
  const { session, loading } = useAuth();
  usePrefs(); // units, time zone: formatters read the current preferences

  const status = useTrackerStatus();
  return (
    <div className="flex h-full flex-col">
      <TitleBar status={status} />
      <div className="flex min-h-0 flex-1 max-md:flex-col-reverse">
        <Sidebar status={status} />
        <main className="relative min-w-0 flex-1 overflow-hidden">
          <MapProvider>
            <ThreeDController />
            {session && <ScreenshotPrompt />}
            {session && <PasswordRecoveryDialog />}
            {session && <PilotNameDialog />}
            {session && <WelcomeWizard />}
            {hasTracker && <UpdateBanner />}
            {!loading && !session ? (
              <AuthScreen />
            ) : session ? (
              <Routes>
                <Route path="/" element={<MapHome status={status} />} />
                <Route path="/flights" element={<Flights />} />
                <Route path="/flights/:id" element={<FlightDetail />} />
                <Route path="/plan" element={<Plan />} />
                <Route path="/airports/:icao" element={<AirportBoard />} />
                <Route path="/community" element={<Community />} />
                <Route path="/pilots/:username" element={<Pilot />} />
                <Route path="/stats" element={<Stats />} />
                <Route path="/teams" element={<Teams />} />
                <Route path="/teams/:id" element={<TeamDetail />} />
                <Route path="/settings" element={<Settings />} />
                <Route path="/settings/:section" element={<Settings />} />
                <Route path="*" element={<MapHome status={status} />} />
              </Routes>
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
          <Shell />
        </HashRouter>
      </AuthProvider>
    </QueryClientProvider>
  );
}
