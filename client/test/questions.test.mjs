// The questions of the jobs (card R5-05): their order, and the preview server.
import { test } from "node:test";
import assert from "node:assert/strict";
import { load, mount } from "./mount.mjs";

const fx = await load("/dev/fixtures.ts");
const text = (el) => el.textContent.replace(/\s+/g, " ");
// A copy from the start: a test of the fixture answer changes the fixture job.
const asking = JSON.stringify(fx.jobs["j-14"]);
const job = () => JSON.parse(asking);

// Answer each request with `answer(path, body)`: [status, body].
function serve(answer) {
  const asked = [];
  globalThis.fetch = async (url, init) => {
    const path = String(url).replace(/^\/api\//, "");
    const body = init?.body ? JSON.parse(init.body) : undefined;
    asked.push([init?.method ?? "GET", path, body]);
    const [status, out] = await answer(path, body);
    return new Response(JSON.stringify(out), { status, headers: { "content-type": "application/json" } });
  };
  return asked;
}

async function type(view, value) {
  const field = view.target.querySelector("textarea");
  field.value = value;
  field.dispatchEvent(new Event("input", { bubbles: true }));
  view.flushSync();
}

test("the questions come newest question first, not newest job first", async () => {
  const { loadQuestions } = await load("/src/jobs.ts");
  const old = { ...job(), id: "j-3", updated: "2026-11-17T09:00:00.000Z", question: "Asked today?" };
  const young = { ...job(), id: "j-30", updated: "2026-11-16T09:00:00.000Z", question: "Asked yesterday?" };
  // The API pages by job ID, newest job first.
  serve(() => [200, { jobs: [young, old], next: null }]);
  assert.deepEqual((await loadQuestions()).map((j) => j.id), ["j-3", "j-30"]);
});

test("the newest question can be on a later page", async () => {
  const { loadQuestions } = await load("/src/jobs.ts");
  const at = (h) => `2026-11-17T${String(h).padStart(2, "0")}:00:00.000Z`;
  const first = Array.from({ length: 200 }, (_, k) => ({ ...job(), id: `j-${1000 - k}`, updated: at(1) }));
  const late = { ...job(), id: "j-2", updated: at(9), question: "Asked last?" };
  const asked = serve((path) => [200, path.includes("after=") ? { jobs: [late], next: null } : { jobs: first, next: "j-801" }]);
  const list = await loadQuestions();
  assert.equal(list.length, 201);
  assert.equal(list[0].id, "j-2");
  assert.deepEqual(asked.map(([, p]) => p), ["jobs?state=needs_you&limit=200", "jobs?state=needs_you&limit=200&after=j-801"]);
});

test("the preview keeps an answer as the person wrote it", () => {
  const given = "  card: blue\n  limit: 2400\n";
  const seen = { question: job().question, updated: job().updated };
  // An answer to an older question of the job: the same text at another time.
  assert.equal(fx.answerJob("j-14", { answer: given, ...seen, updated: "2000-01-01T00:00:00.000Z" })[0], 409);
  const [code, doc] = fx.answerJob("j-14", { answer: given, ...seen });
  assert.equal(code, 200);
  assert.equal(doc.job.events.at(-1).answer, given);
  assert.equal(fx.answerJob("j-14", { answer: "again", ...seen })[0], 409);
  assert.equal(fx.answerJob("j-15", { answer: "  " })[0], 400);
});
