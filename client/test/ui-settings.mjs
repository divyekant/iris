// What the `ui-*` tests of the settings share: a page of the new look, with answers of the engine that the test chooses.
import * as fixtures from "../dev/fixtures.ts";
import { serve } from "./ui-page.mjs";

/** Rules with nothing to decide. */
export const policy = (more = {}) => ({ ...fixtures.policy, mode: "apply", file: { state: "same" }, ...more });

/** A row of the list of settings. */
export const row = (page, name) => page.locator(".list").getByRole("button", { name });

/** Start the dev server for the test file `name`. It gives the function that opens a page. */
export async function settings(name) {
  const { start: open } = await serve(name);
  /**
   * Open the new look at `hash`. `api` answers for the engine: a path such as "policy" or "POST policy/mode", and
   * its answer, a pair of a status and an answer, or a function of the body and the address that gives one. Each POST is in `page.sent`,
   * but not the test of the saved key that Settings starts by itself, except when the test answers it.
   */
  return async function start(options, hash, api = {}) {
    const page = await open(options, "", "dev/blank");
    page.sent = [];
    await page.route("**/api/**", async (route) => {
      const request = route.request();
      const post = request.method() === "POST";
      const path = new URL(request.url()).pathname.slice(5);
      if (post && (path !== "model/list" || api["POST model/list"])) page.sent.push([path, request.postDataJSON()]);
      const own = { policy: () => policy(), ...api }[post ? `POST ${path}` : path];
      if (!own) return route.continue();
      const answer = await (typeof own === "function" ? own(request.postDataJSON(), new URL(request.url())) : own);
      if (answer === "lost") return route.abort();
      const [status, json] = Array.isArray(answer) ? answer : [200, answer];
      await route.fulfill({ status, json });
    });
    if (options.clock) await page.clock.install();
    await page.goto(new URL(`/?look=new${hash}`, page.url()).href);
    return page;
  };
}
