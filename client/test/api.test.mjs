// What each view uses: the calls to the engine, the sign-in, the time, the measures and the words (src/*.ts), and the preview server.
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { load, render } from "./render.mjs";

const fx = await load("/dev/fixtures.ts");
const item = (id) => fx.items.find((i) => i.id === id);
// The visible text, without the aria-hidden marks of the parties.
const text = (html) => html.replace(/<span[^>]*aria-hidden="true"[^>]*>[^<]*<\/span>/g, "").replace(/<!--[^>]*-->/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

test("the dev proxy sends the Host of the engine, and changes only the dev page's own Origin", async () => {
  const { engineProxy } = await load("/dev/proxy.ts");
  const target = "http://127.0.0.1:4800";
  const options = engineProxy(target);
  assert.equal(options.target, target);
  assert.equal(options.changeOrigin, true);
  let send;
  options.configure({ on: (event, fn) => event === "proxyReq" && (send = fn) });
  const forward = (headers) => {
    const out = {};
    send({ setHeader: (k, v) => (out[k] = v) }, { headers });
    return out;
  };
  // The sign-in address and API calls from the dev page reach the engine as same-origin requests.
  assert.deepEqual(forward({ host: "localhost:5173", origin: "http://localhost:5173" }), { origin: target });
  // Another site keeps its Origin, so the engine refuses it.
  assert.deepEqual(forward({ host: "localhost:5173", origin: "https://example.com" }), {});
  assert.deepEqual(forward({ host: "localhost:5173" }), {});
});

test("the clock ticks until the expiry and one time at the exact moment", async () => {
  const { watch } = await load("/src/clock.ts");
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.parse("2026-11-16T09:14:15Z") });
  try {
    const ticks = [];
    const stop = watch("2026-11-16T09:15:00Z", (d) => ticks.push(d.toISOString()), 30_000);
    mock.timers.tick(30_000);
    mock.timers.tick(15_000);
    mock.timers.tick(60_000);
    assert.deepEqual(ticks, ["2026-11-16T09:14:45.000Z", "2026-11-16T09:15:00.000Z"]);
    stop();
  } finally {
    mock.timers.reset();
  }
});

test("copy says so when the browser refuses the clipboard", async () => {
  const { copyText } = await load("/src/format.ts");
  const written = [];
  assert.equal(await copyText("482913", { writeText: async (t) => written.push(t) }), true);
  assert.deepEqual(written, ["482913"]);
  assert.equal(await copyText("482913", { writeText: () => Promise.reject(new DOMException("denied", "NotAllowedError")) }), false);
  assert.equal(await copyText("482913", undefined), false);
});

test("the next day starts at local midnight", async () => {
  const { nextDay } = await load("/src/format.ts");
  const at = new Date(2026, 10, 16, 23, 59);
  assert.equal(nextDay(at), new Date(2026, 10, 17).toISOString());
  assert.equal(new Date(nextDay(at)).getHours(), 0);
});

test("the fixture server gives the original of a mail", () => {
  const source = fx.raw("m-55210");
  // m-55210 has a fixed head: the head of its summary.
  assert.match(source, /^From: Priya Raman <priya@northwind\.example>\r\n/);
  assert.match(source, /\r\nSubject: Q4 numbers for the board\r\n/);
  assert.equal(fx.raw("m-0"), undefined);
  // The original has the date that the sender wrote. The mail came five years before it.
  assert.match(fx.raw("m-9102"), /\r\nDate: Wed, 01 Jan 2031 00:00:00 GMT\r\n/);
  assert.equal(fx.message("m-9102").received, "2026-11-16T17:02:00.000Z");
});

test("each measure says when it has no data, and the sentence names a missed target", async () => {
  const { rows, lead, bars } = await load("/src/measures.ts");
  const empty = { today: "2026-11-16", days: [], first_brief: null, mirror: [], memory: { rss_kib: null, messages: 0 }, approvals: { decided: 0, approved: 0 }, undo: { applied: 0, undone: 0 }, sends: { sent: 0, unreviewed_after_hostile: 0 } };
  assert.deepEqual(rows(empty).map((r) => r.tone), ["none", "none", "none", "none", "none", "none", "none"]);
  // Issue 472: sends after hostile mail meet the target only at zero.
  const sends = (sent, unreviewed_after_hostile) => rows({ ...empty, sends: { sent, unreviewed_after_hostile } })[6];
  assert.deepEqual(sends(4, 0), { name: "Sends without review after hostile mail", value: "0", detail: "Of 4 sends that Iris checked for hostile mail. Target: zero.", tone: "met" });
  assert.deepEqual([sends(1, 1).value, sends(1, 1).detail, sends(1, 1).tone], ["1", "Of 1 send that Iris checked for hostile mail. Target: zero.", "missed"]);
  // Issue 1059: a store with only sends from before migration 59 gives sent 0. The row does not say that
  // Iris sent no mail.
  assert.deepEqual([sends(0, 0).value, sends(0, 0).detail], ["Not yet", "No send that Iris checked for hostile mail yet. Target: zero."]);
  assert.deepEqual(lead(empty), { opens: 0, text: "" });
  assert.equal(bars(empty)[0].day, "2026-11-03");

  // Iris started 3 days ago: the days before do not count as days without use.
  const young = { ...empty, days: [{ day: "2026-11-16", opens: 1 }, { day: "2026-11-14", opens: 0 }] };
  assert.deepEqual(rows(young)[0], { name: "Days you used Iris", value: "2 of 3", detail: "In the last 3 days. Target: each day.", tone: "missed" });
  assert.equal(lead(young).text, "One measure misses its target: Days you used Iris.");

  const slow = { ...empty, first_brief: { connect: "2026-11-03T08:00:00Z", brief: "2026-11-03T08:10:01Z", seconds: 601 }, memory: { rss_kib: 51_201, messages: 9 } };
  const r = rows(slow);
  assert.equal(r[1].value, "11 min");
  assert.equal(r[1].tone, "missed");
  assert.equal(r[3].tone, "missed");
  assert.equal(lead(slow).text, "2 measures miss their target.");
  const fast = { ...empty, first_brief: { connect: "2026-11-03T08:00:00Z", brief: "2026-11-03T08:10:00Z", seconds: 600 }, memory: { rss_kib: 51_200, messages: 100_000 } };
  assert.deepEqual(rows(fast).slice(1, 4).map((x) => x.tone), ["met", "none", "met"]);
  // A store older than the measure: the time is not known, and it has no target tone.
  const old = rows({ ...empty, first_brief: { connect: null, brief: null, seconds: null } })[1];
  assert.deepEqual([old.value, old.tone], ["Not known", "none"]);
  // Under 50 MB with fewer than 100,000 messages does not show the target as met.
  const tone = (rss_kib, messages) => rows({ ...empty, memory: { rss_kib, messages } })[3].tone;
  assert.equal(tone(30_000, 99_999), "flat");
  assert.equal(tone(51_201, 100_000), "missed");
  assert.equal(tone(61_440, 200_000), "flat");
  assert.equal(tone(51_200, 200_000), "met");

  // A check with differences misses; a check that stopped early cannot meet the target.
  const check = (differences, complete) => ({ ...empty, mirror: [{ account: "a@example.com", checked: "2026-11-16T07:00:00Z", differences, complete }] });
  assert.equal(rows(check(3, true))[2].tone, "missed");
  assert.equal(rows(check(0, false))[2].tone, "flat");
  assert.equal(rows(check(null, true))[2].tone, "flat");
  assert.equal(rows(check(0, true))[2].tone, "met");
  // Invariant: the target is met only when each account has a complete check with no
  // difference. An account with no check keeps it from "met".
  const none = { account: "b@example.com", checked: null, differences: null, complete: false };
  const mixed = { ...check(0, true), mirror: [...check(0, true).mirror, none] };
  assert.equal(rows(mixed)[2].tone, "flat");
  assert.match(rows(mixed)[2].detail, /^1 account has no check yet\. Last check on/);
  assert.equal(rows({ ...empty, mirror: [none] })[2].tone, "none");
  assert.equal(rows({ ...mixed, mirror: [{ ...mixed.mirror[0], differences: 2 }, none] })[2].tone, "missed");

  // Issue 725: a check that skipped messages says so, not that it stopped.
  const at = (fields) => ({ ...empty, mirror: [{ ...check(0, false).mirror[0], ...fields }] });
  const skipped = rows(at({ skipped: 2, stopped: false }))[2];
  assert.equal(skipped.tone, "flat");
  assert.match(skipped.detail, /^A check skipped 2 messages that changed during the check\. Last check on/);
  assert.doesNotMatch(skipped.detail, /stopped/);
  assert.match(rows(at({ skipped: 1, stopped: false }))[2].detail, /skipped 1 message that/);
  // Two accounts with skipped messages: the count is for both checks together.
  const two = { ...empty, mirror: [{ ...at({ skipped: 2 }).mirror[0] }, { ...at({ skipped: 3 }).mirror[0], account: "b@example.com" }] };
  assert.match(rows(two)[2].detail, /^2 checks skipped 5 messages that changed during the check\. Last checks of 2 accounts/);
  // An error and skipped messages: both show.
  assert.match(rows(at({ skipped: 2, stopped: true }))[2].detail, /^A check stopped before its end\. A check skipped 2 messages/);
  // An error only, or a check that is not complete for no named cause: stopped.
  assert.match(rows(at({ skipped: 0, stopped: true }))[2].detail, /^A check stopped before its end\. Last check/);
  assert.match(rows(at({ skipped: null, stopped: false }))[2].detail, /^A check stopped before its end\. Last check/);
});

test("each request while the person is active sends the local day, and a poll of an idle tab does not", async () => {
  const { get } = await load("/src/api.ts");
  const { localDay, noteInput, ACTIVE_MS } = await load("/src/measures.ts");
  const saved = globalThis.fetch;
  const sent = [];
  globalThis.fetch = async (url, init) => {
    sent.push([url, init?.headers?.["x-iris-day"]]);
    return new Response("{}", { status: 200 });
  };
  try {
    // Invariant: a request sends the day only within ACTIVE_MS of an input of the person.
    noteInput(Date.now() - ACTIVE_MS - 1000);
    await get("notices");
    noteInput();
    await get("status");
    await get("messages/m-1");
    assert.deepEqual(sent, [
      ["/api/notices", undefined],
      ["/api/status", localDay()],
      ["/api/messages/m-1", localDay()],
    ]);
  } finally {
    globalThis.fetch = saved;
  }
});

test("due dates read as words, with a tone for soon and late", async () => {
  const { due } = await load("/src/format.ts");
  const at = (date) => ({ ...item("c-311"), due: { date } });
  const now = new Date(2026, 10, 16, 12);
  assert.deepEqual(due(at("2026-11-17"), now), { text: "due tomorrow", tone: "soon" });
  assert.deepEqual(due(at("2026-11-26"), now), { text: "due in 10 days", tone: "" });
  assert.deepEqual(due(at("2026-11-14"), now), { text: "was due 2 days ago", tone: "late" });
  // A due time earlier today has passed.
  const time = (value) => ({ ...item("c-311"), due: { at: value } });
  assert.deepEqual(due(time(new Date(2026, 10, 16, 9).toISOString()), now), { text: "was due today", tone: "late" });
  assert.deepEqual(due(time(new Date(2026, 10, 16, 18).toISOString()), now), { text: "due today", tone: "soon" });
});

test("a conversation line names a party that is not you", async () => {
  const { other } = await load("/src/format.ts");
  const talk = item("v-88");
  const sam = talk.participants.find((p) => p.kind !== "self");
  assert.deepEqual(other({ ...talk, latest: { ...talk.latest, from: { kind: "self" } } }), sam);
  assert.deepEqual(other(talk), talk.latest.from);
});

test("the client trades the code of the sign-in address for a token, and sends the token", async () => {
  const { get, signIn, download, SIGN_IN_FAILED } = await load("/src/api.ts");
  const saved = globalThis.fetch;
  const calls = [];
  const memory = new Map();
  const store = { getItem: (k) => memory.get(k) ?? null, setItem: (k, v) => memory.set(k, v), removeItem: (k) => memory.delete(k) };
  const loc = { hash: "#code=abc%2B1", pathname: "/", search: "" };
  const urls = [];
  const hist = { replaceState: (_s, _t, url) => urls.push(url) };
  try {
    globalThis.fetch = async (url, init = {}) => {
      calls.push({ url, init });
      if (url === "/api/session") return new Response(JSON.stringify({ token: "t-1" }), { status: 200 });
      return new Response(JSON.stringify({ ok: 1 }), { status: 200 });
    };
    await signIn(loc, hist, store);
    // The code leaves the address bar before the exchange, and the browser never sends it to a server.
    assert.deepEqual(urls, ["/#/"]);
    assert.equal(calls[0].init.method, "POST");
    assert.deepEqual(JSON.parse(calls[0].init.body), { code: "abc+1" });
    assert.equal(memory.get("iris.token"), "t-1");
    await get("status");
    assert.equal(calls[1].init.headers.authorization, "Bearer t-1");
    // A used or wrong code gives 403: say so, and keep no token.
    memory.clear();
    globalThis.fetch = async () => new Response(JSON.stringify({ error: "used" }), { status: 403 });
    await assert.rejects(signIn({ ...loc }, hist, store), { message: SIGN_IN_FAILED });
    assert.equal(memory.size, 0);
    // With no code in the address, nothing is sent.
    calls.length = 0;
    globalThis.fetch = async (url, init) => (calls.push({ url, init }), new Response("{}"));
    await signIn({ hash: "#/brief", pathname: "/", search: "" }, hist, store);
    assert.equal(calls.length, 0);
    // The download of the original sends the token too.
    globalThis.fetch = async () => new Response(JSON.stringify({ token: "t-2" }), { status: 200 });
    await signIn(loc, hist, store);
    globalThis.fetch = async (url, init) => (calls.push({ url, init }), new Response("From: a@example.com\r\n\r\nHi", { status: 200 }));
    const saved_ = [];
    await download("m-55210", (blob, name) => saved_.push([blob, name]));
    assert.equal(calls.at(-1).url, "/api/messages/m-55210/raw");
    assert.equal(calls.at(-1).init.headers.authorization, "Bearer t-2");
    assert.equal(saved_[0][1], "m-55210.eml");
    assert.equal(await saved_[0][0].text(), "From: a@example.com\r\n\r\nHi");
  } finally {
    globalThis.fetch = saved;
  }
});

test("the API client asks for the sign-in address on 401 and gives the API error text", async () => {
  const { get, SIGN_IN } = await load("/src/api.ts");
  const answer = (status, body) => async () => new Response(JSON.stringify(body), { status });
  const saved = globalThis.fetch;
  try {
    globalThis.fetch = answer(401, { error: "no session" });
    await assert.rejects(get("brief"), { message: SIGN_IN });
    globalThis.fetch = answer(400, { error: "unknown status" });
    await assert.rejects(get("items?status=x"), { message: "unknown status" });
    globalThis.fetch = answer(200, { ok: 1 });
    assert.deepEqual(await get("status"), { ok: 1 });
  } finally {
    globalThis.fetch = saved;
  }
});

test("the fixture API answers the endpoints of the local API", () => {
  assert.ok(fx.answer("items?form=record&type=receipt").items.every((i) => i.type === "receipt"));
  assert.equal(fx.answer("items/c-311").id, "c-311");
  assert.equal(fx.answer("messages/m-55210").items[0], "c-311");
  assert.equal(fx.answer("brief/you_owe?limit=50").items.length, 2);
  assert.equal(fx.answer("nothing"), undefined);
});

test("a next page adds only items that the list does not show yet", async () => {
  // Keyset paging can give an item again when its sort key moves between two pages.
  const { addPage } = await load("/src/format.ts");
  const a = item("c-311");
  const b = { ...a, id: "c-2" };
  assert.deepEqual(addPage([a], [a, b]).map((i) => i.id), ["c-311", "c-2"]);
});

test("a sign-in that does not reach the engine, or gets a server error, keeps the code for a reload", async () => {
  const { signIn, SIGN_IN_FAILED, SIGN_IN_RETRY } = await load("/src/api.ts");
  const saved = globalThis.fetch;
  const memory = new Map();
  const store = { getItem: (k) => memory.get(k) ?? null, setItem: (k, v) => memory.set(k, v), removeItem: (k) => memory.delete(k) };
  const hist = { replaceState: () => {} };
  const sent = [];
  try {
    globalThis.fetch = async () => { throw new TypeError("Failed to fetch"); };
    await assert.rejects(signIn({ hash: "#code=c-9", pathname: "/", search: "" }, hist, store));
    // The reload has no code in the address, and sends the kept code.
    globalThis.fetch = async (url, init) => (sent.push(JSON.parse(init.body)), new Response(JSON.stringify({ token: "t-9" })));
    await signIn({ hash: "#/", pathname: "/", search: "" }, hist, store);
    assert.deepEqual(sent, [{ code: "c-9" }]);
    assert.equal(memory.get("iris.token"), "t-9");
    assert.equal(memory.has("iris.code"), false);
    // A refused code is not kept: the engine used or refused it.
    globalThis.fetch = async () => new Response(JSON.stringify({ error: "used" }), { status: 403 });
    await assert.rejects(signIn({ hash: "#code=c-10", pathname: "/", search: "" }, hist, store), { message: SIGN_IN_FAILED });
    assert.equal(memory.has("iris.code"), false);
    // A server error is not a refusal: keep the code, and tell the person to load the page again, not to restart.
    globalThis.fetch = async () => new Response(JSON.stringify({ error: "store" }), { status: 500 });
    await assert.rejects(signIn({ hash: "#code=c-11", pathname: "/", search: "" }, hist, store), { message: SIGN_IN_RETRY });
    assert.equal(memory.get("iris.code"), "c-11");
    assert.doesNotMatch(SIGN_IN_RETRY, /Start iris serve/);
  } finally {
    globalThis.fetch = saved;
  }
});

test("a quick change that gets no whole answer in time is no answer, and a refusal keeps its words", async () => {
  const { LIMIT, quick, UNREACHABLE } = await load("/src/api.ts");
  const saved = globalThis.fetch;
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    // The answer never starts, or it stops after its first part.
    const ends = (init, fail) => init.signal.addEventListener("abort", () => fail(init.signal.reason));
    for (const stall of [
      (_url, init) => new Promise((_done, fail) => ends(init, fail)),
      async (_url, init) => new Response(new ReadableStream({ start: (body) => (body.enqueue(new TextEncoder().encode('{"ch')), ends(init, (e) => body.error(e))) })),
    ]) {
      globalThis.fetch = stall;
      const asked = quick("drafts/d-1/delete", {});
      asked.catch(() => {});
      await new Promise(setImmediate);
      mock.timers.tick(LIMIT);
      await assert.rejects(asked, { message: UNREACHABLE });
    }
    globalThis.fetch = async () => new Response('{"error":"No.","stale":true}', { status: 409 });
    await assert.rejects(quick("drafts/d-1/delete", {}), { message: "No.", status: 409, body: { error: "No.", stale: true } });
    globalThis.fetch = async () => new Response('{"changeset":null}');
    assert.deepEqual(await quick("drafts/d-1/delete", {}), { changeset: null });
  } finally {
    mock.timers.reset();
    globalThis.fetch = saved;
  }
});

// Invariant: the code goes only after a complete answer of the engine.
test("an answer that stops in the middle is no answer, and a sign-in keeps its code for a reload", async () => {
  const { access } = await load("/src/access.svelte.ts");
  const { get, LIMIT, signIn, SIGN_IN_FAILED, UNREACHABLE } = await load("/src/api.ts");
  const saved = globalThis.fetch;
  const memory = new Map([["iris.code", "c-13"]]);
  const store = { getItem: (k) => memory.get(k) ?? null, setItem: (k, v) => memory.set(k, v), removeItem: (k) => memory.delete(k) };
  const again = () => signIn({ hash: "#/", pathname: "/", search: "" }, undefined, store);
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    // The status and the first bytes come, and then nothing. As a browser does, the abort ends the body.
    globalThis.fetch = async (_url, init) =>
      new Response(new ReadableStream({
        start(body) {
          body.enqueue(new TextEncoder().encode('{"tok'));
          init.signal.addEventListener("abort", () => body.error(init.signal.reason));
        },
      }));
    const stalled = again();
    stalled.catch(() => {});
    await new Promise(setImmediate);
    mock.timers.tick(LIMIT);
    await assert.rejects(stalled, { message: UNREACHABLE });
    assert.deepEqual([access.problem, memory.get("iris.code")], [UNREACHABLE, "c-13"]);
    // The connection breaks in the middle.
    const broken = (init) => async () => new Response(new ReadableStream({ start: (body) => body.error(new TypeError("network error")) }), init);
    globalThis.fetch = broken();
    await assert.rejects(again(), { message: UNREACHABLE });
    assert.equal(memory.get("iris.code"), "c-13");
    await assert.rejects(get("brief"), { message: UNREACHABLE });
    // An error that stops in the middle is no answer too. With all of its text, its status counts, also when that is no JSON.
    globalThis.fetch = broken({ status: 500 });
    await assert.rejects(get("brief"), { message: UNREACHABLE });
    assert.equal(access.problem, UNREACHABLE);
    globalThis.fetch = async () => new Response("no JSON", { status: 500 });
    await assert.rejects(get("brief"), { status: 500, message: "The engine answered 500." });
    // The text ends too early, with no error of the connection.
    for (const part of ["", '{"token":', '{"token": "t']) {
      globalThis.fetch = async () => new Response(part);
      await assert.rejects(again(), { message: UNREACHABLE });
      assert.equal(memory.get("iris.code"), "c-13");
      await assert.rejects(get("brief"), { message: UNREACHABLE });
    }
    // The engine used the code before the answer stopped: now it refuses the code, and the code goes.
    globalThis.fetch = async () => new Response("{}", { status: 401 });
    await assert.rejects(again(), { message: SIGN_IN_FAILED });
    assert.equal(memory.has("iris.code"), false);
    globalThis.fetch = async () => new Response(JSON.stringify({ token: "t-13" }));
    await signIn({ hash: "#code=c-14", pathname: "/", search: "" }, undefined, store);
  } finally {
    mock.timers.reset();
    globalThis.fetch = saved;
  }
});

test("a sign-in and a read that never get an answer end after 20 seconds, and the code stays for a reload", async () => {
  const { access } = await load("/src/access.svelte.ts");
  const { get, LIMIT, signIn, UNREACHABLE } = await load("/src/api.ts");
  const saved = globalThis.fetch;
  const memory = new Map();
  const store = { getItem: (k) => memory.get(k) ?? null, setItem: (k, v) => memory.set(k, v), removeItem: (k) => memory.delete(k) };
  const asked = [];
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    globalThis.fetch = (url, init) => (asked.push(url), new Promise((_, no) => init.signal.addEventListener("abort", () => no(init.signal.reason))));
    let ended = false;
    const signs = signIn({ hash: "#code=c-12", pathname: "/", search: "" }, { replaceState: () => {} }, store).finally(() => (ended = true));
    signs.catch(() => {});
    mock.timers.tick(LIMIT - 1);
    await new Promise(setImmediate);
    assert.equal(ended, false);
    mock.timers.tick(1);
    await assert.rejects(signs, { message: UNREACHABLE });
    assert.deepEqual([access.problem, memory.get("iris.code")], [UNREACHABLE, "c-12"]);
    // The next sign-in works, and then a read hangs.
    const hung = globalThis.fetch;
    globalThis.fetch = async () => new Response(JSON.stringify({ token: "t-12" }));
    await signIn({ hash: "#/", pathname: "/", search: "" }, undefined, store);
    assert.equal(access.problem, "");
    globalThis.fetch = hung;
    const read = get("brief");
    read.catch(() => {});
    await new Promise(setImmediate);
    mock.timers.tick(LIMIT);
    await assert.rejects(read, { message: UNREACHABLE });
    assert.deepEqual(asked, ["/api/session", "/api/brief"]);
  } finally {
    mock.timers.reset();
    globalThis.fetch = saved;
  }
});

test("a sign-in address with a bad escape gives the sign-in error, not a crash", async () => {
  const { signIn, SIGN_IN_FAILED } = await load("/src/api.ts");
  const urls = [];
  let result;
  assert.doesNotThrow(() => (result = signIn({ hash: "#code=%", pathname: "/", search: "" }, { replaceState: (_s, _t, u) => urls.push(u) }, undefined)));
  await assert.rejects(result, { message: SIGN_IN_FAILED });
  assert.deepEqual(urls, ["/#/"]);
});

test("one access state holds the sign-in and engine problem of every call, and a good answer clears it", async () => {
  const { get, signIn, SIGN_IN, SIGN_IN_FAILED, UNREACHABLE } = await load("/src/api.ts");
  const { access } = await load("/src/access.svelte.ts");
  const saved = globalThis.fetch;
  const ok = async () => new Response(JSON.stringify({ ok: 1 }));
  try {
    // Start from a good sign-in: an earlier test leaves a refused one.
    globalThis.fetch = async () => new Response(JSON.stringify({ token: "t-0" }));
    await signIn({ hash: "#code=z", pathname: "/", search: "" }, undefined, undefined);
    // A token that the engine does not know (for example after a restart of iris serve).
    globalThis.fetch = async () => new Response(JSON.stringify({ error: "no token" }), { status: 401 });
    await assert.rejects(get("status"), { message: SIGN_IN });
    assert.equal(access.problem, SIGN_IN);
    globalThis.fetch = ok;
    await get("status");
    assert.equal(access.problem, "");
    // The engine does not answer: a poll gets the same state as a first load.
    globalThis.fetch = async () => { throw new TypeError("Failed to fetch"); };
    await assert.rejects(get("brief"), { message: UNREACHABLE });
    assert.equal(access.problem, UNREACHABLE);
    globalThis.fetch = ok;
    await get("brief");
    assert.equal(access.problem, "");
    // A refused code.
    globalThis.fetch = async () => new Response("{}", { status: 403 });
    await assert.rejects(signIn({ hash: "#code=x", pathname: "/", search: "" }, undefined, undefined), { message: SIGN_IN_FAILED });
    assert.equal(access.problem, SIGN_IN_FAILED);
    // A bad escape.
    access.problem = "";
    await assert.rejects(signIn({ hash: "#code=%", pathname: "/", search: "" }, undefined, undefined));
    assert.equal(access.problem, SIGN_IN_FAILED);
    // A good code clears the problem.
    globalThis.fetch = async () => new Response(JSON.stringify({ token: "t-3" }));
    await signIn({ hash: "#code=y", pathname: "/", search: "" }, undefined, undefined);
    assert.equal(access.problem, "");
  } finally {
    globalThis.fetch = saved;
    access.problem = "";
  }
});

test("a sign-in address opened in a tab that shows Iris already signs in, then loads the page again", async () => {
  // A paste of the address in the same tab changes only the hash, so the page does not load again by itself.
  const { followSignIn } = await load("/src/api.ts");
  const saved = globalThis.fetch;
  let reloads = 0;
  const hist = { replaceState: () => {} };
  try {
    globalThis.fetch = async () => new Response(JSON.stringify({ token: "t-5" }));
    assert.equal(await followSignIn({ hash: "#code=k", pathname: "/", search: "" }, hist, undefined, () => reloads++), true);
    assert.equal(reloads, 1);
    // A refused code does not load the page again: the access state shows the reason.
    globalThis.fetch = async () => new Response("{}", { status: 403 });
    assert.equal(await followSignIn({ hash: "#code=k", pathname: "/", search: "" }, hist, undefined, () => reloads++), false);
    // No engine: no reload, so the page does not load again and again.
    globalThis.fetch = async () => { throw new TypeError("Failed to fetch"); };
    assert.equal(await followSignIn({ hash: "#code=k", pathname: "/", search: "" }, hist, undefined, () => reloads++), false);
    // Another hash is not a sign-in.
    assert.equal(await followSignIn({ hash: "#/brief", pathname: "/", search: "" }, hist, undefined, () => reloads++), false);
    assert.equal(reloads, 1);
  } finally {
    globalThis.fetch = saved;
  }
});

test("an account that Iris removes is no first copy, and a refused sign-in stops the copy", async () => {
  const going = { ...fx.status.accounts[0], address: "b@example.com", mirror_ready_at: null, state: "removing" };
  const { copying, unfinished } = await load("/src/format.ts");
  assert.deepEqual([copying({ accounts: [going] }), unfinished({ accounts: [going] })], [[], []]);
  // Spec 1 section 4.7: a refused sign-in stops the sync of the account.
  assert.deepEqual(copying({ accounts: [{ ...going, state: "needs_sign_in" }] }), []);
});

test("a record field shows a party as a person, also in a list and with no name", async () => {
  const { field } = await load("/src/format.ts");
  const sender = { kind: "sender", sender: "p-3", address: "x@example.com" };
  assert.equal(field(sender), "x@example.com");
  assert.equal(field([{ kind: "self" }, sender, { kind: "sender", name: "Acme Legal", address: "legal@acme.example" }]), "You, x@example.com, Acme Legal");
  assert.equal(field({ value: 12.5, currency: "USD" }), "12.5 USD");
});

test("an old 401 that ends after a new sign-in keeps the new token", async () => {
  const { get, signIn } = await load("/src/api.ts");
  const saved = globalThis.fetch;
  const sent = [];
  let answerOld;
  try {
    globalThis.fetch = async () => new Response(JSON.stringify({ token: "old" }));
    await signIn({ hash: "#code=a", pathname: "/", search: "" }, undefined, undefined);
    globalThis.fetch = (url, init) => new Promise((resolve) => (answerOld = () => resolve(new Response("{}", { status: 401 }))));
    const old = get("status").catch(() => {});
    await new Promise((r) => setTimeout(r, 0));
    globalThis.fetch = async () => new Response(JSON.stringify({ token: "new" }));
    await signIn({ hash: "#code=b", pathname: "/", search: "" }, undefined, undefined);
    answerOld();
    await old;
    globalThis.fetch = async (url, init) => (sent.push(init.headers.authorization), new Response(JSON.stringify({ accounts: [] })));
    await get("status");
    assert.deepEqual(sent, ["Bearer new"]);
  } finally {
    globalThis.fetch = saved;
  }
});

test("a download of an original that Iris has not copied yet says so", async () => {
  const { download, NOT_COPIED } = await load("/src/api.ts");
  const saved = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response(JSON.stringify({ error: "not found" }), { status: 404 });
    await assert.rejects(download("m-7", () => {}), { message: NOT_COPIED });
  } finally {
    globalThis.fetch = saved;
  }
});

test("the brief loads each page of Signals when the API cuts the section, so a live code is not lost", async () => {
  const { loadBrief } = await load("/src/api.ts");
  const saved = globalThis.fetch;
  const code = item("s-901");
  const others = Array.from({ length: 2 }, (_, n) => ({ ...code, id: `s-${n}`, code: undefined }));
  const asked = [];
  try {
    globalThis.fetch = async (url) => {
      asked.push(url);
      if (url === "/api/brief") return new Response(JSON.stringify({ ...fx.brief, signals: { count: 3, items: [others[0]], mailed: { "s-0": "A" } } }));
      if (url === "/api/brief/signals?limit=200") return new Response(JSON.stringify({ count: 3, items: [others[0], others[1]], mailed: { "s-0": "A", "s-1": "B" }, next: "c1" }));
      if (url === "/api/brief/signals?limit=200&after=c1") return new Response(JSON.stringify({ count: 3, items: [code], mailed: { "s-901": "C" }, next: null }));
      return new Response("{}", { status: 404 });
    };
    const brief = await loadBrief();
    assert.deepEqual(brief.signals.items.map((i) => i.id), ["s-0", "s-1", "s-901"]);
    assert.deepEqual(brief.signals.mailed, { "s-0": "A", "s-1": "B", "s-901": "C" });
    // A complete section needs no more calls.
    asked.length = 0;
    globalThis.fetch = async (url) => (asked.push(url), new Response(JSON.stringify(fx.brief)));
    await loadBrief();
    assert.deepEqual(asked, ["/api/brief"]);
  } finally {
    globalThis.fetch = saved;
  }
});
