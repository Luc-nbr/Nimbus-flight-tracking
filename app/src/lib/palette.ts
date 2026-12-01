/**
 * Colours for places that cannot read CSS variables: MapLibre paint, canvas
 * icons and Recharts. Keep in sync with the tokens in styles.css.
 */
export const palette = {
  background: "#0e0e0f",
  chrome: "#0b0b0c",
  card: "#161617",
  tile: "#202022",
  tileStrong: "#2a2a2d",
  divider: "#2a2a2d",
  border: "#3a3a3e",
  text: "#f4f4f5",
  muted: "#9a9aa0",
  accent: "#3b82f6", // routes, progress, selection (blue, like the logo)
  highlight: "#f5b82e", // flight numbers, the route badge
  good: "#4ade80",
  caution: "#f59e0b",
  bad: "#ef4444",
  plane: "#f4f4f5", // Kronos Flight traffic and the selected aircraft
  planeOther: "#b9b9be",
  vatsim: "#38bdf8",
  ivao: "#a78bfa",
  ai: "#9a9aa0",
  airport: "#c58fb4",
  airportHighlight: "#f0c4e2",
  halo: "#0b0b0c",
  labelText: "#d4d4d8",
} as const;

/** Recharts tooltip in the app's colours. */
export const chartTooltip = {
  contentStyle: { background: "var(--muted)", color: "var(--foreground)", border: "1px solid var(--divider)", borderRadius: 10, fontSize: 12, fontFamily: "Geist Mono Variable, monospace" },
  cursor: { fill: "var(--hair)" },
};
