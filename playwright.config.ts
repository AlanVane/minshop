import { defineConfig, devices } from "@playwright/test";
import { env } from "node:process";

export default defineConfig({
  testDir: "./test/e2e",
  outputDir: "test-results/e2e",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: env.E2E_BASE_URL ?? "http://127.0.0.1:8792",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "webkit",
      use: { ...devices["Desktop Safari"] },
    },
    {
      name: "firefox",
      use: {
        ...devices["Desktop Firefox"],
        // Local/CI hosts can carry a system proxy that intercepts 127.0.0.1;
        // headless Firefox otherwise fails with NS_ERROR_PROXY_CONNECTION_REFUSED.
        launchOptions: {
          firefoxUserPrefs: { "network.proxy.type": 0 },
        },
      },
    },
  ],
});
