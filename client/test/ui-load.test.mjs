// What a view reads from the engine (client/src/ui/load.svelte.ts): one queue for each thing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { load, until } from "./mount.mjs";

const { Live } = await load("/src/ui/load.svelte.ts");
const { words, began, drop } = await load("/src/ui/words.svelte.ts");
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("a late answer never puts back an older state", async () => {
  // Property: an engine with a count. Each request takes another time, and can fail after its commit.
  let seed = 3;
  const any = (n) => (seed = (seed * 48271) % 2147483647) % n;
  for (let round = 0; round < 40; round++) {
    let count = 0;
    const read = async () => {
      await wait(any(3));
      const at = { count };
      await wait(any(3));
      if (any(9) === 0) throw new Error("The engine answered 500.");
      return at;
    };
    const thing = new Live("count", read);
    let last = -1;
    const look = () => {
      const now = thing.data?.count ?? -1;
      assert.ok(now >= last, `${last}, then ${now}`);
      last = now;
    };
    const all = [];
    for (let i = 0; i < 12; i++) {
      const kind = any(4);
      if (kind === 0) thing.tick();
      else if (kind === 1) all.push(thing.again().then(look));
      else
        all.push(
          thing.write(async () => {
            await wait(any(3));
            count++;
            if (any(5) === 0) throw new Error("No answer.");
            return kind === 2 ? { count } : undefined;
          }).then(look, look),
        );
      if (any(3) === 0) await wait(1);
      look();
    }
    await Promise.all(all);
    // The last read can fail. The next one shows the state of the engine.
    for (let i = 0; i < 9 && thing.data?.count !== count; i++) await thing.again();
    assert.equal(thing.data?.count ?? 0, count);
  }
});

test("a read by the clock waits for nobody, and a failed read keeps the last answer", async () => {
  let answers = 0;
  let fails = false;
  const thing = new Live("x", async () => {
    await wait(5);
    if (fails) throw Object.assign(new Error("The engine answered 404."), { status: 404 });
    return { n: ++answers };
  });
  assert.equal(thing.ready, false);
  const first = thing.again();
  thing.tick();
  thing.tick();
  await first;
  assert.deepEqual([thing.ready, answers, thing.data], [true, 1, { n: 1 }]);
  fails = true;
  await thing.again();
  assert.deepEqual([thing.data, thing.error, thing.status], [{ n: 1 }, "The engine answered 404.", 404]);
  fails = false;
  await thing.again();
  assert.deepEqual([thing.data, thing.error, thing.status], [{ n: 2 }, "", 0]);
});

test("a failed change reads the state of the engine, then says that it failed", async () => {
  let state = "open";
  const thing = new Live("y", async () => state);
  await thing.again();
  // The engine has the change, and its answer got lost.
  await assert.rejects(thing.write(async () => {
    state = "done";
    throw new Error("No answer.");
  }), /No answer/);
  assert.equal(thing.data, "done");
});

test("a change that waits starts from what the change before it left, also when an answer got lost", async () => {
  let version = 1;
  const thing = new Live("v", async () => (await wait(2), { version }));
  await thing.again();
  const step = (ends) => thing.write(async () => {
    if (thing.data.version !== version) throw Object.assign(new Error("The version is old."), { status: 409 });
    version++;
    if (ends === "lost") throw new TypeError("Failed to fetch");
    return ends === "state" ? { version } : undefined;
  }).catch(() => {});
  // All of them are asked at once, in each order of the three ends.
  await Promise.all(["lost", "none", "lost", "state", "lost", "lost", "none", "state", "none"].map(step));
  assert.equal(version, 10);
  assert.deepEqual(thing.data, { version: 10 });
});

test("no sure answer to a change: the read after it says if the engine has it. A 4xx is a sure no", async () => {
  const status = (n) => () => { throw Object.assign(new Error("No."), { status: n }); };
  const ends = { "no answer": () => { throw new TypeError("Failed to fetch"); }, 500: status(500), 503: status(503), cut: () => null };
  for (const [name, end] of Object.entries({ ...ends, 409: status(409) }))
    for (const [has, reads] of [[true, true], [false, true], [true, false]]) {
      let state = "old";
      let fails = false;
      const thing = new Live(name, async () => (fails ? status(500)() : state));
      await thing.again();
      const change = thing.write(async () => {
        if (has) state = "new";
        fails = !reads;
        return end();
      }, (now) => now === "new");
      if (has && reads && name !== "409") await change;
      else await assert.rejects(change, undefined, `${name} ${has} ${reads}`);
    }
});

test("each answer with the state of now ends an old failure, also the answer to a change", async () => {
  let fails = true;
  const thing = new Live("z", async () => {
    if (fails) throw Object.assign(new Error("The engine answered 500."), { status: 500 });
    return "read";
  });
  await thing.again();
  assert.deepEqual([thing.data, thing.error, thing.status], [undefined, "The engine answered 500.", 500]);
  await thing.write(async () => "changed");
  assert.deepEqual([thing.data, thing.error, thing.status, thing.ready], ["changed", "", 0, true]);
  // An answer that nobody can read (null) is a failure, for a change and for a read. The thing stays as it was.
  await assert.rejects(thing.write(async () => null), /cannot read/);
  assert.equal(thing.data, "changed");
  fails = false;
  await assert.rejects(thing.write(async () => null), /cannot read/);
  assert.equal(thing.data, "read");
  const cut = new Live("cut", async () => null);
  await cut.again();
  assert.deepEqual([cut.data, cut.ready], [undefined, true]);
  assert.match(cut.error, /cannot read/);
});

test("the words of the person stay with their thing", async () => {
  const field = words("c-4");
  assert.deepEqual([field.text, began("c-4")], ["", false]);
  field.text = "Hi Dana";
  assert.deepEqual([words("c-4").text, began("c-4"), words("c-5").text], ["Hi Dana", true, ""]);
  field.text = "  ";
  assert.equal(began("c-4"), false);
  drop("c-4");
  assert.equal(words("c-4").text, "");
});
