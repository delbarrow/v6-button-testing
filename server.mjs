// Minimal sandbox merchant server for the teardown spike.
// Serves public/ and proxies Orders v2 create/capture with the app's secret.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";

const {
  PAYPAL_CLIENT_ID,
  PAYPAL_CLIENT_SECRET,
  PORT = "8080",
  SDK_URL = "https://www.sandbox.paypal.com/web-sdk/v6/core",
} = process.env;

if (!PAYPAL_CLIENT_ID) {
  console.error("Set PAYPAL_CLIENT_ID in .env");
  process.exit(1);
}
if (!PAYPAL_CLIENT_SECRET) {
  console.warn("PAYPAL_CLIENT_SECRET not set: /api/orders will fail; only order=deferred scenarios work.");
}

const API = "https://api-m.sandbox.paypal.com";
const PUBLIC_DIR = join(import.meta.dirname, "public");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };

let token = null;
async function accessToken() {
  if (token && token.expiresAt > Date.now()) return token.value;
  const res = await fetch(`${API}/v1/oauth2/token`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${Buffer.from(`${PAYPAL_CLIENT_ID}:${PAYPAL_CLIENT_SECRET}`).toString("base64")}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: "grant_type=client_credentials",
  });
  const body = await res.json();
  if (!res.ok) throw new Error(`oauth failed: ${res.status} ${JSON.stringify(body)}`);
  token = { value: body.access_token, expiresAt: Date.now() + (body.expires_in - 60) * 1000 };
  return token.value;
}

async function paypal(path, init = {}) {
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${await accessToken()}`,
      "Content-Type": "application/json",
      ...init.headers,
    },
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, debugId: res.headers.get("paypal-debug-id") };
}

function json(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);

    if (url.pathname === "/api/config") {
      return json(res, 200, { clientId: PAYPAL_CLIENT_ID, sdkUrl: SDK_URL });
    }

    if (req.method === "POST" && url.pathname === "/api/orders") {
      const r = await paypal("/v2/checkout/orders", {
        method: "POST",
        body: JSON.stringify({
          intent: "CAPTURE",
          purchase_units: [{ amount: { currency_code: "USD", value: "100.00" } }],
        }),
      });
      return json(res, r.status, { ...r.body, debugId: r.debugId });
    }

    const capture = url.pathname.match(/^\/api\/orders\/([A-Z0-9]+)\/capture$/);
    if (req.method === "POST" && capture) {
      const r = await paypal(`/v2/checkout/orders/${capture[1]}/capture`, { method: "POST" });
      return json(res, r.status, { status: r.body?.status, debugId: r.debugId });
    }

    const file = normalize(join(PUBLIC_DIR, url.pathname === "/" ? "index.html" : url.pathname));
    if (!file.startsWith(PUBLIC_DIR)) return json(res, 403, { error: "forbidden" });
    const data = await readFile(file);
    res.writeHead(200, { "Content-Type": TYPES[extname(file)] ?? "application/octet-stream" });
    res.end(data);
  } catch (err) {
    if (err.code === "ENOENT") return json(res, 404, { error: "not found" });
    console.error(err);
    json(res, 500, { error: String(err) });
  }
}).listen(Number(PORT), () => console.log(`http://localhost:${PORT}`));
