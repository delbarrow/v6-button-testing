// Teardown spike harness (DTPPCPSDK-7361).
//
// <spike-component> mirrors how EPS's button components (nebulanodeweb
// sdk/src/components/*-button.ts) use v6 today:
//   - an open shadow root holding the v6 button element
//   - the session is created when the component initializes
//   - click calls session.start({ presentationMode: "auto" }, orderPromise)
//   - disconnectedCallback only nulls its references
// The harness also keeps every session in `harness.sessions` so a test can
// call cancel()/destroy() after the element has been removed, which is what
// the ADR's teardown work would add.

const params = new URLSearchParams(location.search);
const METHOD = params.get("method") ?? "paypal";
const ORDER_MODE = params.get("order") ?? "server"; // server | deferred
const PRESENTATION_MODE = params.get("pm") ?? "auto";

const METHODS = {
  paypal: {
    component: "paypal-payments",
    tag: "paypal-button",
    create: (sdk, o) => sdk.createPayPalOneTimePaymentSession(o),
  },
  paylater: {
    component: "paypal-payments",
    tag: "paypal-pay-later-button",
    attrs: { countryCode: "US", productCode: "PAYLATER" },
    create: (sdk, o) => sdk.createPayLaterOneTimePaymentSession(o),
  },
  venmo: {
    component: "venmo-payments",
    tag: "venmo-button",
    create: (sdk, o) => sdk.createVenmoOneTimePaymentSession(o),
  },
  card: {
    component: "paypal-guest-payments",
    tag: "paypal-basic-card-button",
    container: "paypal-basic-card-container",
    attrs: { "buyer-country": "US" },
    create: (sdk, o) => sdk.createPayPalGuestOneTimePaymentSession(o),
    startOptions: (el) => ({ targetElement: el, buyerCountry: "US" }),
  },
};
const method = METHODS[METHOD];
if (!method) throw new Error(`unknown method ${METHOD}`);

const t0 = performance.now();
const events = [];
const logEl = document.getElementById("log");

function record(type, data = {}) {
  const entry = { t: Math.round(performance.now() - t0), type, ...data };
  events.push(entry);
  logEl.textContent += `${String(entry.t).padStart(7)}ms  ${type}  ${JSON.stringify(data)}\n`;
  logEl.scrollTop = logEl.scrollHeight;
  return entry;
}

window.addEventListener("error", (e) => record("window.error", { message: e.message }));
window.addEventListener("unhandledrejection", (e) =>
  record("unhandledrejection", { reason: String(e.reason?.message ?? e.reason) }),
);

const deferredOrders = [];

async function createOrder(sessionNo) {
  record("createOrder.called", { sessionNo, mode: ORDER_MODE });
  if (ORDER_MODE === "deferred") {
    return new Promise((resolve, reject) => {
      deferredOrders.push({ sessionNo, resolve, reject });
    });
  }
  const res = await fetch("/api/orders", { method: "POST" });
  const body = await res.json();
  record("createOrder.response", { sessionNo, status: res.status, id: body.id, debugId: body.debugId });
  return { orderId: body.id };
}

async function serverOrderId() {
  const res = await fetch("/api/orders", { method: "POST" });
  return (await res.json()).id;
}

let sdkInstance;
let sessionCounter = 0;
const sessions = []; // { no, session, element, started }

class SpikeComponent extends HTMLElement {
  #shadow = this.attachShadow({ mode: "open" });
  #session = null;
  #buttonEl = null;
  #sessionNo = null;
  #initialized = false;

  connectedCallback() {
    record("component.connected", { sessionNo: this.#sessionNo });
    // EPS today initializes once; a reconnect reuses the same (possibly
    // nulled) refs. Keep that behavior so "move" reproduces today's bug.
    if (this.#initialized) return;
    this.#initialized = true;
    this.#initialize();
  }

  disconnectedCallback() {
    record("component.disconnected", { sessionNo: this.#sessionNo });
    // Mirrors EPS today: drop references, no cancel/destroy.
    this.#session = null;
    this.#buttonEl = null;
  }

  #initialize() {
    const no = ++sessionCounter;
    this.#sessionNo = no;
    const cb = (name) => async (data) => {
      record(name, { sessionNo: no, data: safe(data) });
      if (name === "onApprove" && ORDER_MODE === "server" && data?.orderId) {
        const res = await fetch(`/api/orders/${data.orderId}/capture`, { method: "POST" });
        record("capture.response", { sessionNo: no, status: res.status, body: await res.json() });
      }
    };
    this.#session = method.create(sdkInstance, {
      onApprove: cb("onApprove"),
      onCancel: cb("onCancel"),
      onError: cb("onError"),
      onComplete: cb("onComplete"),
    });
    sessions.push({ no, session: this.#session, element: this, started: false });
    record("session.created", { sessionNo: no });

    const button = document.createElement(method.tag);
    for (const [k, v] of Object.entries(method.attrs ?? {})) button.setAttribute(k, v);
    button.addEventListener("click", () => this.#handleClick());
    this.#buttonEl = button;

    if (method.container) {
      const container = document.createElement(method.container);
      container.appendChild(button);
      this.#shadow.appendChild(container);
    } else {
      this.#shadow.appendChild(button);
    }
  }

  async #handleClick() {
    if (!this.#session) {
      record("click.ignored", { sessionNo: this.#sessionNo, reason: "session ref is null" });
      return;
    }
    const entry = sessions.find((s) => s.no === this.#sessionNo);
    entry.started = true;
    record("session.start", { sessionNo: this.#sessionNo });
    try {
      await this.#session.start(
        { presentationMode: PRESENTATION_MODE, ...(method.startOptions?.(this.#buttonEl) ?? {}) },
        createOrder(this.#sessionNo),
      );
      record("session.start.resolved", { sessionNo: this.#sessionNo });
    } catch (err) {
      record("session.start.rejected", { sessionNo: this.#sessionNo, error: String(err?.message ?? err) });
    }
  }
}

function safe(v) {
  try {
    return JSON.parse(JSON.stringify(v ?? null));
  } catch {
    return String(v);
  }
}

function current() {
  return document.querySelector("spike-component");
}

function lastStarted() {
  return [...sessions].reverse().find((s) => s.started) ?? sessions.at(-1);
}

// Everything the v6 SDK attaches outside the merchant's container.
function snapshot() {
  const overlays = [...document.body.querySelectorAll(":scope > [class], :scope > *")]
    .filter((el) => el.tagName.toLowerCase().startsWith("paypal-sdk-"))
    .map((el) => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return {
        tag: el.tagName.toLowerCase(),
        visible: cs.display !== "none" && cs.visibility !== "hidden" && r.width > 0 && r.height > 0,
        size: `${Math.round(r.width)}x${Math.round(r.height)}`,
      };
    });
  const inlineIframes = [];
  for (const host of document.querySelectorAll("spike-component")) {
    host.shadowRoot.querySelectorAll("paypal-sdk-iframe").forEach((el) => {
      const r = el.getBoundingClientRect();
      inlineIframes.push({ inShadowOf: host.parentElement?.id, size: `${Math.round(r.width)}x${Math.round(r.height)}` });
    });
  }
  return {
    components: [...document.querySelectorAll("spike-component")].map((el) => el.parentElement?.id),
    overlays,
    inlineIframes,
    activeElement: document.activeElement?.tagName?.toLowerCase() ?? null,
  };
}

const harness = {
  method: METHOD,
  orderMode: ORDER_MODE,
  events,
  sessions,
  record,
  snapshot: () => record("snapshot", snapshot()) && snapshot(),
  mount(slot = "slot-a") {
    const el = document.createElement("spike-component");
    document.getElementById(slot).appendChild(el);
    return sessionCounter;
  },
  remove() {
    const el = current();
    if (!el) return false;
    record("action.remove", { from: el.parentElement?.id });
    el.remove();
    return true;
  },
  move(slot = "slot-b") {
    const el = current();
    if (!el) return false;
    record("action.move", { from: el.parentElement?.id, to: slot });
    document.getElementById(slot).appendChild(el);
    return true;
  },
  cancel(no = lastStarted()?.no) {
    record("action.session.cancel", { sessionNo: no });
    try {
      sessions.find((s) => s.no === no).session.cancel();
    } catch (err) {
      record("action.session.cancel.threw", { sessionNo: no, error: String(err?.message ?? err) });
    }
  },
  destroy(no = lastStarted()?.no) {
    record("action.session.destroy", { sessionNo: no });
    try {
      sessions.find((s) => s.no === no).session.destroy();
    } catch (err) {
      record("action.session.destroy.threw", { sessionNo: no, error: String(err?.message ?? err) });
    }
  },
  async resolveOrder() {
    const d = deferredOrders.shift();
    if (!d) return false;
    const orderId = await serverOrderId();
    record("action.order.resolve", { sessionNo: d.sessionNo, orderId });
    d.resolve({ orderId });
    return true;
  },
  rejectOrder() {
    const d = deferredOrders.shift();
    if (!d) return false;
    record("action.order.reject", { sessionNo: d.sessionNo });
    d.reject(new Error("spike: createOrder rejected on purpose"));
    return true;
  },
};
window.harness = harness;

document.getElementById("controls").addEventListener("click", (e) => {
  const action = e.target.dataset?.action;
  if (action) harness[action]();
});

async function boot() {
  const { clientId, sdkUrl } = await (await fetch("/api/config")).json();
  const url = params.get("sdk") ?? sdkUrl;
  await new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = url;
    s.onload = resolve;
    s.onerror = () => reject(new Error(`failed to load ${url}`));
    document.head.appendChild(s);
  });
  sdkInstance = await window.paypal.createInstance({
    clientId,
    components: [method.component],
    pageType: "checkout",
  });
  customElements.define("spike-component", SpikeComponent);
  const version = window.paypal.version;
  document.getElementById("meta").textContent = `${METHOD} · v6 ${version} · order=${ORDER_MODE} · pm=${PRESENTATION_MODE}`;
  record("sdk.ready", { version, url, userAgent: navigator.userAgent });
  harness.version = version;
  harness.mount();
  harness.ready = true;
}

boot().catch((err) => {
  record("boot.failed", { error: String(err?.message ?? err) });
  harness.bootError = String(err);
});
