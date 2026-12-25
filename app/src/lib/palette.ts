/**
 * Colours for places that cannot read CSS variables: MapLibre paint, canvas
 * icons and Recharts. Keep in sync with the tokens in styles.css.
 */
export const palette = {
  background: "#141416",
  chrome: "#222124",
  card: "#222124",
  tile: "#2b2a2e",
  tileStrong: "#343337",
  divider: "#2f2e32",
  border: "#343337",
  text: "#f5f5f5",
  muted: "#a6a6ab",
  accent: "#d9f064", // badges, bars, selection (lime)
  highlight: "#ffffff", // flight numbers
  route: "#8f7ff2", // planned and flown routes (lavender)
  lavender: "#bbb2f5",
  good: "#6fd37b",
  caution: "#f5b83d",
  bad: "#ff6b6f",
  plane: "#f4f4f5", // Kronos Flight traffic and the selected aircraft
  planeOther: "#b9b9be",
  vatsim: "#38bdf8",
  ivao: "#a78bfa",
  ai: "#9b9b9b",
  airport: "#af7da3",
  airportHighlight: "#e7b9dc",
  gold: ["#fff0b8", "#efbe4b", "#a96f10"], // airports with a scenery on this PC: light, middle, dark
  halo: "#141416",
  labelText: "#bdbdbd",
} as const;

/** Recharts tooltip in the app's colours. */
export const chartTooltip = {
  contentStyle: { background: "var(--muted)", color: "var(--foreground)", border: "1px solid var(--border)", borderRadius: 12, fontSize: 12, fontFamily: "Poppins, sans-serif" },
  cursor: { fill: "var(--hair)" },
};
