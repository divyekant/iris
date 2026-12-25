// The mail that a thing comes from (client/src/ui/origin.ts): one page reads it one time.
import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./mount.mjs";

const { reader } = await load("/src/ui/origin.ts");

test("a slow answer of an earlier request never takes the place of a later mail", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const was = globalThis.fetch;
  t.after(() => (globalThis.fetch = was));
  const mail = (text) => ({ id: "m-1", from: { name: "Dana", address: "dana@northwind.example" }, text, gone: false, hostile: [], holds: [], released: [], items: [] });
  const json = (body) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  const open = [];
  globalThis.fetch = async (url) => (String(url).includes("messages?ids=") ? json({ messages: [{ id: "m-1", gone: false, held: false }] }) : new Promise((go) => open.push((text) => go(json(mail(text))))));
  const turn = () => new Promise((go) => setImmediate(go));
  const read = reader();
  // The first request takes more than 5 seconds, so the page goes on without the mail.
  const first = read("m-1");
  await turn();
  t.mock.timers.tick(5001);
  assert.deepEqual(await first, { lost: "fails" });
  const second = read("m-1");
  await turn();
  open[1]("The new text.");
  assert.equal((await second).mail.text, "The new text.");
  open[0]("The old text.");
  for (let i = 0; i < 5; i++) await turn();
  assert.equal((await read("m-1")).mail.text, "The new text.");
  assert.equal(open.length, 2, "The page has the mail, so it does not ask for it again.");
});

test("a mail that the page has stays when a new read of it fails, with the danger that the engine names", async (t) => {
  const was = globalThis.fetch;
  t.after(() => (globalThis.fetch = was));
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const mail = { id: "m-1", from: { name: "Dana", address: "dana@northwind.example" }, text: "Hi.", gone: false, hostile: [], released: [], items: [] };
  for (const [holds, now, want] of [
    [[], { gone: false, held: true }, { gone: false, holds: ["other"] }],
    // Iris let the mail in since then. Only a full read says so.
    [["link"], { gone: false, held: false }, { gone: false, holds: ["link"] }],
    [["link"], { gone: true }, { gone: true, holds: ["link"] }],
    [["check"], { gone: false, held: true }, { gone: false, holds: ["check"] }],
  ]) {
    let fails = false;
    globalThis.fetch = async (url) => (String(url).includes("messages?ids=") ? json({ messages: [{ id: "m-1", ...now }] }) : fails ? json({ error: "The store is busy." }, 503) : json({ ...mail, holds }));
    const read = reader();
    await read("m-1");
    fails = true;
    for (let i = 0; i < 2; i++) assert.deepEqual(await read("m-1"), { mail: { ...mail, holds, ...want } });
    fails = false;
    assert.deepEqual(await read("m-1"), { mail: { ...mail, holds } }, "The next read that works counts.");
  }
});
