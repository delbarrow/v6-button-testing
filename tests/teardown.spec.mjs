// DTPPCPSDK-7361: what does v6 do when its button is torn down mid-payment?
//
// Each test records what actually happened (results/*.json) instead of
// failing on the first surprise; `expect.soft` marks the behavior ADR 0003's
// payment-in-progress rule depends on. Run `npm run report` to get a table.

import { test, expect } from "@playwright/test";
import {
  METHODS,
  openHarness,
  clickButton,
  clickAndWaitForCheckout,
  waitForCallback,
  callbacks,
  snapshot,
  saveResult,
  approveInPopup,
} from "./helpers.mjs";

const QUIET_MS = 5_000; // how long to wait for "nothing should happen" checks
const buyer = { email: process.env.SANDBOX_BUYER_EMAIL, password: process.env.SANDBOX_BUYER_PASSWORD };

for (const method of METHODS) {
  test.describe(method, () => {
    // Q1/Q2/Q3: button removed while checkout is open, buyer cancels.
    test("remove element, then buyer cancels", async ({ page }, testInfo) => {
      await openHarness(page, { method });
      const checkout = await clickAndWaitForCheckout(page);
      const beforeRemove = await snapshot(page);
      await page.evaluate(() => window.harness.remove());
      const afterRemove = await snapshot(page);

      let popupClosedBySdk = null;
      if (checkout.kind === "popup") {
        await page.waitForTimeout(1_000);
        popupClosedBySdk = checkout.popup.isClosed();
        if (!popupClosedBySdk) await checkout.popup.close();
      }
      const gotCancel = await waitForCallback(page, "onCancel", 1);
      const afterCancel = await snapshot(page);

      await saveResult(testInfo, page, method, "remove-then-cancel", {
        checkoutKind: checkout.kind,
        popupClosedByRemoval: popupClosedBySdk,
        beforeRemove,
        afterRemove,
        afterCancel,
        callbacks: await callbacks(page, 1),
      });

      if (checkout.kind === "popup") {
        expect.soft(popupClosedBySdk, "removing the button should not close the popup").toBe(false);
        expect.soft(gotCancel, "onCancel should fire after the button is gone").toBe(true);
        expect.soft(afterCancel.overlays.filter((o) => o.visible), "overlay should be cleaned up").toEqual([]);
      }
      if (method === "card") {
        // Hypothesis from source: the inline form lives next to the button in
        // the same shadow root, so it is removed with it.
        expect.soft(afterRemove.inlineIframes, "inline card form removed with the element").toEqual([]);
      }
    });

    // Q2: error path after removal. A deferred createOrder lets us reject while
    // the popup is open. Note: v6 surfaces a rejected order promise by
    // rejecting start(), not via onError, so "error surfaced" accepts either.
    // The baseline run (no removal) shows what "normal" looks like.
    for (const removeFirst of [false, true]) {
      const scenario = removeFirst ? "remove-then-error" : "baseline-error";
      test(`${removeFirst ? "remove element, then" : "baseline (no removal):"} createOrder rejects`, async ({ page }, testInfo) => {
        await openHarness(page, { method, order: "deferred" });
        const checkout = await clickAndWaitForCheckout(page);
        if (removeFirst) await page.evaluate(() => window.harness.remove());
        await page.evaluate(() => window.harness.rejectOrder());
        const [onError, startRejected] = await Promise.all([
          waitForCallback(page, "onError", 1, QUIET_MS),
          waitForCallback(page, "session.start.rejected", 1, QUIET_MS),
        ]);
        await saveResult(testInfo, page, method, scenario, {
          checkoutKind: checkout.kind,
          popupClosedAfterError: checkout.popup ? checkout.popup.isClosed() : null,
          errorSurfacedVia: [onError && "onError", startRejected && "start() rejection"].filter(Boolean),
          afterError: await snapshot(page),
          callbacks: await callbacks(page, 1),
        });
        expect.soft(onError || startRejected, "the error should reach the merchant").toBe(true);
      });
    }

    // Q2: onError raised by checkout itself (not createOrder) needs a real
    // checkout-side failure; see README "Manual: onError from checkout".

    // Q2: onApprove after removal. Needs a sandbox buyer account.
    test("remove element, then buyer approves", async ({ page }, testInfo) => {
      test.skip(!buyer.email || !buyer.password, "set SANDBOX_BUYER_EMAIL / SANDBOX_BUYER_PASSWORD");
      test.skip(method === "venmo" || method === "card", "approve automation only covers PayPal/Pay Later; run manually (see README)");
      await openHarness(page, { method });
      const checkout = await clickAndWaitForCheckout(page);
      test.skip(checkout.kind !== "popup", `checkout opened as ${checkout.kind}`);
      await page.evaluate(() => window.harness.remove());
      await approveInPopup(checkout.popup, buyer);
      const gotApprove = await waitForCallback(page, "onApprove", 1, 60_000);
      await waitForCallback(page, "capture.response", 1, 15_000);
      await saveResult(testInfo, page, method, "remove-then-approve", {
        checkoutKind: checkout.kind,
        afterApprove: await snapshot(page),
        callbacks: await callbacks(page, 1),
      });
      expect.soft(gotApprove, "onApprove should fire after the button is gone").toBe(true);
    });

    // Q4: destroy() mid-payment (what a naive disconnectedCallback would do).
    test("remove element, then session.destroy()", async ({ page }, testInfo) => {
      await openHarness(page, { method });
      const checkout = await clickAndWaitForCheckout(page);
      await page.evaluate(() => window.harness.remove());
      await page.evaluate(() => window.harness.destroy());
      await page.waitForTimeout(QUIET_MS);
      await saveResult(testInfo, page, method, "remove-then-destroy", {
        checkoutKind: checkout.kind,
        popupClosedByDestroy: checkout.popup ? checkout.popup.isClosed() : null,
        afterDestroy: await snapshot(page),
        callbacks: await callbacks(page, 1),
      });
      if (checkout.popup) expect.soft(checkout.popup.isClosed(), "destroy closes the popup").toBe(true);
    });

    // Q4: cancel() mid-payment.
    test("remove element, then session.cancel()", async ({ page }, testInfo) => {
      await openHarness(page, { method });
      const checkout = await clickAndWaitForCheckout(page);
      await page.evaluate(() => window.harness.remove());
      await page.evaluate(() => window.harness.cancel());
      await waitForCallback(page, "onCancel", 1, QUIET_MS);
      await saveResult(testInfo, page, method, "remove-then-cancel-api", {
        checkoutKind: checkout.kind,
        popupClosedByCancel: checkout.popup ? checkout.popup.isClosed() : null,
        afterCancel: await snapshot(page),
        callbacks: await callbacks(page, 1),
      });
    });

    // Q6: a new session on the same sdkInstance while the old one is still open.
    test("new session on same sdkInstance while old checkout is open", async ({ page }, testInfo) => {
      await openHarness(page, { method });
      const first = await clickAndWaitForCheckout(page, "slot-a");
      await page.evaluate(() => window.harness.remove());
      await page.evaluate(() => window.harness.mount("slot-b"));
      const second = await clickAndWaitForCheckout(page, "slot-b");
      const bothOpen = await snapshot(page);
      const firstPopupStillOpen = first.popup ? !first.popup.isClosed() : null;

      // Close the second checkout first, then the first, and see which sessions hear about it.
      if (second.popup && !second.popup.isClosed()) await second.popup.close();
      await waitForCallback(page, "onCancel", 2, QUIET_MS);
      if (first.popup && !first.popup.isClosed()) await first.popup.close();
      await waitForCallback(page, "onCancel", 1, QUIET_MS);

      await saveResult(testInfo, page, method, "concurrent-sessions", {
        firstKind: first.kind,
        secondKind: second.kind,
        firstPopupStillOpenAfterSecondStart: firstPopupStillOpen,
        samePopupWindow: first.popup && second.popup ? first.popup === second.popup : null,
        bothOpen,
        afterBothClosed: await snapshot(page),
        session1Callbacks: await callbacks(page, 1),
        session2Callbacks: await callbacks(page, 2),
      });
    });

    // ADR "move" case with EPS's current component (refs nulled on disconnect).
    test("move element mid-payment (current EPS behavior)", async ({ page }, testInfo) => {
      await openHarness(page, { method });
      const checkout = await clickAndWaitForCheckout(page);
      await page.evaluate(() => window.harness.move("slot-b"));
      const afterMove = await snapshot(page);
      if (checkout.popup && !checkout.popup.isClosed()) await checkout.popup.close();
      await waitForCallback(page, "onCancel", 1, QUIET_MS);
      // Click the moved button again: today's EPS nulled the session on disconnect.
      await clickButton(page, "slot-b").catch(() => {});
      await page.waitForTimeout(2_000);
      const evts = await page.evaluate(() => window.harness.events.map((e) => e.type));
      await saveResult(testInfo, page, method, "move-mid-payment", {
        checkoutKind: checkout.kind,
        afterMove,
        callbacks: await callbacks(page, 1),
        secondClickIgnored: evts.includes("click.ignored"),
      });
    });
  });
}
