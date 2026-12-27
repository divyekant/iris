// The days that a text names. Iris can choose a day that no mail names, and the person must see that
// before the mail leaves. This finds words to compare. It does not read them as dates.
//
// `Intl` gives the names of the days and months in each of `LANGUAGES`. It gives only the form of a list or
// of a date: "среда", not "в среду". `CASES` has the other forms. A word that has another meaning in a language
// stands in `MORNING` or is out.

/** The languages that share few words. Croatian is out: its "listopad" is October, and the Polish one is November. */
const LANGUAGES = ["en", "de", "fr", "es", "it", "pt", "nl", "sv", "da", "nb", "fi", "pl", "cs", "tr", "ru", "uk", "ro", "hu", "el", "ja", "zh", "ko"];
/** A language that writes no spaces, or that joins an ending to the word. */
const JOINED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Hangul}]/u;
/** The other forms of the weekdays from Sunday on, in the languages that give the word another ending after "on", "until" or "from". */
const CASES = [
  "воскресень(я ю ем) неділ(ю і ею) niedziel(ę i ą) neděl(i í) sunnuntai(na ksi hin n sta) vasárnap(ra ig i tól) söndag(en) søndag(en)",
  "понедельник(а у ом е) понеділ(ка ку ком) poniedziałk(u iem) pondělí(m) maanantai(na ksi hin n sta) hétfő(n re ig i től) måndag(en) mandag(en) pazartesi(ye)",
  "вторник(а у ом е) вівтор(ка ку ком) wtork(u iem) úter(ka ku kem) tiistai(na ksi hin n sta) kedd(en re ig i től) tisdag(en) tirsdag(en) salı(ya)",
  "сред(у ы е ой) серед(у и і ою) środ(ę y zie ą) střed(u y ě ou) keskiviik(kona oksi koon on osta) szerd(án ára áig ai ától) onsdag(en) çarşamba(ya)",
  "четверг(а у ом е) четвер(га гу гом) czwartk(u iem) čtvrtk(u em) torstai(na ksi hin n sta) csütörtök(ön re ig i től) torsdag(en) perşembe(ye)",
  "пятниц(у ы е ей) п'ятниц(ю і ею) piątk(u iem) pátk(u em) perjantai(na ksi hin n sta) péntek(en re ig i től) fredag(en) cuma(ya)",
  "суббот(у ы е ой) субот(у и і ою) sobot(ę y ą u ě ou) lauantai(na ksi hin n sta) szombat(on ra ig i tól) lördag(en) lørdag(en) cumartesi(ye)",
];
/** "Morgen" and "mañana" are tomorrow, and also the morning. After one of these words, they are the morning: "am frühen Morgen", "in de morgen". */
const MORNING = Object.entries({
  morgen: "guten|schönen|frühen|späten|ganzen|nächsten|folgenden|selben|gleichen|jede[mnr]|diese[mnr]|de[mnr]|eine[mns]?|ein|am|gegen|heute|gestern|mittwoch|\\p{L}+[td]ag" +
    "|goede|goeie|mooie|vroege|late|hele|ganse|volgende|de|deze|die|elke|iedere|een|god|hver|denne|en|tidlig",
  mañana: "la|esta|una|cada|media|misma|próxima",
}).map(([word, before]) => `(?<!(?<!\\p{L})(?:${before})\\s+)${word}`).join("|");

/**
 * The Hungarian "ma" is today. In Polish it is "has", in Italian "but", in French "my", in Estonian "I", and it is a name. So it
 * counts only in a text with a sign that none of these has: "ő" or "ű", a short "ö" or "ü" in the end of a verb ("küldöm",
 * "jövök", "küldünk"), or a whole word of this list. Do not add an end such as "-ek" or "-om": the Polish "domek" has it too.
 */
const HUNGARIAN = new RegExp(
  "[őű]|\\p{L}[^\\P{L}aeiouyáéíóúäõöü](?:ö[mk]|ünk)(?!\\p{L})|(?<!\\p{L})(?:" +
    "és|hogy|egy|az|nem|még|már|csak|mert|kérem|köszi|köszönöm|szia|sziasztok|üdv|üdvözlettel|kedves|reggel|délelőtt|délben|délután|holnap|tegnap|vagyok|lesz|jó|talál\\p{L}+" +
    "|(?:meg|el|át|fel|le|be|ki|vissza)?(?:megyek|leszek|tudok|tudom|kérek|írok|írom|hívlak|hívom|adok|adom|nézem|várok|várom|hozom|viszem|teszem|érek|érkezem|indulok|utazom|maradok|fizetek" +
    "|csinálom|olvasom|válaszolok|beszélek|dolgozom|dolgozok|dolgozunk|fejezem)" +
    ")(?!\\p{L})",
  "iu",
);

/** A word as the text can write it, in one form. */
const plain = (word: string) => word.toLowerCase().replace(/i\u0307/g, "i").normalize("NFC").replace(/[’ʼ]/g, "'").replace(/\s+/g, " ");

/** Each name of a month: "november" is 11. Each other name of a day: "wednesday" and "mercredi" are the same day. */
function names(): { months: Map<string, string>; days: Map<string, string> } {
  const months = new Map<string, string>();
  const days = new Map([["tonight", "tonight"], ["this weekend", "weekend 0"], ["next weekend", "weekend 1"]]);
  // Two letters are also another word. `HUNGARIAN` has the one of these that counts.
  const put = (to: Map<string, string>, word: string, means: string) => {
    if ((word.length > 2 || JOINED.test(word)) && !to.has(word)) to.set(word, means);
  };
  for (const language of LANGUAGES) {
    // Capitals can have other letters: "SALI" is the Turkish "salı", and Greek loses its accents.
    const add = (to: Map<string, string>, word: string, means: string) => [word, word.toLocaleUpperCase(language)].forEach((w) => put(to, plain(w), means));
    const date = new Intl.DateTimeFormat(language, { day: "numeric", month: "long", timeZone: "UTC" });
    const month = new Intl.DateTimeFormat(language, { month: "long", timeZone: "UTC" });
    const weekday = new Intl.DateTimeFormat(language, { weekday: "long", timeZone: "UTC" });
    const near = new Intl.RelativeTimeFormat(language, { numeric: "auto" });
    for (let m = 0; m < 12; m++) {
      const at = Date.UTC(2026, m, 20);
      // In a date, the name can have another ending. "11月" is a number: `DAY` has its own form for it.
      for (const name of [month.format(at), date.formatToParts(at).find((p) => p.type === "month")!.value]) if (!/\d/.test(name)) add(months, name, `${m + 1}`);
    }
    // 1 February 2026 is a Sunday.
    for (let d = 0; d < 7; d++) add(days, weekday.format(Date.UTC(2026, 1, 1 + d)), `weekday ${d}`);
    for (const [unit, most] of [["day", 2], ["week", 1], ["month", 1]] as const) {
      for (let n = 0; n <= most; n++) {
        const word = near.format(n, unit);
        // The article is not a part of the name: "la semaine prochaine".
        if (!/\d/.test(word)) add(days, word.replace(/^(?:la|le|el) /, ""), `${unit} ${n}`);
      }
    }
  }
  CASES.forEach((words, d) => {
    for (const [, stem, ends] of words.matchAll(/(\S+)\((.+?)\)/g))
      for (const end of ends.split(" ")) for (const word of [stem + end, (stem + end).toLocaleUpperCase("tr")]) put(days, plain(word), `weekday ${d}`);
  });
  days.set("ma", "day 0");
  return { months, days };
}

const any = (words: Iterable<string>) =>
  [...words].sort((a, b) => b.length - a.length).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/'/g, "['’ʼ]").replace(/ /g, "\\s+").replace(/i/g, "[iİ]")).join("|");
const YEAR = "(?:,|\\s+de)?\\s+(?:19|20)\\d{2}";
/** The words that go on after "the 2nd" as a day: "the 2nd should work", and not "the 2nd draft". */
const ON =
  "and|or|at|to|in|on|by|for|if|is|isn['’]t|was|wasn['’]t|would|wouldn['’]t|will|won['’]t|should|shouldn['’]t|could|can|can['’]?t|cannot|may|might|must|has|had|does|doesn['’]t|did" +
  "|works?|suits?|fits?|sounds?|looks?|seems?|feels?|goes|gives|makes|leaves|means|comes|falls|through|until|till|then|with|without|as|when|where|because|but|so|since|before|after|from|than|not|too|also|again|instead|already|still|onwards?|latest|this|next" +
  "|i|we|you|they|he|she|it|that|which|morning|afternoon|evening|night|noon|of\\s+(?:this|next|the|each|every)\\s+month";
/** What has a large number and is no day: "the 20th century". */
const NO_DAY = "centur(?:y|ies)|floors?|anniversary|birthday|editions?|streets?|avenue|percentiles?|ones?|of\\s+(?:these|those|our|your|my)|amendment|president|versions?|drafts?|times?|rows?|pages?|places?|items?|attempts?|annual|congress|parallel|minutes?|hours?";
/** "the 20th" with no month. `month`: each name of a month, which `DAY` reads with its number. */
const nth = (month: string) =>
  `the\\s+(?:(?:[1-9])(?:st|nd|rd|th)(?=\\s*(?:$|[\\n.,;:!?)–—-])|\\s+(?:${ON})(?![\\p{L}\\p{N}]))|(?:[12]\\d|3[01])(?:st|nd|rd|th)(?![\\p{L}\\p{N}])(?!(?:\\s+|-)(?:${NO_DAY}|(?:(?:of|de|di)\\s+)?(?:${month}))(?![\\p{L}\\p{N}])))`;
const make = () => {
  const { months, days } = names();
  const spaced = any([...days.keys()].filter((w) => !JOINED.test(w) && !/^(?:morgen|mañana)$/.test(w)));
  const month = `${any([...months.keys()].filter((w) => !JOINED.test(w)))}|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec`;
  const day = new RegExp(
    "(?<![\\p{L}\\p{N}])(?:" +
      `${spaced}|${MORNING}` +
      `|(?:(?:19|20)\\d{2}\\.?\\s+)?(?:${month})\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?(?:${YEAR})?|\\d{1,2}(?:st|nd|rd|th|er|e|º|°|\\.)?\\s+(?:(?:of|de|di)\\s+)?(?:${month})(?:\\.?${YEAR})?` +
      "|\\d{4}-\\d{2}-\\d{2}|\\d{1,2}[./]\\d{1,2}[./]\\d{2,4}" +
      `)(?![\\p{L}\\p{N}])|(?<![\\p{L}\\p{N}])${nth(month)}` +
      // These languages write no space around a day.
      `|(?:(?<!\\d)\\d{4}\\s?[年년]\\s?)?(?<!\\d)\\d{1,2}\\s?[月월]\\s?\\d{1,2}\\s?[日일]|${any([...days.keys()].filter((w) => JOINED.test(w)))}`,
    "giu",
  );
  return { months, days, day, month: new RegExp(`(?<![\\p{L}\\p{N}])(${month})(?![\\p{L}\\p{N}])`, "iu") };
};
// Most mails have no words of Iris, so the first text that needs the names makes them.
let made: ReturnType<typeof make> | undefined;
const known = () => (made ??= make());

/** One form for each way to write a day, and its year: "Nov. 20th, 2026" and "20 November 2026" are "11 20" of "2026". `n`: the number in the month, if that is all that the text gives. */
function form(day: string): { day: string; year: string; n?: string } {
  const far = /^(?:(\d{4})\s?[年년]\s?)?(\d{1,2})\s?[月월]\s?(\d{1,2})/.exec(day);
  if (far) return { day: `${Number(far[2])} ${Number(far[3])}`, year: far[1] ?? "" };
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (iso) return { day: `${Number(iso[2])} ${Number(iso[3])}`, year: iso[1] };
  const word = plain(day);
  const alone = /^the (\d+)/.exec(word);
  if (alone) return { day: word, year: "", n: alone[1] };
  const { months, days, month: name } = known();
  const month = name.exec(day)?.[1];
  const [year = ""] = /(?<!\d)\d{4}(?!\d)/.exec(day) ?? [];
  const number = /(?<!\d)\d{1,2}(?!\d)/.exec(day);
  if (!month || !number) return { day: days.get(word) ?? word, year: "" };
  // The English names come first, so "Sept." is September.
  const of = months.get(plain(month)) ?? [...months].find(([full]) => full.startsWith(plain(month).slice(0, 3)))![1];
  return { day: `${of} ${Number(number[0])}`, year };
}

/**
 * The days that `text` names and no text of `mails` names, as `text` writes them. Each one comes once. A year that no text of
 * `mails` gives makes another day. "The 20th" is the 20th of each month that `mails` names.
 */
export function newDays(text: string, mails: readonly string[]): string[] {
  const all = (t: string): string[] => {
    const found: string[] = t.normalize("NFC").match(known().day) ?? [];
    return found.some((d) => plain(d) === "ma") && !HUNGARIAN.test(t.normalize("NFC")) ? found.filter((d) => plain(d) !== "ma") : found;
  };
  const seen = mails.flatMap(all).map(form);
  return all(text).filter((name) => {
    const now = form(name);
    const same = (one: typeof now) => (now.n ? one.n === now.n || /^\d+ (\d+)$/.exec(one.day)?.[1] === now.n : one.day === now.day && (!now.year || now.year === one.year));
    return !seen.some(same) && seen.push(now);
  });
}
