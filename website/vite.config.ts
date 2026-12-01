import { resolve } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// A static multi-page site: every page is its own HTML file, so any static
// host serves it without rewrites. The web companion (../app) is copied to /app/.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: { port: 5173 },
  build: {
    rollupOptions: {
      input: {
        home: resolve(__dirname, "index.html"),
        download: resolve(__dirname, "download/index.html"),
        privacy: resolve(__dirname, "privacy/index.html"),
      },
    },
  },
});
