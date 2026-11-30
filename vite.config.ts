import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Flat layout: index.html and all sources live in the project root.
// Icons/manifest are served by the Node server, so no public/ folder is needed.
export default defineConfig({
  plugins: [react()],
  publicDir: false,
  build: { outDir: "dist", sourcemap: false },
});
