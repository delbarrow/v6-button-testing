import { defineConfig, devices } from "@playwright/test";

try {
  process.loadEnvFile(".env");
} catch {}

const PORT = process.env.PORT ?? "8080";

export default defineConfig({
  testDir: "tests",
  timeout: 120_000,
  workers: 1, // sandbox checkout is shared state; keep runs serial
  retries: 0,
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    baseURL: `http://localhost:${PORT}`,
    headless: !process.env.HEADED,
    trace: "retain-on-failure",
    video: "retain-on-failure",
  },
  // "Most used browsers": Chrome, Safari (WebKit), Edge, Firefox.
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "webkit", use: { ...devices["Desktop Safari"] } },
    { name: "firefox", use: { ...devices["Desktop Firefox"] } },
    { name: "edge", use: { ...devices["Desktop Edge"], channel: "msedge" } },
  ],
  webServer: {
    command: "npm start",
    url: `http://localhost:${PORT}/api/config`,
    reuseExistingServer: true,
  },
});
