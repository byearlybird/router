import { Window } from "happy-dom";

// Tests import this first, because React and the router look for these as they load.
const window = new Window({ url: "http://localhost/" });
const { document, history, location } = window;
Object.assign(globalThis, { window, document, history, location });
