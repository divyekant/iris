import { look } from "./look";

// Each look has its own files in the build, so the browser loads only one of them.
if (look(location.search, () => localStorage) === "new") import("./ui/start");
else import("./old");
