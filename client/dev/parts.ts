// Puts sample lists and pages in the frame, so that a person and the tests see each shared part.
import { LISTS, PAGES } from "../src/ui/places";
import List from "./PartsList.svelte";
import Form from "./PartsForm.svelte";
import Mail from "./PartsMail.svelte";
import Page from "./PartsPage.svelte";
import Reply from "./PartsReply.svelte";

LISTS.brief = List;
// The samples come before the real pages. c-841 answers a mail of the fixtures, and c-870 reminds a person who is late.
PAGES.unshift([/^c-8[47]\d$/, Reply], [/^m-1$/, Mail], [/^j-1$/, Form], [/^[cmgvs]-\d+$/, Page]);
import("../src/ui/start");
