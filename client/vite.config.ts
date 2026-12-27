import { defineConfig } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { act, answer, answerJob, answerSender, jobPost, laterGet, laterPost, laterDone, askAnswer, replyDraft, decide, noticePost, undoPost, outboxPost, draftPost, zonePost, policyPost, raw, startJob, stopPost, watchPost, withdraw, writePost, writeStop, file, undoDecision, modelPost } from "./dev/fixtures.ts";
import { skipBundle, unskipBundle } from "./dev/fixtures.ts";
import { areMails, bodyOf, isTakes } from "./dev/later.ts";
import { releasePost } from "./dev/mails.ts";
import { reopenChange } from "./dev/fixtures.ts";
import { topicPost } from "./dev/topics.ts";
import { engineProxy } from "./dev/proxy.ts";

// `pnpm dev` sends /api to an engine on 127.0.0.1:4800 (`iris serve`).
// `pnpm dev --mode fixtures` answers /api from the schema examples, with no engine.
export default defineConfig(({ mode }) => {
  const fixtures = mode === "fixtures";
  return {
  plugins: [
    svelte(),
    fixtures && {
      name: "iris-fixtures",
      configureServer(server) {
        server.middlewares.use("/api/", (req, res) => {
          const url = (req as { url?: string }).url ?? "";
          const original = url.match(/^\/messages\/([^/?]+)\/raw$/);
          const source = original && raw(decodeURIComponent(original[1]));
          if (source) {
            res.setHeader("content-type", "message/rfc822");
            res.setHeader("content-disposition", `attachment; filename="${original[1]}.eml"`);
            res.end(source);
            return;
          }
          const found = file(url);
          if (found) {
            const good = found.status === 200;
            res.statusCode = found.status;
            res.setHeader("content-type", good ? "application/octet-stream" : "application/json");
            if (good) res.setHeader("content-disposition", `attachment; filename="${found.name}"`);
            res.end(good ? found.text : JSON.stringify({ error: found.error }));
            return;
          }
          if (url === "/ask" && req.method === "POST") {
            let text = "";
            req.on("data", (part: Buffer) => (text += part));
            req.on("end", () => {
              res.setHeader("content-type", "application/json");
              let question: unknown;
              try {
                question = JSON.parse(text)?.question;
              } catch {
                question = undefined;
              }
              // As the engine: a question of 0 or more than 500 characters (code points, after trim) is a 400.
              const size = typeof question === "string" ? [...question.trim()].length : 0;
              if (typeof question !== "string" || size < 1 || size > 500) {
                res.statusCode = 400;
                res.end(JSON.stringify({ error: "A question has 1 to 500 characters." }));
                return;
              }
              // A pause, so the wait of the view shows.
              setTimeout(() => res.end(JSON.stringify(askAnswer(question))), 900);
            });
            return;
          }
          // A draft in your voice (R3-04 intent path), after a pause, as the engine.
          if (url === "/threads/t-8841/draft" && req.method === "POST") {
            res.setHeader("content-type", "application/json");
            setTimeout(() => res.end(JSON.stringify(replyDraft)), 900);
            return;
          }
          // The bytes of a file: the engine keeps them, and the dev server only counts them.
          if (url === "/attachments" && req.method === "POST") {
            let size = 0;
            req.on("data", (part: Buffer) => (size += part.length));
            req.on("end", () => {
              res.statusCode = 201;
              res.setHeader("content-type", "application/json");
              res.end(JSON.stringify({ sha256: String(size).padStart(64, "0"), size }));
            });
            return;
          }
          const halt = req.method === "POST" ? writeStop(url) : undefined;
          if (halt) {
            res.statusCode = halt[0];
            res.setHeader("content-type", "application/json");
            res.end(JSON.stringify(halt[1]));
            return;
          }
          if (url === "/write" && req.method === "POST") {
            let text = "";
            req.on("data", (part: Buffer) => (text += part));
            req.on("end", () => {
              const [code, out] = writePost(JSON.parse(text || "{}"));
              res.statusCode = code;
              res.setHeader("content-type", "application/json");
              res.end(JSON.stringify(out));
            });
            return;
          }
          const undo = url.match(/^\/ledger\/([^/?]+)\/undo$/);
          if (undo && req.method === "POST") {
            let text = "";
            req.on("data", (part: Buffer) => (text += part));
            req.on("end", () => {
              const [code, answer] = undoPost(decodeURIComponent(undo[1]), text);
              res.statusCode = code;
              res.setHeader("content-type", "application/json");
              res.end(JSON.stringify(answer));
            });
            return;
          }
          const decision = url.match(/^\/changesets\/([^/?]+)\/(decide|withdraw|reopen)$/);
          if (decision && req.method === "POST") {
            let text = "";
            req.on("data", (part: Buffer) => (text += part));
            req.on("end", () => {
              const id = decodeURIComponent(decision[1]);
              const gone = decision[2] === "withdraw" ? withdraw(id) : undefined;
              const done = decision[2] === "decide" ? decide(id, JSON.parse(text)) : decision[2] === "reopen" ? reopenChange(id, JSON.parse(text)) : [gone ? 200 : 404, gone ?? { error: "Not found." }] as const;
              res.statusCode = done[0];
              res.setHeader("content-type", "application/json");
              res.end(JSON.stringify(done[1]));
            });
            return;
          }
          const gate = url.match(/^\/senders\/([^/?]+)\/([a-z]+)(?:\?(.*))?$/);
          if (gate && req.method === "POST") {
            const [code, done] = answerSender(decodeURIComponent(gate[1]), gate[2], ...(["was", "decision"].map((key) => new URLSearchParams(gate[3]).get(key)) as [string | null, string | null])) ?? [404, { error: "Not found." }];
            res.statusCode = code;
            res.setHeader("content-type", "application/json");
            res.end(JSON.stringify(done));
            return;
          }
          const release = url.match(/^\/messages\/([^/?]+)\/(release|unrelease)$/);
          if (release && req.method === "POST") {
            const [code, out] = releasePost(decodeURIComponent(release[1]), release[2]);
            res.statusCode = code;
            res.setHeader("content-type", "application/json");
            res.end(JSON.stringify(out));
            return;
          }
          if (/^\/matters(\/g-\d+\/[a-z]+)?$/.test(url) && req.method === "POST") {
            let text = "";
            req.on("data", (part: Buffer) => (text += part));
            req.on("end", () => {
              const [code, out] = topicPost(url, text);
              res.statusCode = code;
              res.setHeader("content-type", "application/json");
              res.end(code === 204 ? undefined : JSON.stringify(out));
            });
            return;
          }
          // The body of these can be anything. Only a JSON object goes on, and nothing at all is an empty one.
          const answerTo = (work: (body: Record<string, unknown>) => [code: number, out: unknown]) => {
            let text = "";
            req.on("data", (part: Buffer) => (text += part));
            req.on("end", () => {
              const body = bodyOf(text || "{}");
              const [code, out] = body ? work(body) : [400, { error: "The body is not a JSON object." }];
              res.statusCode = code;
              res.setHeader("content-type", "application/json");
              res.end(JSON.stringify(out));
            });
          };
          const missing: [number, unknown] = [404, { error: "Not found." }];
          const back = url.match(/^\/items\/([^/?]+)\/undo$/);
          if (back && req.method === "POST") {
            answerTo(({ entry }) => undoDecision(decodeURIComponent(back[1]), entry));
            return;
          }
          const verb = url.match(/^\/items\/([^/?]+)\/(close|decline|defer|skip|mute|dismiss)$/);
          if (verb && req.method === "POST") {
            answerTo(({ seen, date }) => {
              if (seen !== undefined && !areMails(seen)) return [400, { error: "seen must hold messages (m-103)" }];
              if (date !== undefined && typeof date !== "string") return [400, { error: "date must be a text" }];
              return act(decodeURIComponent(verb[1]), verb[2], { seen, date });
            });
            return;
          }
          const over = req.method === "POST" && url.match(/^\/items\/([^/?]+)\/done$/);
          if (over) {
            let text = "";
            req.on("data", (part: Buffer) => (text += part));
            req.on("end", () => {
              const [code, out] = laterDone(decodeURIComponent(over[1]), text);
              res.statusCode = code;
              res.setHeader("content-type", "application/json");
              res.end(JSON.stringify(out));
            });
            return;
          }
          const bundle = url.match(/^\/(brief\/bundle-(\d+)\/skip|changesets\/(cs-\d+)\/unskip)$/);
          if (bundle && req.method === "POST") {
            answerTo(({ takes }) => {
              if (bundle[2] && !isTakes(takes)) return [400, { error: "takes must be that of the bundle" }];
              const done = isTakes(takes) && bundle[2] ? skipBundle(Number(bundle[2]), { takes }) : unskipBundle(bundle[3]) ? {} : undefined;
              return done ? [200, done] : missing;
            });
            return;
          }
          const stop = req.method === "POST" ? stopPost(url) : undefined;
          if (stop) {
            res.statusCode = stop[0];
            res.setHeader("content-type", "application/json");
            res.end(JSON.stringify(stop[1]));
            return;
          }
          const cancel = req.method === "POST" ? outboxPost(url) : undefined;
          if (cancel) {
            res.statusCode = cancel[0];
            res.setHeader("content-type", "application/json");
            res.end(JSON.stringify(cancel[1]));
            return;
          }
          if (/^\/drafts\/[^/]+\/(delete|restore)$/.test(url) && req.method === "POST") {
            let text = "";
            req.on("data", (part: Buffer) => (text += part));
            req.on("end", () => {
              const body = bodyOf(text || "{}");
              const [code, out] = body ? (draftPost(url, body) ?? [404, { error: "Not found." }]) : [400, { error: "The body is not a JSON object." }];
              res.statusCode = code;
              res.setHeader("content-type", "application/json");
              res.end(JSON.stringify(out));
            });
            return;
          }
          const notice = req.method === "POST" ? noticePost(url) : undefined;
          if (notice) {
            res.statusCode = notice[0];
            res.setHeader("content-type", "application/json");
            res.end(JSON.stringify(notice[1]));
            return;
          }
          if (url === "/zone" && req.method === "POST") {
            let text = "";
            req.on("data", (part: Buffer) => (text += part));
            req.on("end", () => {
              const [code, out] = zonePost(JSON.parse(text || "{}"));
              res.statusCode = code;
              res.setHeader("content-type", "application/json");
              res.end(JSON.stringify(out));
            });
            return;
          }
          if ((url === "/later" || url === "/later/remove") && req.method === "POST") {
            let text = "";
            req.on("data", (part: Buffer) => (text += part));
            req.on("end", () => {
              const [code, out] = laterPost(url, text);
              res.statusCode = code;
              res.setHeader("content-type", "application/json");
              res.end(JSON.stringify(out));
            });
            return;
          }
          if (/^\/policy\/(grant|remove|mode|confirm|discard|accept|dismiss|reopen)$/.test(url) && req.method === "POST") {
            let text = "";
            req.on("data", (part: Buffer) => (text += part));
            req.on("end", () => {
              const [code, out] = policyPost(url, JSON.parse(text || "{}"));
              res.statusCode = code;
              res.setHeader("content-type", "application/json");
              res.end(JSON.stringify(out));
            });
            return;
          }
          if (/^\/model(\/|$)/.test(url) && req.method === "POST") {
            let text = "";
            req.on("data", (part: Buffer) => (text += part));
            req.on("end", () => {
              const [code, out] = modelPost(url, JSON.parse(text || "{}")) ?? [404, { error: "Not found." }];
              res.statusCode = code;
              res.setHeader("content-type", "application/json");
              res.end(JSON.stringify(out));
            });
            return;
          }
          if (url === "/jobs" && req.method === "POST") {
            const [code, out] = startJob();
            res.statusCode = code;
            res.setHeader("content-type", "application/json");
            res.end(JSON.stringify(out));
            return;
          }
          if (/^\/jobs\/[^/?]+\/(edit|scope|scope\/remove)$/.test(url) && req.method === "POST") {
            let text = "";
            req.on("data", (part: Buffer) => (text += part));
            req.on("end", () => {
              const [code, out] = jobPost(url, JSON.parse(text || "{}"));
              res.statusCode = code;
              res.setHeader("content-type", "application/json");
              res.end(JSON.stringify(out));
            });
            return;
          }
          const job = url.match(/^\/jobs\/([^/?]+)\/answer$/);
          if (job && req.method === "POST") {
            let text = "";
            req.on("data", (part: Buffer) => (text += part));
            req.on("end", () => {
              let said = {};
              try {
                said = JSON.parse(text) ?? {};
              } catch {
                said = {};
              }
              const [code, out] = answerJob(decodeURIComponent(job[1]), said);
              res.statusCode = code;
              res.setHeader("content-type", "application/json");
              res.end(JSON.stringify(out));
            });
            return;
          }
          if (url.startsWith("/watches") && req.method === "POST") {
            let text = "";
            req.on("data", (part: Buffer) => (text += part));
            req.on("end", () => {
              const [code, out] = watchPost(url, JSON.parse(text || "{}"));
              res.statusCode = code;
              res.setHeader("content-type", "application/json");
              res.end(JSON.stringify(out));
            });
            return;
          }
          // A write that no route above handles saves nothing: never answer it with a read.
          if (req.method !== "GET" && req.method !== "HEAD") {
            res.statusCode = 405;
            res.setHeader("content-type", "application/json");
            res.end(JSON.stringify({ error: "The fixtures do not save this change." }));
            return;
          }
          const given = laterGet(url) ?? answer(url);
          // An answer with a status of its own is a pair, such as [400, { error }].
          const [status, body] = Array.isArray(given) && typeof given[0] === "number" ? (given as [number, unknown]) : [given === undefined ? 404 : 200, given];
          res.statusCode = status;
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify(body ?? { error: "Not found." }));
        });
      },
    },
  ],
  server: fixtures ? {} : { proxy: { "/api": engineProxy("http://127.0.0.1:4800") } },
  build: { outDir: "dist", emptyOutDir: true },
  };
});
