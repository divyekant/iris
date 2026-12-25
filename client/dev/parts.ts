// Puts a sample list in the frame, so that a person and the tests see each shared part.
import { LISTS } from "../src/ui/places";
import List from "./PartsList.svelte";

LISTS.brief = List;
import("../src/ui/start");
