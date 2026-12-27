// The words of an account, and the ways to connect one. Iris signs in on the machine that runs it, so
// each way ends with a command for that machine.
import { iris } from "../access.svelte.ts";
import type { Account } from "../api";
import { shellArg, signIn } from "../format";
import { copies, some } from "./settings";

const HOSTS: Record<string, string> = { gmail: "Gmail", outlook: "Outlook" };
/** Where the mailbox is: "Gmail", or the domain of another provider. */
export const host = (a: Pick<Account, "address" | "provider">): string => HOSTS[a.provider] ?? a.address.split("@")[1] ?? "your provider";
/** "Gmail account, “work” in your brief". Only the accounts of a brief with more than one have a name. */
export const line = (a: Account, name = ""): string => `${HOSTS[a.provider] ?? "Mail"} account${name ? `, “${name}” in your brief` : ""}`;

/** The sign-in at Google and Microsoft goes back to the machine that runs the command. */
const AWAY = "Is your browser on another machine? Then add --paste, sign in, and paste the address of the browser into the command.";
const FILE = "If your client file has another name than client.json, write that name.";

/** What Iris does with an account now, in one sentence. */
export function lead(a: Account): string {
  if (copies(a) === "unchecked") return "Iris could not check its copy the last time. It tries again.";
  if (copies(a) === "failed") return `${a.mirror_ready_at ? "The last copy" : "The first copy"} failed. Iris tries again each minute.`;
  if (copies(a) === "first") return "Iris copies this mailbox now. Your brief has the mail that it copied so far.";
  if (copies(a) === "again") return "Iris copies this mailbox again now, to find each change.";
  if (copies(a) === "part") return a.messages?.missing ? `Iris could not get ${some(a.messages.missing, "mail")} of this mailbox. It tries again each hour.` : "Iris could not get each mail the last time.";
  return "Up to date. Iris looks for new mail each minute.";
}

/** What the person can do in the terminal. `how` says what the command needs. */
export type Todo = { title: string; how: string; command: string };
export function todo(a: Account): Todo | undefined {
  const { command, detail } = signIn(a);
  if (a.state === "needs_sign_in") return { title: "Sign in again", how: [`On the machine that runs Iris, run this command ${detail}.`, a.provider === "gmail" && FILE, a.provider !== "imap" && AWAY].filter(Boolean).join(" "), command };
  if (a.state === "read_only")
    return {
      title: "Let Iris change it",
      how: "Add the scope gmail.modify to your Google project. Then, on the machine that runs Iris, run this command with the client file of this account. " + `${FILE} ${AWAY}`,
      command: iris("account add client.json --write"),
    };
}

/** One step to connect a mailbox. `to`: the page where it happens. `copy`: what to paste there. `ask`: the fields that go into the command. */
export type Step = { title: string; how: string; to?: string; copy?: [what: string, text: string][]; ask?: { key: string; label: string; hint: string }[] };
export type Way = { value: "gmail" | "outlook" | "imap"; title: string; why: string; steps: Step[]; last: string; command: (typed: Record<string, string>) => string };

const GOOGLE = "https://console.cloud.google.com/";
const SITE = "https://divyekant.github.io/iris/";
/** What the person typed, as one part of a command, or the name of what is missing. */
const part = (text: string | undefined, name: string): string => (text?.trim() ? shellArg(text.trim()) : `<${name}>`);
export const WAYS: Way[] = [
  {
    value: "gmail",
    title: "Gmail",
    why: "You make a small file at Google, one time. With it, Iris signs in as your own app.",
    steps: [
      { title: "Make a project", how: "Write any name, then press Create.", to: `${GOOGLE}projectcreate` },
      { title: "Turn on Gmail", how: "Press Enable.", to: `${GOOGLE}apis/library/gmail.googleapis.com` },
      { title: "Give it a name", how: "Write “Iris” and your mail address. Google also asks for two pages, and for their domain at “Authorized domains”. Paste these.", to: `${GOOGLE}auth/branding`, copy: [["the home page", SITE], ["the privacy page", `${SITE}privacy.html`], ["the domain", new URL(SITE).host]] },
      { title: "Say who may sign in", how: "Select External, then press Publish app. If you do not publish it, Google signs you out after 7 days.", to: `${GOOGLE}auth/audience` },
      { title: "Allow Iris to read your mail", how: "Press “Add or remove scopes” and select gmail.readonly.", to: `${GOOGLE}auth/scopes` },
      { title: "Get the file", how: "Press Create client, select Desktop app, and download the file at once. Google shows its secret only one time. Give the file the name client.json.", to: `${GOOGLE}auth/clients` },
    ],
    last: `Run this command in the folder of the file. Google says that it did not check this app. That is normal, because the app is yours: press Advanced, then continue. ${AWAY}`,
    command: () => iris("account add client.json"),
  },
  {
    value: "outlook",
    title: "Outlook",
    why: "For a personal or a work mailbox. You get an ID from Microsoft, one time. With it, Iris signs in as your own app.",
    steps: [
      {
        title: "Have a directory",
        how: "Microsoft registers an app only in a directory. If your work or school lets you register apps, use that one and go on. A personal account has none: make a free Azure account with it, and it makes one.",
        to: "https://azure.microsoft.com/free",
      },
      {
        title: "Register an app",
        how: "Write any name, and select accounts in any directory and personal accounts. For the redirect, select “Public client/native” and paste this address. Then press Register.",
        to: "https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade",
        copy: [["the address", "http://localhost/oauth/callback"]],
      },
      { title: "Allow Iris to use your mail", how: "Open API permissions, Microsoft Graph, Delegated. Add Mail.ReadWrite, Mail.Send, MailboxSettings.Read, User.Read and offline_access." },
      { title: "Paste the ID", how: "The Overview page shows it as “Application (client) ID”.", ask: [{ key: "id", label: "The ID from Microsoft", hint: "" }] },
    ],
    last: `Run this command, and sign in to Microsoft. For an app of only one directory, add --tenant with the ID of the directory. ${AWAY}`,
    command: ({ id }) => iris(`account add-outlook ${part(id, "client ID")}`),
  },
  {
    value: "imap",
    title: "Other",
    why: "For each other mailbox with IMAP. Iris can read it, and change some things. It cannot send from it.",
    steps: [
      { title: "Say which mailbox", how: "", ask: [{ key: "address", label: "Mail address", hint: "you@mail.example" }] },
      { title: "Say where it is", how: "Your provider gives this name in its help.", ask: [{ key: "server", label: "IMAP server", hint: "imap.mail.example" }] },
      {
        title: "Say how you sign in",
        how: "Only if your provider says so. Without them, Iris uses your mail address and the port 993.",
        ask: [{ key: "user", label: "User name", hint: "" }, { key: "port", label: "Port", hint: "993" }],
      },
      { title: "Make an app password", how: "You make it in the settings of your mail account. If your provider has none, use your password." },
    ],
    last: "Run this command. It asks for the password, and Iris keeps it encrypted.",
    // `--` ends the options, so an address that starts with a dash stays an address.
    // `--user=` keeps a name that starts with a dash with its option.
    command: ({ address = "", server, user = "", port = "" }) =>
      iris(`account add-imap --host ${part(server, "server")} ${port.trim() ? `--port ${/^\d{1,5}$/.test(port.trim()) && +port > 0 && +port < 65536 ? port.trim() : "<port>"} ` : ""}${user.trim() ? `--user=${shellArg(user.trim())} ` : ""}${address.trim().startsWith("-") ? "-- " : ""}${part(address, "address")}`),
  },
];
