import { defineConfig } from "vite";
export default defineConfig({
  build: {
    rollupOptions: {
      onwarn(warn, defaultHandler) {
        if (warn.code !== "MODULE_LEVEL_DIRECTIVE") defaultHandler(warn);
      },
      output: { manualChunks: { map: ["leaflet"], motion: ["motion/react"] } },
    },
  },
  server: {
    proxy: {
      "/api": "http://localhost:3100",
      "/docs": "http://localhost:3100",
    },
  },
});
