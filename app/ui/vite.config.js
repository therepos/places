import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  // Never inline assets as data: URLs. The content security policy only allows files from this site.
  build: { assetsInlineLimit: 0 },
  server: { proxy: { "/api": "http://localhost:8000", "/share": "http://localhost:8000" } },
});
