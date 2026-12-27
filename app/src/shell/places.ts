import { hasTracker } from "../lib/tracker";

/**
 * Where everything is: five places, each with at most a few screens. The title
 * bar names the places, the heading of a screen names the others beside it
 * (Panel `place`), and the search finds all of them, settings too.
 */
export interface Place {
  label: string;
  /** Its screens; the first one opens. */
  screens: { to: string; label: string }[];
  /** Other addresses that belong here. */
  also?: RegExp;
  desktop?: boolean;
}

const ALL: Place[] = [
  {
    label: "Fly",
    screens: hasTracker
      ? [
          { to: "/", label: "Fly" },
          { to: "/roster", label: "Roster" },
        ]
      : [
          { to: "/", label: "Fly" },
          { to: "/plan", label: "Plan" },
          { to: "/roster", label: "Roster" },
        ],
    also: /^\/(plan|fly)$/,
  },
  {
    label: "Logbook",
    screens: [
      { to: "/flights", label: "Logbook" },
      { to: "/stats", label: "Statistics" },
    ],
    also: /^\/flights\//,
  },
  {
    label: "Add-ons",
    screens: [
      { to: "/addons", label: "Add-ons" },
      { to: "/scenery", label: "Sceneries" },
    ],
    desktop: true,
  },
  { label: "Cabin", screens: [{ to: "/cabin", label: "Cabin" }], desktop: true },
  {
    label: "Community",
    screens: [
      { to: "/community", label: "Community" },
      { to: "/teams", label: "Teams" },
    ],
    also: /^\/(teams|pilots)\//,
  },
];

export const PLACES = ALL.filter((p) => hasTracker || !p.desktop);

export const placeOf = (path: string) => PLACES.find((p) => p.screens.some((s) => s.to === path) || p.also?.test(path));

/** Every screen by name, with the words a pilot may look for. */
export const SCREENS: { to: string; title: string; where: string; words: string }[] = [
  { to: "/", title: "Fly", where: "Your next or current flight", words: "home map start active live satellite vatsim ivao traffic layers" },
  { to: "/plan", title: "Plan a flight", where: "Fly", words: "simbrief route manual dispatch" },
  { to: "/roster", title: "Roster", where: "Fly", words: "schedule career" },
  { to: "/flights", title: "Logbook", where: "Your flights", words: "history flights" },
  { to: "/stats", title: "Statistics", where: "Logbook", words: "hours records countries export csv" },
  ...(hasTracker
    ? [
        { to: "/addons", title: "Add-ons", where: "Aircraft, liveries and tools in MSFS", words: "community folder linker presets" },
        { to: "/scenery", title: "Sceneries", where: "Add-ons", words: "airports gold" },
        { to: "/cabin", title: "Cabin", where: "Announcements and boarding music", words: "pa omroep announcements music record studio joystick" },
      ]
    : []),
  { to: "/community", title: "Community", where: "Pilots, friends and best landings", words: "feed leaderboard" },
  { to: "/teams", title: "Teams", where: "Community", words: "group virtual airline" },
  { to: "/settings/account", title: "Account", where: "Settings", words: "profile email password name" },
  { to: "/settings/connections", title: "SimBrief and networks", where: "Settings", words: "vatsim ivao navigraph connections" },
  { to: "/settings/preferences", title: "Units and time", where: "Settings", words: "feet metres utc local privacy tray windows preferences" },
  { to: "/settings/appearance", title: "Appearance", where: "Settings", words: "theme dark light colour accent animations motion" },
  { to: "/settings/simulator", title: "Simulator", where: "Settings", words: "msfs x-plane connection screenshots start" },
  { to: "/settings/scenery", title: "Add-on folders", where: "Settings", words: "scenery folders library website" },
  { to: "/settings/printer", title: "Printer and Stream Deck", where: "Settings", words: "papers print" },
  { to: "/settings/data", title: "Import and export", where: "Settings", words: "volanta csv data" },
  { to: "/settings/about", title: "Updates and about", where: "Settings", words: "version setup wizard credits" },
];
