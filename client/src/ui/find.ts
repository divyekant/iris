// What Find shows: from the answers of the engine to the rows of the list and the pieces of an answer
// (docs/specs/2026-12-25-new-look.md, "Find").
import type { AskSource, Summary } from "../api";
import { parts, type Turn } from "../ask.svelte.ts";
import type { Thing } from "./brief";
import { sender } from "./mail";
import { ago } from "./say";

/** The row of a mail. A dangerous mail says so, and shows its address, because its name proves nothing. */
export function mailRow(mail: Summary, bad = false, now = new Date()): Thing {
  const who = sender(mail.from, mail.labels.includes("SENT"), bad);
  return {
    id: mail.id,
    title: mail.subject || "(no subject)",
    sub: [who.name, ago(mail.date, now)].filter(Boolean).join(", "),
    face: { text: who.face, ...(bad && { square: true, tone: "new" as const }) },
    chip: bad ? { text: "Dangerous", tone: "bad" } : undefined,
  };
}

/** A piece of an answer: words, and the mails that say it. `last` is the last word, which stays on one line with its marks. */
export type Piece = { text: string; last: string; marks: AskSource[] };
/** The answer in pieces. The engine writes "at 11:05 [1]." and the mark stands after the point: "at 11:05. 1". */
export function saying(answer: string, from: AskSource[]): Piece[] {
  const out: Piece[] = [];
  for (const part of parts(answer, from)) {
    const piece = out.at(-1);
    if ("source" in part) {
      if (piece) piece.marks.push(part.source);
      else out.push({ text: "", last: "", marks: [part.source] });
      continue;
    }
    const end = piece ? (/^[.,;:!?]+/.exec(part.text)?.[0] ?? "") : "";
    if (piece) piece.text += end;
    if (part.text.length > end.length) out.push({ text: part.text.slice(end.length), last: "", marks: [] });
  }
  for (const piece of out) {
    if (piece.marks.length) piece.last = /\S{1,24}$/.exec(piece.text)?.[0] ?? "";
    piece.text = piece.text.slice(0, piece.text.length - piece.last.length);
  }
  return out;
}

/** The mails of all answers, one time each. The place in this list, from 1, is the number of its mark. A stranger can write words that mislead an answer, so the mail says who it is from. */
export function sources(turns: Turn[], now = new Date()): { id: string; title: string; sub: string }[] {
  const mails = new Map(turns.flatMap((t) => t.answer?.sources ?? []).map((s) => [s.message.id, s]));
  return [...mails.values()].map(({ message, stranger }) => {
    const { id, title, sub } = mailRow(message, false, now);
    return { id, title, sub: `${sub}${stranger ? ". You do not know this sender" : ""}` };
  });
}
