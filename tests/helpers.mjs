import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const METHODS = ["paypal", "paylater", "venmo", "card"];
const RESULTS_DIR = join(import.meta.dirname, "..", "results");

export async function openHarness(page, { method, order = "server", pm = "auto" }) {
  await page.goto(`/?method=${method}&order=${order}&pm=${pm}`);
  await page.waitForFunction(() => window.harness?.ready || window.harness?.bootError, null, { timeout: 30_000 });
  const bootError = await page.evaluate(() => window.harness.bootError);
  if (bootError) throw new Error(bootError);
}

/** Clicks the v6 button inside the given slot (Playwright pierces open shadow roots). */
export async function clickButton(page, slot = "slot-a") {
  const tag = await page.evaluate(() => window.harness.method);
  const selector = {
    paypal: "paypal-button",
    paylater: "paypal-pay-later-button",
    venmo: "venmo-button",
    card: "paypal-basic-card-button",
  }[tag];
  await page.locator(`#${slot} ${selector}`).click();
}

/**
 * Waits for whatever checkout surface v6 chose for presentationMode "auto":
 * a popup window, an iframe modal, or (guest card) an inline iframe.
 */
export async function clickAndWaitForCheckout(page, slot = "slot-a", timeout = 15_000) {
  // Listen before clicking so a fast popup is not missed.
  const popupPromise = page.waitForEvent("popup", { timeout });
  await clickButton(page, slot);
  return waitForCheckout(page, popupPromise, timeout);
}

async function waitForCheckout(page, popupPromise, timeout) {
  const popup = popupPromise.then((p) => ({ kind: "popup", popup: p })).catch(() => null);
  const inPage = page
    .waitForFunction(
      () => {
        const s = window.harness.snapshot();
        if (s.inlineIframes.length) return "inline";
        if (s.overlays.some((o) => o.tag === "paypal-sdk-iframe-modal" && o.visible)) return "modal";
        if (s.overlays.some((o) => o.tag === "paypal-sdk-payment-handler-modal" && o.visible)) return "payment-handler";
        return false;
      },
      null,
      { timeout, polling: 250 },
    )
    .then(async (h) => ({ kind: await h.jsonValue() }))
    .catch(() => null);
  // A popup also shows the overlay modal, so prefer the popup when both appear.
  const first = await Promise.race([popup, inPage]);
  if (first?.kind === "popup") return first;
  const p = await Promise.race([popup, new Promise((r) => setTimeout(() => r(null), 1500))]);
  return p ?? first ?? { kind: "none" };
}

export async function events(page) {
  return page.evaluate(() => window.harness.events);
}

export async function callbacks(page, sessionNo) {
  return (await events(page))
    .filter((e) => ["onApprove", "onCancel", "onError", "onComplete"].includes(e.type))
    .filter((e) => sessionNo === undefined || e.sessionNo === sessionNo)
    .map((e) => e.type);
}

export async function waitForCallback(page, type, sessionNo, timeout = 15_000) {
  try {
    await page.waitForFunction(
      ([type, no]) => window.harness.events.some((e) => e.type === type && (no === undefined || e.sessionNo === no)),
      [type, sessionNo],
      { timeout, polling: 250 },
    );
    return true;
  } catch {
    return false;
  }
}

export async function snapshot(page) {
  return page.evaluate(() => window.harness.snapshot());
}

/** Writes a per-run observation file consumed by scripts/summarize.mjs. */
export async function saveResult(testInfo, page, method, scenario, observations) {
  await mkdir(RESULTS_DIR, { recursive: true });
  const version = await page.evaluate(() => window.harness?.version).catch(() => null);
  const result = {
    scenario,
    method,
    browser: testInfo.project.name,
    sdkVersion: version,
    date: new Date().toISOString(),
    observations,
    events: await events(page).catch(() => []),
  };
  await writeFile(
    join(RESULTS_DIR, `${testInfo.project.name}__${method}__${scenario}.json`),
    JSON.stringify(result, null, 2),
  );
  await testInfo.attach("observations", { body: JSON.stringify(result, null, 2), contentType: "application/json" });
}

/** Best-effort sandbox buyer login + approve inside the checkout popup. */
export async function approveInPopup(popup, { email, password }) {
  await popup.waitForLoadState("domcontentloaded");
  const emailInput = popup.locator("#email");
  if (await emailInput.isVisible({ timeout: 20_000 }).catch(() => false)) {
    await emailInput.fill(email);
    const next = popup.locator("#btnNext");
    if (await next.isVisible().catch(() => false)) await next.click();
    await popup.locator("#password").fill(password);
    await popup.locator("#btnLogin").click();
  }
  const submit = popup.locator(
    '[data-testid="submit-button-initial"], #payment-submit-btn, button:has-text("Complete Purchase"), button:has-text("Continue to Review Order"), button:has-text("Pay")',
  );
  await submit.first().click({ timeout: 45_000 });
}
