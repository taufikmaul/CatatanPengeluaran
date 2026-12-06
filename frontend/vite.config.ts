import path from "path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  base: "/app/",
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  build: {
    target: "es2020",
    chunkSizeWarningLimit: 300,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules")) {
            if (
              id.includes("/node_modules/react/") ||
              id.includes("/node_modules/react-dom/") ||
              id.includes("/node_modules/scheduler/") ||
              id.includes("/node_modules/react-router/") ||
              id.includes("/node_modules/react-router-dom/")
            ) {
              return "vendor-react";
            }
            if (id.includes("/node_modules/@tanstack/react-query")) {
              return "vendor-query";
            }
            if (
              id.includes("/node_modules/@tanstack/react-table") ||
              id.includes("/node_modules/@tanstack/table-core") ||
              id.includes("/node_modules/@tanstack/react-virtual") ||
              id.includes("/node_modules/@tanstack/virtual-core")
            ) {
              return "vendor-table";
            }
            if (
              id.includes("/node_modules/d3-") ||
              id.includes("/node_modules/victory-vendor") ||
              id.includes("/node_modules/decimal.js-light") ||
              id.includes("/node_modules/internmap") ||
              id.includes("/node_modules/lodash/") ||
              id.includes("/node_modules/fast-equals") ||
              id.includes("/node_modules/recharts-scale") ||
              id.includes("/node_modules/eventemitter3") ||
              id.includes("/node_modules/react-smooth")
            ) {
              return "vendor-charts-deps";
            }
            if (id.includes("/node_modules/recharts")) {
              return "vendor-charts";
            }
            if (
              id.includes("/node_modules/framer-motion") ||
              id.includes("/node_modules/motion/")
            ) {
              return "vendor-motion";
            }
            if (
              id.includes("/node_modules/react-markdown") ||
              id.includes("/node_modules/remark-") ||
              id.includes("/node_modules/rehype-") ||
              id.includes("/node_modules/unified") ||
              id.includes("/node_modules/mdast-") ||
              id.includes("/node_modules/hast-") ||
              id.includes("/node_modules/micromark") ||
              id.includes("/node_modules/unist-") ||
              id.includes("/node_modules/vfile") ||
              id.includes("/node_modules/property-information") ||
              id.includes("/node_modules/decode-named-character-reference") ||
              id.includes("/node_modules/character-entities") ||
              id.includes("/node_modules/markdown-table")
            ) {
              return "vendor-markdown";
            }
            if (
              id.includes("/node_modules/date-fns") ||
              id.includes("/node_modules/react-day-picker")
            ) {
              return "vendor-dates";
            }
            if (
              id.includes("/node_modules/@radix-ui/") ||
              id.includes("/node_modules/@floating-ui/")
            ) {
              return "vendor-radix";
            }
            if (id.includes("/node_modules/@base-ui/")) {
              return "vendor-base-ui";
            }
            if (
              id.includes("/node_modules/react-hook-form") ||
              id.includes("/node_modules/@hookform/") ||
              id.includes("/node_modules/zod/")
            ) {
              return "vendor-forms";
            }
            if (id.includes("/node_modules/@dnd-kit/")) {
              return "vendor-dnd";
            }
            if (id.includes("/node_modules/lucide-react")) {
              return "vendor-icons";
            }
            if (
              id.includes("/node_modules/axios/") ||
              id.includes("/node_modules/sonner/") ||
              id.includes("/node_modules/tailwind-merge/") ||
              id.includes("/node_modules/clsx/") ||
              id.includes("/node_modules/class-variance-authority/")
            ) {
              return "vendor-utils";
            }
          }
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:8000",
        changeOrigin: true,
        secure: false,
      },
      "/dashboard": {
        target: "http://127.0.0.1:8000",
        changeOrigin: true,
        secure: false,
      },
    },
  },
});
