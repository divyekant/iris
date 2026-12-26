// The Outbox (R3-02): each page of it, and the cancel in the preview server.
import { test } from "node:test";
import assert from "node:assert/strict";
import { load, mount } from "./mount.mjs";

const fx = await load("/dev/fixtures.ts");
const api = await load("/src/api.ts");

function serve(answer) {
  const asked = [];
  const saved = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const path = String(url).replace(/^\/api\//, "");
    asked.push(`${init.method ?? "GET"} ${path}`);
    const [status, body] = answer(path, init.method ?? "GET");
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  };
  return { asked, restore: () => (globalThis.fetch = saved) };
}

test("the outbox reads each page, so no send that waits is hidden", async () => {
  const all = fx.outbox();
  const pages = {
    outbox: { ...all, sends: all.sends.slice(0, 1), next: "5" },
    "outbox?after=5": { ...all, sends: all.sends.slice(1, 2), next: "6" },
    "outbox?after=6": { ...all, sends: all.sends.slice(2), next: null },
  };
  const net = serve((path) => (pages[path] ? [200, pages[path]] : [404, { error: "Not found." }]));
  try {
    const box = await api.loadOutbox();
    assert.deepEqual(box.sends.map((s) => s.draft), ["d-14", "d-15", "d-16"]);
    assert.equal(box.next, null);
    assert.deepEqual(net.asked, ["GET outbox", "GET outbox?after=5", "GET outbox?after=6"]);
  } finally {
    net.restore();
  }
});

// Last: it cancels d-16 in the fixture state of this file.
test("the fixture server cancels a send, as the API does", () => {
  const before = fx.outbox().sends.length;
  assert.deepEqual(fx.outboxPost("/outbox/d-16/cancel"), [200, { cancelled: "d-16" }]);
  assert.equal(fx.outbox().sends.length, before - 1);
  assert.equal(fx.outbox().count, before - 1);
  assert.equal(fx.outboxPost("/outbox/d-16/cancel")[0], 404);
  assert.equal(fx.outboxPost("/outbox/d-16/other"), undefined);
});
