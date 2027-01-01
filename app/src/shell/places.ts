import { useMemo } from "react";
import { useCommunityOnly } from "../lib/scenery";
import { hasTracker } from "../lib/tracker";

/**
 * Controls is not open to pilots yet: its word cannot be pressed, and there is
 * no other way in. The desktop side has the same switch (LOCKED in
 * src-tauri/src/controls.rs), which keeps the buttons from doing anything.
 */
export const CONTROLS_LOCKED: boolean = true;
export const SOON = "Not available yet";

/** Something in a menu of the title bar: a page, or straight to one thing on it. */
export interface MenuItem {
  to: string;
  label: string;
  hint?: string;
  /** Only in the extended view. */
  extended?: boolean;
}

/**
 * Where everything is: six places, each with at most a few screens. The title
 * bar has a menu for every place, the heading of a screen names the others
 * beside it (`place` of Page and Panel), and the search finds all of them,
 * settings too.
 */
export interface Place {
  label: string;
  /** Its screens; the first one opens. */
  screens: { to: string; label: string }[];
  /** Its pages in the menu, and what you can go straight to in the extended view. */
  pages: MenuItem[];
  direct: MenuItem[];
  /** Other addresses that belong here. */
  also?: RegExp;
  desktop?: boolean;
  /** In sight, but it cannot be opened yet. */
  locked?: boolean;
}

const ALL: Place[] = [
  {
    label: "Fly",
    screens: [
      { to: "/", label: "Fly" },
      { to: "/roster", label: "Roster" },
    ],
    pages: [
      { to: "/", label: "Your flight", hint: "Start a flight, or follow the one you are in" },
      { to: "/fly?free", label: "Free flight", hint: "Aircraft and gate, no flight plan" },
      { to: "/plan", label: "Plan a flight", hint: "With SimBrief or by hand" },
      { to: "/roster", label: "Roster", hint: "A schedule of real routes from your base" },
    ],
    direct: [
      { to: "/?plan", label: "Fetch my SimBrief plan" },
      { to: "/plan?by=hand", label: "Plan by hand" },
      { to: "/settings/simulator", label: "Simulator connection" },
      { to: "/settings/printer", label: "Print flight papers" },
    ],
    also: /^\/(plan|fly)$/,
  },
  {
    label: "Logbook",
    screens: [
      { to: "/flights", label: "Logbook" },
      { to: "/stats", label: "Statistics" },
    ],
    pages: [
      { to: "/flights", label: "Flights", hint: "Every flight you recorded" },
      { to: "/stats", label: "Statistics", hint: "Your routes, records and wrapped" },
    ],
    direct: [
      { to: "/flights?sort=landing", label: "Best landings" },
      { to: "/flights?sort=distance", label: "Longest flights" },
      { to: "/flights?show=aborted", label: "Aborted flights" },
      ...(hasTracker ? [{ to: "/settings/simulator", label: "Delete unfinished flights automatically" }] : []),
      { to: "/settings/data", label: "Import from Volanta" },
    ],
    also: /^\/(flights|stats)\//,
  },
  {
    label: "Add-ons",
    screens: [
      { to: "/addons", label: "Add-ons" },
      { to: "/scenery", label: "Sceneries" },
      { to: "/programs", label: "Programs" },
    ],
    pages: [
      { to: "/addons", label: "Aircraft and add-ons", hint: "Switch them on and off in MSFS" },
      { to: "/scenery", label: "Sceneries", hint: "Your airports, in gold on the map" },
      { to: "/addons?show=presets", label: "Presets", hint: "Sets of add-ons, on in one click" },
      { to: "/programs", label: "Programs", hint: "Open them along with the simulator" },
    ],
    direct: [
      { to: "/addons?show=livery", label: "Liveries" },
      { to: "/addons?show=check", label: "What needs a look" },
      { to: "/settings/scenery", label: "Add-on folders" },
    ],
    desktop: true,
  },
  {
    label: "Controls",
    screens: [{ to: "/controls", label: "Controls" }],
    pages: [
      { to: "/controls", label: "Buttons and levers", hint: "What your joystick, throttle and panels do" },
      { to: "/controls?do=function", label: "Find a function", hint: "Choose it, then press the button for it" },
      { to: "/controls?do=try", label: "Try out", hint: "Press everything and watch your cockpit" },
      { to: "/controls?do=msfs", label: "Take over from MSFS", hint: "Use what you set up there, per aircraft" },
    ],
    direct: [
      { to: "/controls?do=key", label: "Use a key of the keyboard" },
      { to: "/settings/simulator", label: "Simulator connection" },
    ],
    desktop: true,
    locked: CONTROLS_LOCKED,
  },
  {
    label: "Cabin",
    screens: [{ to: "/cabin", label: "Cabin" }],
    pages: [
      { to: "/cabin", label: "Announcements", hint: "They play by themselves during your flight" },
      { to: "/cabin?tab=music", label: "Boarding music", hint: "Through the speakers of the cabin" },
      { to: "/cabin?tab=library", label: "Your sounds", hint: "Add, name and try them" },
    ],
    direct: [
      { to: "/cabin?tab=record", label: "Record an announcement" },
      { to: "/cabin?tab=studio", label: "Cut and mix audio" },
      { to: "/cabin?tab=shared", label: "Sounds from other pilots" },
      { to: "/cabin?tab=sound", label: "Speakers, joystick, sound" },
    ],
    desktop: true,
  },
  {
    label: "Community",
    screens: [
      { to: "/community", label: "Community" },
      { to: "/teams", label: "Teams" },
    ],
    pages: [
      { to: "/community", label: "Flights of others", hint: "Pilots you know, or everyone" },
      { to: "/community?tab=landings", label: "Best landings", hint: "The softest of the last 30 days" },
      { to: "/teams", label: "Teams", hint: "Fly together, with a leaderboard" },
    ],
    direct: [
      { to: "/community?tab=friends", label: "Friends" },
      { to: "/community?tab=pilots", label: "Find a pilot" },
    ],
    also: /^\/(teams|pilots)\//,
  },
];

/** On the web you do not start flights: you follow them, and plan the next one. */
const WEB: Place[] = [
  {
    label: "Live",
    screens: [{ to: "/", label: "Live" }],
    pages: [{ to: "/", label: "Your flight", hint: "Follow it on the map while you fly" }],
    direct: [],
    also: /^\/fly$/,
  },
  {
    label: "Plan",
    screens: [
      { to: "/plan", label: "Plan" },
      { to: "/roster", label: "Roster" },
    ],
    pages: [
      { to: "/plan", label: "Plan a flight", hint: "With SimBrief or by hand" },
      { to: "/roster", label: "Roster", hint: "A schedule of real routes from your base" },
    ],
    direct: [{ to: "/plan?by=hand", label: "Plan by hand" }],
  },
];

export const PLACES = hasTracker ? ALL : [...WEB, ...ALL.filter((p) => !p.desktop && p.label !== "Fly")];

/** The menu behind the gear. */
export const SETTINGS: MenuItem[] = [
  { to: "/settings/account", label: "Account", hint: "Profile and SimBrief" },
  { to: "/settings/appearance", label: "Display", hint: "Colours, motion, units" },
  { to: "/settings/simulator", label: "Simulator", hint: "Connection and folders" },
  { to: "/settings/printer", label: "Printer", hint: "Papers and Stream Deck" },
  { to: "/settings/about", label: "App and data", hint: "Updates and import" },
];

export const placeOf = (path: string, places = PLACES) => places.find((p) => p.screens.some((s) => s.to === path) || p.also?.test(path));

/** Every screen by name, with the words a pilot may look for. */
export const SCREENS: { to: string; title: string; where: string; words: string }[] = [
  { to: "/", title: hasTracker ? "Fly" : "Live", where: "Your next or current flight", words: "home map start active live satellite vatsim ivao traffic layers" },
  ...(hasTracker ? [{ to: "/fly?free", title: "Free flight", where: "Aircraft and gate, no flight plan", words: "launcher start msfs without plan" }] : []),
  { to: "/plan", title: "Plan a flight", where: hasTracker ? "Fly" : "Plan", words: "simbrief route manual dispatch" },
  { to: "/roster", title: "Roster", where: hasTracker ? "Fly" : "Plan", words: "schedule career" },
  { to: "/flights", title: "Logbook", where: "Your flights", words: "history flights" },
  { to: "/stats", title: "Statistics", where: "Logbook", words: "hours records countries export csv wrapped year month recap poster" },
  ...(hasTracker
    ? [
        ...(CONTROLS_LOCKED ? [] : [{ to: "/controls", title: "Controls", where: "Joystick, throttle, panels and keys", words: "keybinds bindings buttons axis axes hotas yoke pedals rudder keyboard shortcuts spad hardware assign" }]),
        { to: "/addons", title: "Add-ons", where: "Aircraft, liveries and tools in MSFS", words: "community folder linker presets" },
        { to: "/scenery", title: "Sceneries", where: "Add-ons", words: "airports gold" },
        { to: "/programs", title: "Programs", where: "Add-ons", words: "start launch open along with simulator external apps tools exe autostart" },
        { to: "/cabin", title: "Cabin", where: "Announcements and boarding music", words: "pa omroep announcements music record studio joystick" },
      ]
    : []),
  { to: "/community", title: "Community", where: "Pilots, friends and best landings", words: "feed leaderboard" },
  { to: "/teams", title: "Teams", where: "Community", words: "group virtual airline" },
  { to: "/settings/account", title: "Account", where: "Settings", words: "profile email password name" },
  { to: "/settings/connections", title: "SimBrief and networks", where: "Settings", words: "vatsim ivao navigraph connections" },
  { to: "/settings/preferences", title: "Units and time", where: "Settings", words: "feet metres utc local privacy tray windows preferences" },
  { to: "/settings/appearance", title: "Appearance", where: "Settings", words: "theme dark light colour accent animations motion simple extended view mode" },
  { to: "/settings/simulator", title: "Simulator", where: "Settings", words: "msfs x-plane connection screenshots start" },
  { to: "/settings/scenery", title: "Add-on folders", where: "Settings", words: "scenery folders library website" },
  { to: "/settings/printer", title: "Printer and Stream Deck", where: "Settings", words: "papers print" },
  { to: "/settings/data", title: "Import and export", where: "Settings", words: "volanta csv data" },
  { to: "/settings/about", title: "Updates and about", where: "Settings", words: "version setup wizard credits" },
  { to: "/settings/about?report", title: "Report a problem", where: "Settings", words: "bug report error crash help support feedback broken log" },
];

const manages = (x: { to: string }) => x.to.startsWith("/addons");
/** The places as this pilot uses them: without the add-ons manager when only Community counts. */
export function usePlaces() {
  const without = useCommunityOnly();
  return useMemo(() => {
    const left = <T extends { to: string }>(list: T[]) => (without ? list.filter((x) => !manages(x)) : list);
    return { places: PLACES.map((p) => ({ ...p, screens: left(p.screens), pages: left(p.pages), direct: left(p.direct) })), screens: left(SCREENS) };
  }, [without]);
}
