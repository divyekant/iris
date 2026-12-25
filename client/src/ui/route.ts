// The addresses of the new look: #/<place>[/<list>][/<page>] (docs/specs/2026-12-25-new-look.md).
// An address of the old look opens the page that has the same thing now.

export const PLACES = ["brief", "find", "activity", "settings"] as const;
export type Place = (typeof PLACES)[number];

/** The name of each place, and of each list that has its own address. */
export const NAMES: Record<string, string> = {
  brief: "Brief",
  find: "Find",
  activity: "Activity",
  settings: "Settings",
  topics: "Topics",
  todo: "To do",
  conversations: "Conversations",
  records: "Receipts and files",
  reading: "To read",
  alerts: "Alerts",
  jobs: "Jobs",
  outbox: "Outbox",
  history: "What happened",
};

const LISTS: Record<Place, readonly string[]> = {
  brief: [],
  find: ["topics", "todo", "conversations", "records", "reading", "alerts"],
  activity: ["jobs", "outbox", "history"],
  settings: [],
};

/** Where the person is: a place, one of its lists ("" is the main one) and the open page ("" is none). */
export type Spot = { place: Place; list: string; page: string };

// The ID of a thing: at most 18 digits, so that it stays inside an i64.
const THING = "(?:c|cs|d|f|g|j|l|m|n|p|r|s|v|w)-[1-9]\\d{0,17}";
// A page is a thing, or a word for a page of Iris. Each other text opens no page.
const PAGE = new RegExp(
  `^(?:${THING}|write(?:/[td]-[1-9]\\d{0,17})?|give/[cv]-[1-9]\\d{0,17}|(?:bundle|suggested)/[1-9]\\d{0,9}|job/new|(?:edit|reads)/j-[1-9]\\d{0,17}|check|slow|ignored|held|handled|hidden|ask|setup` +
    `|mode|rules|rule/(?:new|[1-9]\\d{0,9})|accounts|account/(?:new|[1-9]\\d{0,9})|zone|model|measures|type/[a-z_]+)$`,
);

const isPlace = (name: string): name is Place => (PLACES as readonly string[]).includes(name);
const at = (place: Place, list = "", page = ""): Spot => ({ place, list, page });

// What each view of the old look is now. The Mac app, the notices and the bookmarks use these addresses.
const OLD: Record<string, Spot> = {
  matters: at("find", "topics"),
  ask: at("find", "", "ask"),
  review: at("brief"),
  handled: at("activity", "", "handled"),
  jobs: at("activity", "jobs"),
  outbox: at("activity", "outbox"),
  history: at("activity", "history"),
  commitments: at("find", "todo"),
  conversations: at("find", "conversations"),
  feed: at("find", "reading"),
  signals: at("find", "alerts"),
  records: at("find", "records"),
  rules: at("settings", "", "rules"),
  accounts: at("settings", "", "accounts"),
  measures: at("settings", "", "measures"),
  setup: at("brief", "", "setup"),
};
const SECTIONS: Record<string, Spot> = {
  you_owe: at("find", "todo"),
  owed_to_you: at("find", "todo"),
  conversations: at("find", "conversations"),
  signals: at("find", "alerts"),
  feed: at("find", "reading"),
  strangers: at("brief"),
  gate: at("brief"),
  declined: at("brief", "", "ignored"),
};

function old(name: string, rest: string[]): Spot | null {
  const page = rest.join("/");
  if (name === "item") return rest[1] === "job" ? at("brief", "", `give/${rest[0]}`) : at("brief", "", page);
  if (name === "mail") return at("brief", "", page);
  if (name === "write") return at("brief", "", page ? `write/${page}` : "write");
  if (name === "records" && page) return at("find", "records", `type/${page}`);
  const spot = Object.hasOwn(OLD, name) ? OLD[name] : null;
  return spot && { ...spot, page: page || spot.page };
}

/** Read the address. Each address opens something: a text that is not valid opens the nearest list, or the brief. */
export function parse(hash: string): Spot {
  let parts: string[];
  try {
    parts = hash.replace(/^#\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);
  } catch {
    return at("brief"); // A bad escape such as "%".
  }
  const [name = "", ...rest] = parts;
  let spot: Spot;
  if (!isPlace(name)) spot = old(name, rest) ?? at("brief");
  else if (name === "brief" && Object.hasOwn(SECTIONS, rest[0] ?? "")) return { ...SECTIONS[rest[0]] };
  else {
    const list = LISTS[name].includes(rest[0]) ? (rest.shift() as string) : "";
    spot = at(name, list, rest.join("/"));
  }
  return PAGE.test(spot.page) ? spot : { ...spot, page: "" };
}

/** The address of a spot. */
export const address = ({ place, list, page }: Spot): string => `#/${[place, list, page].filter(Boolean).join("/")}`;

/** The address of a spot in the old look. Card R6-44 removes it together with the old look. */
export function former({ place, list, page }: Spot): string {
  const [kind = "", rest = ""] = page.split("/");
  const thing = /^[a-z]+(?=-)/.exec(kind)?.[0] ?? "";
  if (kind === "edit" || kind === "reads") return `#/jobs/${rest}`;
  if (kind === "give") return `#/item/${rest}/job`;
  if (kind === "bundle") return `#/brief/bundle/${rest}`;
  if (kind === "write") return `#/${page}`;
  if (kind === "type") return `#/records/${rest}`;
  if (kind === "ignored") return "#/brief/declined";
  if (kind === "rule" || kind === "suggested") return "#/rules";
  if (kind === "check") return "#/history";
  if (kind === "hidden") return "#/handled";
  // A mail that waits to leave: the old Outbox has its Cancel.
  if (place === "activity" && thing === "d") return "#/outbox";
  if (kind === "account") return "#/accounts";
  if (kind === "job") return "#/jobs";
  if (["handled", "ask", "setup", "rules", "accounts", "measures"].includes(kind)) return `#/${kind}`;
  const things: Record<string, string> = { c: "item", v: "item", f: "item", r: "item", s: "item", m: "mail", d: "write", g: "matters", j: "jobs" };
  // The old look shows a change, a step of the history and a new sender only in their lists.
  const places: Record<string, string> = { cs: "review", l: "history", p: "brief/strangers" };
  if (thing) return Object.hasOwn(things, thing) ? `#/${things[thing]}/${kind}` : `#/${Object.hasOwn(places, thing) ? places[thing] : "brief"}`;
  const lists: Record<string, string> = {
    topics: "matters", todo: "commitments", conversations: "conversations", records: "records", reading: "feed", alerts: "signals",
    jobs: "jobs", outbox: "outbox", history: "history",
  };
  return `#/${lists[list] ?? { brief: "brief", find: "ask", activity: "handled", settings: "accounts" }[place]}`;
}
