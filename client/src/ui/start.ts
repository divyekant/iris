import { mount } from "svelte";
import "./tokens.css";
import "./base.css";
import App from "./App.svelte";
import { follow } from "./nav.svelte.ts";
import { fit } from "./screen.svelte.ts";

fit();
follow();
mount(App, { target: document.getElementById("app")! });
