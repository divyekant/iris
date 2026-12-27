// The text of a mail as blocks (client/src/ui/mail.ts). The text comes from outside.
import { test } from "node:test";
import assert from "node:assert/strict";
import { load, render } from "./render.mjs";

const { blocks, door, page, plain, sender, site } = await load("/src/ui/mail.ts");
const flat = (list) => list.map((b) => `${b.kind}: ${b.parts.map((p) => (p.said ? `«${p.text}»` : p.href ? `<${p.text}|${p.href}>` : p.text)).join("")}`);

test("paragraphs, lists, titles and quotes", () => {
  assert.deepEqual(flat(blocks("Hi Dana,\n\nversion 3 is attached.\nThanks,\nSam\n\n## Dates\n- Monday\n* Tuesday\n  at 9\n2. Friday\n\n> old words\n> more\n\n---\nBye")), [
    "text: Hi Dana,", "text: version 3 is attached.\nThanks,\nSam", "head: Dates", "item: Monday", "item: Tuesday\nat 9", "item: 2. Friday", "quote: old words\nmore", "text: Bye",
  ]);
  assert.deepEqual(blocks(""), []);
});

test("the sentence that matters has a mark, also over a line end and with other spaces", () => {
  assert.deepEqual(flat(blocks("Hi. Please read\nsection 4 by Friday. Thanks.", ["Please read section 4 by Friday."])), ["text: Hi. «Please read»\n«section 4 by Friday.» Thanks."]);
  assert.deepEqual(flat(blocks("Costs $5 (net) [a]", ["$5 (net) [a]"])), ["text: Costs «$5 (net) [a]»"]);
  // The engine accepts a quote with other capitals, marks and spaces than the mail has (`fold` in iris-understand).
  for (const [text, quote, want] of [
    ["Please Sign the form. Bye", "please sign the form.", "«Please Sign the form.» Bye"],
    ["He said \u201cyes\u201d \u2013 it\u2019s done\u2026 Bye", "\"yes\" - it's done...", "He said «\u201cyes\u201d \u2013 it\u2019s done\u2026» Bye"],
    ["Meet at the cafe\u0301 now", "the caf\u00e9", "Meet at «the cafe\u0301» now"],
    ["So im\u00adpor\u200btant, yes", "important", "So «im\u00adpor\u200btant», yes"],
    ["Ο ΔΡΟΜΟΣ ΕΔΩ", "ο δρόμος".normalize("NFD").replace(/\p{M}/gu, ""), "«Ο ΔΡΟΜΟΣ» ΕΔΩ"],
    ["İzmir and \u{1f642} Bonn", "\u{1f642} bonn", "İzmir and «\u{1f642} Bonn»"],
    ["One\u0085two\u00a0three", "one two three", "«One\u0085two\u00a0three»"],
  ]) assert.deepEqual(flat(blocks(text, [quote])), [`text: ${want}`], quote);
  // A quote marks words that the person sees, not the address behind the words of a link.
  assert.deepEqual(flat(blocks("[Open](https://files.example/review) Please review this. [x](https://a.example/review)", ["review"])), ["text: <Open|https://files.example/review> Please «review» this. <x|https://a.example/review>"]);
  assert.deepEqual(flat(blocks("[Open](https://files.example/review)", ["review"])), ["text: <Open|https://files.example/review>"]);
  assert.deepEqual(blocks("[Review it](https://files.example/review)", ["review"])[0].parts[0].said, true);
  assert.deepEqual(blocks("See https://files.example/review now", ["files.example/review"])[0].parts[1].said, true);
  // A quote that is not in the text marks nothing.
  assert.deepEqual(flat(blocks("Hello", ["not here", "  ", ""])), ["text: Hello"]);
  // A quote that holds a link marks the link.
  assert.deepEqual(blocks("See [the plan](https://a.example/x) now", ["See [the plan](https://a.example/x)"])[0].parts, [
    { text: "See ", said: true }, { text: "the plan", href: "https://a.example/x", host: "a.example", said: true }, { text: " now" },
  ]);
});

test("a link opens only a web page, and says its real site", () => {
  for (const [text, want] of [
    ["[Open](https://www.shop.example/a?b=1)", [{ text: "Open", href: "https://www.shop.example/a?b=1", host: "shop.example" }]],
    ["Go to https://a.example/b/. Now", [{ text: "Go to " }, { text: "a.example/b", href: "https://a.example/b/", host: "a.example" }, { text: ". Now" }]],
    ["https://wiki.example/Function_(maths)", [{ text: "wiki.example/Function_(maths)", href: "https://wiki.example/Function_(maths)", host: "wiki.example" }]],
    ["(see https://wiki.example/A_(b)_c.)", [{ text: "(see " }, { text: "wiki.example/A_(b)_c", href: "https://wiki.example/A_(b)_c", host: "wiki.example" }, { text: ".)" }]],
    ["HTTPS://A.example/Path", [{ text: "A.example/Path", href: "https://a.example/Path", host: "a.example" }]],
    ["https://en.example/Foo_(bar_(baz)). Yes", [{ text: "en.example/Foo_(bar_(baz))", href: "https://en.example/Foo_(bar_(baz))", host: "en.example" }, { text: ". Yes" }]],
    ["[a](https://en.example/Foo_(bar_(baz)))", [{ text: "a", href: "https://en.example/Foo_(bar_(baz))", host: "en.example" }]],
    ["https://a.example/x{y}", [{ text: "a.example/x", href: "https://a.example/x", host: "a.example" }, { text: "{y}" }]],
    ["(https://a.example/x)", [{ text: "(" }, { text: "a.example/x", href: "https://a.example/x", host: "a.example" }, { text: ")" }]],
    ["[Bank](https://bank.example@evil.example/x)", [{ text: "Bank", href: "https://bank.example@evil.example/x", host: "evil.example" }]],
    ["[Bank](https://xn--bnk-6na.example/)", [{ text: "Bank", href: "https://xn--bnk-6na.example/", host: "xn--bnk-6na.example" }]],
    // The browser would open these on the site of Iris. They open the site that Iris shows.
    ["[Plan](http:evil.example/path)", [{ text: "Plan", href: "http://evil.example/path", host: "evil.example" }]],
    ["[Plan](https:\\\\evil.example\\path)", [{ text: "Plan", href: "https://evil.example/path", host: "evil.example" }]],
    ["[x](javascript:alert)", [{ text: "x (javascript:alert)" }]],
    ["[x](data:text/html,1)", [{ text: "x (data:text/html,1)" }]],
    ["[Write to us](mailto:help@a.example)", [{ text: "Write to us (help@a.example)" }]],
    ["[help@a.example](mailto:help@a.example)", [{ text: "help@a.example" }]],
    ["https://[bad", [{ text: "https://[bad" }]],
  ]) assert.deepEqual(blocks(text)[0].parts, want, text);
  assert.equal(page("ftp://a.example"), null);
  assert.equal(page("//a.example"), null);
  assert.equal(door(blocks("[See the plan](https://a.example)")[0]).host, "a.example");
  assert.equal(door(blocks("Now [see the plan](https://a.example)")[0]), null);
});

test("the words of a link cannot hide its real site", () => {
  for (const [text, want] of [
    ["[Open the plan](https://files.example/plan)", "files.example"],
    ["[bank.example](https://evil.example)", "evil.example"],
    ["[evil.example.bank.example](https://evil.example)", "evil.example"],
    ["https://bank.example@evil.example/x", "evil.example"],
    ["[evil.example](https://evil.example/x)", ""],
    ["https://www.files.example/plan", ""],
  ]) assert.equal(site(blocks(text)[0].parts[0]), want, text);
  assert.equal(site({ text: "words" }), "");
});

test("a dangerous mail has no address to open, and its name is its address", () => {
  const text = "Your account is closed.\n\n[Sign in](https://evil.example/x)\n\nhttps://evil.example/y";
  const got = blocks(text, ["Your account is closed."], true);
  assert.deepEqual(got.flatMap((b) => b.parts), [{ text: "Your account is closed." }, { text: "Sign in", host: "evil.example" }, { text: "evil.example/y", host: "evil.example" }]);
  assert.deepEqual(got.map(door), [null, null, null]);
  const bank = { name: "Example Bank", address: "help@evil.example" };
  assert.deepEqual(sender(bank, false, true), { name: "help@evil.example", note: "Calls itself “Example Bank”", face: { text: "H" } });
  assert.deepEqual(sender(bank), { name: "Example Bank", note: "help@evil.example", face: { text: "EB" } });
  assert.deepEqual(sender({ address: "help@evil.example" }), { name: "help@evil.example", note: "", face: { text: "H" } });
  assert.equal(sender({}, false, true).name, "Unknown sender");
  // The face of a thing: with no name to trust, the letter of the site.
  assert.deepEqual([sender(bank, false, false, true), sender(bank, false, true, true), sender({ address: "no-reply@shop.example" }, false, false, true)].map((x) => x.face), ["EB", "E", "S"].map((text) => ({ text, square: true })));
  assert.equal(plain("# Hi\n\n[Sign in](https://evil.example/x) now"), "Hi Sign in now");
});

test("a company with no name has the letter of its site: in the row of a change, at an open mail and at an older one", async () => {
  const from = { name: null, address: "no-reply@shop.example" };
  assert.deepEqual((await load("/src/ui/did.ts")).mailRow({ id: "m-1", gone: false, received: null, from, subject: "Hi", sender_kind: "service", state: "changed" }).face, { text: "S", square: true });
  for (const part of ["Mail", "Old"]) {
    const letters = async (square) => /class="face[^>]*>\s*(?:<!--.*?-->)*([^<]*)/.exec(await render(`/src/ui/parts/${part}.svelte`, { from, text: "Hello", square, act: () => {} }))?.[1];
    assert.deepEqual([await letters(true), await letters(false)], ["S", "NR"], part);
  }
});

test("no word of a mail gets lost, and no address opens that is not a web page", () => {
  // Property: for random texts from the pieces that the rules read, the letters stay in their order.
  const pieces = ["[", "](", ")", "(", "<", ">", "> ", "- ", "* ", "# ", "1. ", "\n", "\n\n", " ", "word", "Ünï", "🙂", "https://a.example/x", "http://", "[go](https://b.example/y)", "[go](http:c.example/y)", "[no](javascript:z)", "[to](mailto:q@c.example)", "---", "***", ".", ",", "\t", "\u0000", "`", "|", "$&", "\\"];
  let seed = 5;
  const any = () => pieces[(seed = (seed * 48271) % 2147483647) % pieces.length];
  const letters = (s) => s.replace(/https?:\/{0,2}(www\.)?/g, "").replace(/mailto:/g, "").replace(/[^\p{L}]/gu, "");
  for (let i = 0; i < 4000; i++) {
    const text = Array.from({ length: 1 + (i % 24) }, any).join("");
    const quote = text.slice(i % 5, (i % 5) + (i % 13));
    const got = blocks(text, [quote]);
    for (const p of got.flatMap((b) => b.parts)) if (p.href) {
      assert.match(p.href, /^https?:\/\/[^\s]+$/);
      assert.equal(new URL(p.href, "http://127.0.0.1:4747/").host, p.host, "the browser opens the site that Iris shows");
    }
    // The address behind words is only in `href`, and a long address alone shows its start.
    const shown = got.flatMap((b) => b.parts.map((p) => (p.href && p.text.endsWith("…") ? decodeURI(p.href) : p.text))).join("");
    const want = text.replace(/\[([^[\]\n]{1,300})\]\((https?:[^()\s<>]+)\)/g, "$1");
    assert.equal(letters(shown), letters(want), JSON.stringify(text));
  }
});

test("a link opens the complete address of the mail, also a very long one", () => {
  const long = `https://bank.example/${"p".repeat(2050)}?a=(b)&${"q".repeat(9000)}`;
  for (const text of [`[Open](${long})`, `Go to ${long}. Now`, `(${long})`, `[${"w".repeat(400)}](${long})`]) {
    assert.deepEqual(blocks(text).flatMap((b) => b.parts.flatMap((p) => p.href ?? [])), [long], text.slice(0, 20));
  }
  // Property: what stands after an address in the mail cannot be a part of it.
  let seed = 11;
  const any = (list) => list[(seed = (seed * 48271) % 2147483647) % list.length];
  for (let i = 0; i < 3000; i++) {
    const address = `https://a.example/${Array.from({ length: i % 9 }, () => any(["x", "y/", "%20", "(z)", "(a(b)c)", "?q=", "&", "long".repeat(700), "-", "."])).join("")}e`;
    const text = any([`[go](${address})`, `(${address})`, `${address}, or`, `"${address}"`, `<${address}>`, `${address}\nnext`]);
    assert.deepEqual(blocks(text).flatMap((b) => b.parts.flatMap((p) => p.href ?? [])), [new URL(address).href], text.slice(0, 200));
  }
});

test("a hostile text takes no long time", () => {
  for (const piece of ["[", "[a](", "(", "> ", "- ", "https://", "[a](x(", "# ", " ", "*", "a ", "[a](b(c)", "https://a(b)", "https://a(", "e\u0301", "\u0301", "\u2026"]) {
    const text = piece.repeat(Math.ceil(32000 / piece.length));
    const start = performance.now();
    blocks(text, [text.slice(0, 2000), `${"a ".repeat(300)}b`]);
    const ms = performance.now() - start;
    assert.ok(ms < 500, `${JSON.stringify(piece)}: ${ms.toFixed(0)} ms`);
  }
});
