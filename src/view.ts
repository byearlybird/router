import type { Page, Router as UrlRouter } from "@nanostores/router";
import { atom, onMount, type ReadableAtom } from "nanostores";
import type { ReactNode } from "react";
import type { Decision } from "./decision";
import type { GuardNode, LayoutNode, PageNode } from "./tree";

const MAX_REDIRECTS = 10;

/** A value that says when it may have changed. Any state library can provide one. */
export type Store<Value> = {
  get: () => Value;
  /** Returns a function that stops listening. */
  subscribe: (listener: () => void) => () => void;
};

/** A page with everything around it, outermost first. */
export type Route = {
  guards: GuardNode[];
  layouts: LayoutNode[];
  page: PageNode;
};

export type View =
  | { kind: "pending" }
  | { kind: "not-found" }
  | { kind: "error"; error: unknown }
  | {
      kind: "ready";
      /** The next page is loading. This one stays up until it's ready. */
      isLoading: boolean;
      params: Record<string, string>;
      /** The outermost first. */
      layouts: { node: LayoutNode; data: unknown }[];
      /** What the page rendered. */
      content: ReactNode;
    };

/** A run of a layout's loader or a page's render, kept while its node stays up with the same key. */
type Load = {
  node: LayoutNode | PageNode;
  key: string;
  controller: AbortController;
  state:
    | { kind: "loading"; done: Promise<void> }
    | { kind: "loaded"; result: unknown };
};

/** Works out what to show from the URL and the context, for as long as something listens. */
export function createView(
  $url: UrlRouter<Record<string, string>>,
  context: Store<unknown>,
  routes: ReadonlyMap<string, Route>,
): { $view: ReadableAtom<View>; refresh: () => Promise<void> } {
  const $view = atom<View>({ kind: "pending" });
  let loads: Load[] = [];
  /** Identifies the latest update, so that earlier ones can tell they're stale. */
  let latest = {};
  let redirectCount = 0;
  /** Where the page that's up came from. The URL moves on while the next one loads. */
  let shownUrl: Page<Record<string, string>> | undefined;

  function show(view: View) {
    redirectCount = 0;
    $view.set(view);
  }

  /** Keeps these loads, and aborts the rest. */
  function keepLoads(kept: Load[]) {
    for (const load of loads) {
      if (!kept.includes(load)) load.controller.abort();
    }
    loads = kept;
  }

  function fail(error: unknown) {
    keepLoads([]);
    show({ kind: "error", error });
  }

  async function update(handleError = fail): Promise<void> {
    const current = (latest = {});

    const url = $url.get();
    if (!url) {
      keepLoads([]);
      return show({ kind: "not-found" });
    }

    const { guards, layouts, page } = routes.get(url.route)!;
    const params = withoutMissing(url.params);

    try {
      const decision = firstDecision(guards, context.get());
      if (decision) {
        keepLoads([]);
        $view.set({ kind: "pending" });
        if (decision.kind === "redirect") {
          // Waits for the navigation that led here to reach the history. Otherwise this would
          // replace the entry before it.
          queueMicrotask(() => {
            if (current === latest) follow(decision.to);
          });
        }
        return;
      }

      const search = page.readSearch(url.search);
      const layoutLoads = layouts.map((node) => ({
        node,
        load: reuseOrStart(node, "", (signal) => node.loader?.({ signal })),
      }));
      const pageLoad = reuseOrStart(
        page,
        JSON.stringify([params, search]),
        (signal) => page.render({ params, search, signal }),
      );
      keepLoads([...layoutLoads.map(({ load }) => load), pageLoad]);

      const waiting = loads.flatMap(({ state }) =>
        state.kind === "loading" ? state.done : [],
      );
      if (waiting.length > 0) {
        const view = $view.get();
        $view.set(
          view.kind === "ready"
            ? { ...view, isLoading: true }
            : { kind: "pending" },
        );
        await Promise.all(waiting);
        if (current !== latest) return;
      }

      shownUrl = url;
      show({
        kind: "ready",
        isLoading: false,
        params,
        layouts: layoutLoads.map(({ node, load }) => ({
          node,
          data: resultOf(load),
        })),
        content: resultOf(pageLoad) as ReactNode,
      });
    } catch (error) {
      if (current === latest) handleError(error);
    }
  }

  function follow(to: string) {
    const from = $url.get();
    redirectCount += 1;
    if (redirectCount <= MAX_REDIRECTS) $url.open(to, true);
    if ($url.get() !== from) return;
    show({
      kind: "error",
      error: new Error(`Guards keep redirecting, last to ${to}`),
    });
  }

  /** Reuses the node's last load if its key is the same, even if it's unfinished. */
  function reuseOrStart(
    node: Load["node"],
    key: string,
    start: (signal: AbortSignal) => unknown,
  ): Load {
    const previous = loads.find((load) => load.node === node);
    if (previous?.key === key) return previous;

    const controller = new AbortController();
    const result = start(controller.signal);
    const load: Load = {
      node,
      key,
      controller,
      state: { kind: "loaded", result },
    };
    // Tracked from the start, so that it aborts if a later one throws.
    loads.push(load);
    if (result instanceof Promise) {
      const done = result.then((result: unknown) => {
        load.state = { kind: "loaded", result };
      });
      // `update` reports a failure when it waits for this. If a later load throws first, it never
      // does, and aborting this one would otherwise be an unhandled rejection.
      done.catch(() => {});
      load.state = { kind: "loading", done };
    }
    return load;
  }

  function updateFromScratch() {
    keepLoads([]);
    void update();
  }

  async function refresh() {
    keepLoads([]);
    const view = $view.get();
    const isPageUp = view.kind === "ready" && shownUrl === $url.get();
    if (!isPageUp) return update();

    await update((error) => {
      keepLoads([]);
      show({ ...view, isLoading: false });
      throw error;
    });
  }

  onMount($view, () => {
    let checkedContext = context.get();
    const stopListening = [
      $url.listen(() => void update()),
      context.subscribe(() => {
        // The store may hold more than the context, and tell of changes to the rest.
        const newContext = context.get();
        if (Object.is(newContext, checkedContext)) return;
        checkedContext = newContext;
        updateFromScratch();
      }),
    ];
    void update();
    return () => {
      latest = {};
      keepLoads([]);
      for (const stop of stopListening) stop();
    };
  });

  return { $view, refresh };
}

function resultOf({ state }: Load): unknown {
  return state.kind === "loaded" ? state.result : undefined;
}

function firstDecision(guards: GuardNode[], context: unknown): Decision {
  for (const guard of guards) {
    const decision = guard.check({ context });
    if (decision) return decision;
  }
}

/** Nano Stores Router gives an optional param that's missing as an empty string. */
function withoutMissing(params: object): Record<string, string> {
  return Object.fromEntries(
    Object.entries(params).filter(([, value]) => value !== ""),
  );
}
