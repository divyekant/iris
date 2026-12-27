// The mail that a thing comes from, for its page. The engine counts each read of a mail as an open, so a page reads it
// one time. When the page reads the thing itself again, it asks only if the mail is still safe.
import { get, type Item, type ListedMail, type Message, type Party } from "../api";
import { origin } from "../format";
import { danger } from "./danger";
import { moment, type Live } from "./load.svelte.ts";
import { blocks, firm, type Part } from "./mail";
import { tell } from "./notice.svelte.ts";
import type { ThreadMail } from "./parts/Thread.svelte";
import { patient } from "./sources";
import { learn } from "./suspect.svelte.ts";

/** `lost`: the engine does not have the mail (`gone`), or it did not answer (`fails`). */
export type Origin = { mail?: Message; lost?: "gone" | "fails" };

/**
 * If the page has an answer of now. Call it while the page starts. A page shows at once what it showed the last time, and
 * since then Iris can have found that the mail is dangerous. So no link of the mail opens before this is true, and none
 * after a read that failed.
 */
export function opened(doc: Pick<Live<unknown>, "since" | "failed">): () => boolean {
  const at = moment();
  return () => doc.since > at && !doc.failed;
}

/**
 * Gives a read for one page. A mail that came is read again only when Iris holds it since then, or holds it no more, when
 * the mail left the mailbox, and while Iris still looks at its links. When the engine does not say it, the read
 * fails: then the page says that it can be old. A mail that does not come in 5 seconds stops nothing: the page shows the
 * thing without it, and the next read has the mail when it came since then. A page that has the mail keeps it, with what the
 * engine said about it a moment ago: so a danger that Iris knows stays on the page, and the face says who the sender is now.
 */
export function reader(): (id: string | undefined) => Promise<Origin> {
  const read = look();
  return async (id) => {
    const start = moment();
    const from = await read(id);
    // Its row in the list says the same from this moment on.
    if (from.mail) learn(from.mail, start);
    return from;
  };
}

function look(): (id: string | undefined) => Promise<Origin> {
  const mails = new Map<string, { mail: Message; is: "gone" | boolean; at: number }>();
  return async (id) => {
    if (!id) return { lost: "gone" };
    const had = mails.get(id);
    const list = had && (await patient(get<{ messages: ListedMail[] }>(`messages?ids=${id}`)));
    if (had && !list) throw new Error("Iris got no answer about this mail.");
    const now = list?.messages[0];
    // Iris can learn since then that a company sent the mail. The list says so, and the face follows with no new read.
    if (had && now && !now.gone && now.sender_kind && now.sender_kind !== had.mail.sender_kind) had.mail = { ...had.mail, sender_kind: now.sender_kind };
    const is = now?.gone ? "gone" : !!now?.held;
    if (had && !danger(had.mail).waits && is === had.is) return { mail: had.mail };
    const at = moment();
    // The full read says why Iris holds the mail. Without it, the page still knows that Iris does.
    const kept = (): Origin => (had ? { mail: { ...had.mail, gone: is === "gone", holds: is === true && !had.mail.holds.length ? ["other"] : had.mail.holds } } : { lost: "fails" });
    try {
      const mail = await patient(
        get<Message>(`messages/${id}`).then((mail) => {
          // A slow answer can come after that of a later request, which knows more.
          if ((mails.get(id)?.at ?? 0) < at) mails.set(id, { mail, is: had ? is : mail.gone ? "gone" : distrusted({ mail }), at });
          return mail;
        }),
      );
      return mail ? { mail } : kept();
    } catch (e) {
      return (e as { status?: number }).status === 404 ? { lost: "gone" } : kept();
    }
  };
}

/** The sentences of this mail that made the item. */
export const quotes = (item: Item, mail: string = origin(item)): string[] => item.sources.flatMap((s) => (s.message === mail && s.quote ? [s.quote] : []));

/** If Iris does not trust the mail. */
export const distrusted = ({ mail }: Origin): boolean => !!mail && danger(mail).held;
/** If the page cannot tell who the mail is really from: Iris does not trust it, or its read failed. Then no name and no title of the mail stands there. */
export const unsure = (from: Origin): boolean => from.lost === "fails" || distrusted(from);
/** Who a thing is from, for the words and the face of its page. The name in a mail that Iris does not trust can be false, so there it is only the address. */
export const by = (who: Party | undefined, bad: boolean): Party | undefined => (bad && who?.kind === "sender" ? { kind: "sender", address: who.address } : who);

/** Why Iris has no text of this mail. */
const untold = (mail: Message): string | undefined =>
  mail.text !== null ? undefined : mail.gone ? "This mail left your mailbox more than 30 days ago, so Iris removed its text." : "Iris did not read this mail yet. Open it again in a few minutes.";

/** The mail for `Thread`. Its sender chose `date`, so the page has the date of the mail provider. */
export const entry = (mail: Message, said: string[] = [], square = firm(mail), plain = false, shut = false): ThreadMail => ({
  id: mail.id, from: mail.from, date: mail.received, text: mail.text ?? "", why: untold(mail), quotes: said, address: true, square, plain, shut, bad: distrusted({ mail }),
});

/** The one page that a mail wants you to open, or undefined. A mail that Iris does not trust has none. */
export function way(mail: Message | undefined): Part | undefined {
  if (!mail?.text || distrusted({ mail })) return undefined;
  // Each web page counts, also in a sentence: with two of them, Iris does not know which one the mail wants.
  const pages = new Map(blocks(mail.text).flatMap((b) => b.parts).flatMap((p) => (p.href ? [[p.href, p] as const] : [])));
  return pages.size === 1 ? [...pages.values()][0] : undefined;
}

/**
 * Open the page of the mail outside Iris, in the same way as a link of the mail. `way` gives its address now. A press
 * before the page has an answer of now waits for it, and the page opens only if the mail still gives this address. A
 * browser opens a new tab only for a short time after a press. After a longer wait, the person presses one time more.
 */
export async function leave(doc: Pick<Live<unknown>, "quiet" | "again" | "failed">, fresh: () => boolean, way: () => string | undefined): Promise<boolean> {
  const href = way();
  if (!fresh()) await (doc.failed ? doc.again() : doc.quiet());
  if (!href || !fresh() || way() !== href) {
    tell({ text: "Iris did not open the page", about: "It could not look at this mail again first.", bad: true });
    return false;
  }
  if (navigator.userActivation?.isActive === false) {
    tell({ text: "Iris looked at this mail again", about: "It is the same. You can open the page now." });
    return false;
  }
  const link = Object.assign(document.createElement("a"), { href, target: "_blank", rel: "noreferrer" });
  document.body.append(link);
  link.click();
  link.remove();
  return true;
}
