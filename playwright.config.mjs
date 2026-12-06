import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/browser-node",
  testMatch: "**/*.test.mjs",
  outputDir: "./.cache/playwright",
  workers: 1,
  use: {
    browserName: "chromium",
    launchOptions: {
      executablePath: process.env.GITHUB_ACTIONS === "true" ? undefined : process.env.CHROMIUM_PATH,
    },
  },
});
