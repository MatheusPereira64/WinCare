import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

/**
 * Build do app desktop (WinCare em Tauri): SPA só no cliente, embutida no exe.
 * Uso: npm run wincare:build (npx vite build --config vite.desktop.config.ts)
 */
export default defineConfig({
  base: "./",
  root: "desktop",
  // Inclui logo/favicon de /public no dist (barra lateral e ícone da janela).
  publicDir: fileURLToPath(new URL("./public", import.meta.url)),
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  plugins: [react(), tailwindcss()],
  build: {
    outDir: "../dist",
    emptyOutDir: true,
  },
});
