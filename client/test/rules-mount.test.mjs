// The suggestions of the Rules screen in a DOM (R5-01): Add and Dismiss send their POST, and the answer replaces the view.
import { test } from "node:test";
import assert from "node:assert/strict";
import { load, mount, until } from "./mount.mjs";

const fx = await load("/dev/fixtures.ts");
const same = { ...fx.policy, file: { state: "same" } };
const text = (el) => el.textContent.replace(/\s+/g, " ");

function serve(answer) {
  const asked = [];
  globalThis.fetch = async (url, init) => {
    asked.push([String(url), init?.body ? JSON.parse(init.body) : null]);
    const [status, body] = answer(String(url));
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  };
  return asked;
}

const button = (view, label, n = 0) => [...view.target.querySelectorAll(".proposal button")].filter((b) => b.textContent.trim() === label)[n];

test("Add the rule sends the version and the proposal ID, and the new policy has no suggestion", async () => {
  const added = { ...same, version: 4, proposals: same.proposals.slice(1), rules: [...same.rules, { ...same.proposals[0].rule, line: 40 }] };
  const asked = serve(() => [200, added]);
  const view = await mount("/src/views/Rules.svelte", { policy: same, every: 0 });
  try {
    assert.equal(view.target.querySelectorAll(".proposal").length, 3);
    button(view, "Add the rule").click();
    await until(() => view.target.querySelectorAll(".proposal").length === 2);
    assert.deepEqual(asked, [["/api/policy/accept", { version: 3, id: 1 }]]);
    assert.match(text(view.target), /Archive mail from deals@acme\.example .*Rule 10 · line 40 · Iris proposed it/);
  } finally {
    view.destroy();
  }
});

test("Dismiss sends the proposal ID, and a 409 shows the error and loads the policy again", async () => {
  const asked = serve((url) => (url.endsWith("dismiss") ? [409, { error: "The proposal is not open any more." }] : [200, { ...same, proposals: [] }]));
  const view = await mount("/src/views/Rules.svelte", { policy: same, every: 0 });
  try {
    button(view, "Dismiss", 1).click();
    await until(() => view.target.querySelector('[role="alert"]'));
    assert.match(text(view.target), /The proposal is not open any more\./);
    assert.deepEqual(asked[0], ["/api/policy/dismiss", { id: 2 }]);
    assert.equal(asked[1][0], "/api/policy");
    assert.equal(view.target.querySelectorAll(".proposal").length, 0);
  } finally {
    view.destroy();
  }
});

test("a discard names the file that the view shows", async () => {
  for (const [file, name, seen] of [[fx.policy.file, "Discard", fx.policy.file.sha256], [{ state: "invalid", error: { line: 1, message: "x" }, sha256: "2" }, "Discard the file", "2"], [{ state: "missing" }, "Put the file back", "missing"]]) {
    const asked = serve(() => [200, { ...same, saved: null }]);
    const view = await mount("/src/views/Rules.svelte", { policy: { ...same, file } });
    try {
      [...view.target.querySelectorAll(".notice button")].find((b) => b.textContent.trim() === name).click();
      await until(() => asked.length);
      assert.deepEqual(asked[0], ["/api/policy/discard", { seen }]);
    } finally {
      view.destroy();
    }
  }
});

test("a poll that blocks the screen closes the open mode choice and the open remove question (#148)", async () => {
  const blocked = { ...fx.policy };
  let block = false;
  serve(() => [200, block ? blocked : same]);
  const view = await mount("/src/views/Rules.svelte", { policy: same, every: 20 });
  try {
    const radio = [...view.target.querySelectorAll("input[name=mode]")].find((r) => r.value !== same.mode);
    radio.click();
    view.target.querySelector("button.remove").click();
    view.flushSync();
    const open = () => [...view.target.querySelectorAll("button")].filter((b) => /^Use .* mode$/.test(b.textContent.trim()) || (b.classList.contains("danger") && b.textContent.trim() === "Remove"));
    assert.equal(open().length, 2, "the mode choice and the remove question are open");
    block = true;
    await until(() => /Confirm or discard the change of your file first|Confirm the change/.test(text(view.target)));
    view.flushSync();
    assert.equal(open().length, 0, "no open button can send a change while the screen is blocked");
    assert.ok([...view.target.querySelectorAll("input[name=mode]")].find((r) => r.value === same.mode).checked);
  } finally {
    view.destroy();
  }
});
