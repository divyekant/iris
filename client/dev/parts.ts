// Puts sample lists and pages in the frame, so that a person and the tests see each shared part.
import { LISTS, PAGES } from "../src/ui/places";
import List from "./PartsList.svelte";
import Form from "./PartsForm.svelte";
import Mail from "./PartsMail.svelte";
import Page from "./PartsPage.svelte";

LISTS.brief = List;
PAGES.unshift([/^m-1$/, Mail], [/^j-1$/, Form], [/^[cmgvs]-\d+$/, Page]);
import("../src/ui/start");
