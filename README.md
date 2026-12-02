# v6 button teardown spike (DTPPCPSDK-7361)

What does the v6 SDK do when a button is torn down while a payment is in progress?
Feeds ADR 0003 (nebulanodeweb, Decision 2 open question) and DTPPCPSDK-7367.

## Setup

```sh
cp .env.example .env        # add PAYPAL_CLIENT_SECRET (and buyer creds for approve tests)
npm install
npm start                   # http://localhost:8080/?method=paypal
npm test                    # all browsers; or npm run test:chromium / test:headed
npm run report              # markdown table from results/*.json
```

Without `PAYPAL_CLIENT_SECRET`, only `order=deferred` scenarios (the createOrder rejection tests) work.

## How the harness works

`public/harness.js` defines `<spike-component>`, which copies how EPS's button components work today
(`nebulanodeweb/sdk/src/components/*-button.ts`). The v6 button sits in an open shadow root, the
session is created at init, click calls `start({ presentationMode: "auto" }, orderPromise)`, and
`disconnectedCallback` only nulls references. The harness also keeps every session in
`harness.sessions`, so a test can call `cancel()` / `destroy()` after the element is gone.

Query params: `method=paypal|paylater|venmo|card`, `order=server|deferred`, `pm=auto|popup|modal`,
`sdk=<url>` (e.g. a local core-web-sdk build). The page has buttons for every action, so each
scenario can also be run by hand.

Every test writes `results/<browser>__<method>__<scenario>.json`, which records the SDK version, the
checkout surface (popup / modal / inline), callbacks per session, the popup state and a snapshot of
the SDK's `paypal-sdk-*` overlays.

## Ticket question → test

| Question                                        | Test(s) in `tests/teardown.spec.mjs`                                |
| ----------------------------------------------- | ------------------------------------------------------------------- |
| Payment keeps running after button removed?     | `remove element, then buyer cancels` / `then buyer approves`        |
| onApprove / onCancel / onError still fire?      | same, plus `baseline` vs `remove element, then createOrder rejects` |
| Popup closes, focus, overlay?                   | `popupClosedByRemoval` and overlay snapshots in the above           |
| `destroy()` / `cancel()` mid-payment?           | `remove element, then session.destroy()` / `session.cancel()`       |
| Guest card when targetElement is gone?          | `card` variants of all of the above (`inlineIframes` snapshot)      |
| New session on same sdkInstance while old runs? | `new session on same sdkInstance while old checkout is open`        |
| (ADR move case, current EPS code)               | `move element mid-payment (current EPS behavior)`                   |

## Manual steps (not automated)

- **Venmo and guest card approve.** Run `npm start`, open `?method=venmo` or `?method=card`, click
  the button, press "Remove current element", then finish the payment (sandbox Venmo account, or
  test card 4111 1111 1111 1111). Watch the log for `onApprove`.
- **onError raised by checkout itself** (not by createOrder): needs a checkout-side failure, e.g. a
  sandbox buyer with a declined funding source.
- **Real Safari**: Playwright's WebKit isn't Safari's popup or ITP behavior. Repeat the PayPal
  `remove → cancel` and `remove → destroy` steps by hand in Safari.

## Results so far (Chromium, sandbox v6 6.72.6)

| Scenario                                         | PayPal                          | Pay Later | Venmo | Card                       |
| ------------------------------------------------ | ------------------------------- | --------- | ----- | -------------------------- |
| createOrder rejects (baseline and after removal) | popup closes, `start()` rejects | same      | same  | `start()` rejects (inline) |

A rejected order promise rejects `start()`; it doesn't call `onError`. Removing the button didn't
change that.

## Findings from source (core-web-sdk, v6 6.73.0 in repo / 6.72.6 on sandbox)

- **Button removal doesn't touch the session.** `SdkButtonWrapper.disconnectedCallback` only removes
  its click listener (`packages/web-sdk-ui/src/buttons/SdkButtonWrapper/SdkButtonWrapper.ts`).
  Overlays (`paypal-sdk-paypal-modal`, `-iframe-modal`, `-payment-handler-modal`) are appended to
  `document.body`, not to the button's container.
- **Guest card is the exception.** In inline mode, `PayPalGuestPaymentSession` inserts the card form
  `<paypal-sdk-iframe>` as a sibling of the button (`targetElement.after(...)`), i.e. inside
  `<paypal-basic-card-container>` in EPS's shadow root. Removing the element removes the card form
  with it, and moving it reloads the iframe. Resize events also size the iframe from
  `targetElement.offsetWidth`, which is 0 once the button is detached.
- **`destroy()`** closes the popup, removes the modal and drops the `onComplete` listener, so no
  callback fires afterward.
- **`cancel()`** closes the popup (`Popup.cancel`) and leaves the session reusable.
- **Concurrent sessions.** Every `Popup` gets a unique window name (prefix + UUID), so a second
  session opens a second popup instead of reusing the first. Each presentation mode only cancels its
  own open popup on `start()`.
- **EPS today:** `disconnectedCallback` nulls `this.session`, and a reconnect doesn't re-initialize.
  After a move, the button is visible but clicks do nothing.

## Competitor survey (to verify, links to confirm)

- Stripe Elements: `element.unmount()` / `element.destroy()`.
  https://docs.stripe.com/js/element/other_methods/unmount,
  https://docs.stripe.com/js/element/other_methods/destroy. Check whether `confirmPayment` requires
  a mounted element.
- Adyen Web Drop-in / Components: `unmount()`.
  https://docs.adyen.com/online-payments/build-your-integration/
- Braintree Drop-in `teardown()`, PayPal Checkout component `teardown()`.
  https://braintree.github.io/braintree-web-drop-in/docs/current/Dropin.html#teardown
- PayPal JS SDK v5 (zoid): check what happens when the button container is removed. zoid watches
  the container and may destroy the component, which would close the popup. That would be direct
  in-house precedent.
