import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  base: "/dog-ear-deals/",
  plugins: [react()],
  test: {
    environment: "jsdom",
  },
});
