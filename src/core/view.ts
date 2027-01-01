import {
  getPagePath,
  type Page,
  type Router as UrlRouter,
} from "@nanostores/router";
import { atom, onMount, type ReadableAtom } from "nanostores";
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
  /** `error` takes the place of the page, or of the layout that failed and what's inside it. */
  | ({ kind: "error"; error: unknown } & Surroundings)
  /** `content` is what the page rendered. */
  | ({ kind: "ready"; content: unknown } & Surroundings);

type Surroundings = {
  /** The next page is loading. This one stays up until it's ready. */
  isLoading: boolean;
  /** The page's, as it's declared. */
  path: string;
  params: Record<string, string>;
  /** The outermost first. A new array each time something is shown. */
  layouts: { node: LayoutNode; data: unknown }[];
};

/** A view that shows a page, or the error in place of one. */
export type PageView = Extract<View, { kind: "ready" | "error" }>;

export function isPageView(view: View): view is PageView {
  return view.kind === "ready" || view.kind === "error";
}

/** Identifies what's shown. Stays the same while the next page loads, and when a refresh fails. */
export function shownId(view: View): unknown {
  return isPageView(view) ? view.layouts : view;
}

/** A run of a layout's loader or a page's render, kept while its node stays up with the same key. */
type Load = {
  node: LayoutNode | PageNode;
  /** Missing when working it out failed. */
  key?: string;
  controller: AbortController;
  state: { kind: "loading"; done: Promise<Settled> } | Settled;
};

type Settled =
  { kind: "loaded"; result: unknown } | { kind: "failed"; error: unknown };

type LoadPlan = {
  key: object;
  start: (signal: AbortSignal) => unknown;
};

type ErrorView = Extract<View, { kind: "error" }>;

/** Works out what to show from the URL and the context, for as long as something listens. */
export function createView(
  $url: UrlRouter<Record<string, string>>,
  context: Store<unknown>,
  routes: ReadonlyMap<string, Route>,
  base: string,
): {
  $view: ReadableAtom<View>;
  refresh: () => Promise<void>;
  retry: () => void;
} {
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

  function keepLoads(kept: Load[]) {
    for (const load of loads) {
      if (!kept.includes(load)) load.controller.abort();
    }
    loads = kept;
  }

  async function update(
    showError: (view: ErrorView) => void = show,
  ): Promise<void> {
    const current = (latest = {});

    const url = $url.get();
    if (!url) {
      keepLoads([]);
      return show({ kind: "not-found" });
    }

    const { guards, layouts, page } = routes.get(url.route)!;
    const params = withoutMissing(url.params);

    let decision: Decision;
    try {
      decision = firstDecision(guards, {
        context: context.get(),
        url: getPagePath($url, url, url.search).slice(base.length) + url.hash,
        search: url.search,
      });
    } catch (error) {
      keepLoads([]);
      return showError(errorView(error, page.path, params));
    }
    if (decision) {
      keepLoads([]);
      $view.set({ kind: "pending" });
      if (decision.kind === "redirect") {
        const { to } = decision;
        // Waits for the navigation that led here to reach the history. Otherwise this would
        // replace the entry before it.
        queueMicrotask(() => {
          if (current === latest) follow(to, page.path);
        });
      }
      return;
    }

    const layoutLoads = layouts.map((node) =>
      reuseOrStart(node, () => {
        const listedParams = pick(params, node.paramNames);
        return {
          key: listedParams,
          start: (signal) => node.loader?.({ params: listedParams, signal }),
        };
      }),
    );
    const pageLoad = reuseOrStart(page, () => {
      const listedParams = pick(params, page.paramNames);
      const search = page.readSearch(url.search);
      return {
        key: [listedParams, search],
        start: (signal) =>
          page.render({ params: listedParams, search, signal }),
      };
    });
    keepLoads([...layoutLoads, pageLoad]);

    if (loads.some(({ state }) => state.kind === "loading")) {
      const view = $view.get();
      $view.set(
        isPageView(view) ? { ...view, isLoading: true } : { kind: "pending" },
      );
    }

    // From the outermost in, so that an error is shown inside the layouts around it.
    const loadedLayouts: Surroundings["layouts"] = [];
    let content: unknown;
    for (const load of loads) {
      // Awaits only what's loading, so that what's ready shows at once.
      const state =
        load.state.kind === "loading" ? await load.state.done : load.state;
      if (current !== latest) return;
      if (state.kind === "failed") {
        keepLoads(loads.slice(0, loads.indexOf(load)));
        return showError(
          errorView(state.error, page.path, params, loadedLayouts),
        );
      }
      if (load.node.kind === "layout") {
        loadedLayouts.push({ node: load.node, data: state.result });
      } else {
        content = state.result;
      }
    }

    shownUrl = url;
    show({
      kind: "ready",
      isLoading: false,
      path: page.path,
      params,
      layouts: loadedLayouts,
      content,
    });
  }

  function follow(to: string, fromPath: string) {
    const from = $url.get();
    redirectCount += 1;
    if (redirectCount <= MAX_REDIRECTS) $url.open(base + to, true);
    if ($url.get() !== from) return;
    show(
      errorView(new Error(`Guards keep redirecting, last to ${to}`), fromPath),
    );
  }

  /** Reuses the node's last load if its key is the same, even if it's unfinished. */
  function reuseOrStart(node: Load["node"], plan: () => LoadPlan): Load {
    const controller = new AbortController();
    let key: string | undefined;
    try {
      const { key: rawKey, start } = plan();
      key = JSON.stringify(rawKey);
      const previous = loads.find(
        (load) => load.node === node && load.key === key,
      );
      if (previous) return previous;

      const result = start(controller.signal);
      const load: Load = {
        node,
        key,
        controller,
        state: { kind: "loaded", result },
      };
      if (result instanceof Promise) {
        const done = result.then(
          (result: unknown) => (load.state = { kind: "loaded", result }),
          (error: unknown) => (load.state = { kind: "failed", error }),
        );
        load.state = { kind: "loading", done };
      }
      return load;
    } catch (error) {
      return { node, key, controller, state: { kind: "failed", error } };
    }
  }

  function updateFromScratch() {
    keepLoads([]);
    void update();
  }

  async function refresh() {
    keepLoads([]);
    const view = $view.get();
    const isShownPageCurrent = view.kind === "ready" && shownUrl === $url.get();
    if (!isShownPageCurrent) return update();

    await update(({ error }) => {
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

  return { $view, refresh, retry: updateFromScratch };
}

function errorView(
  error: unknown,
  path: string,
  params: Record<string, string> = {},
  layouts: Surroundings["layouts"] = [],
): ErrorView {
  return { kind: "error", error, isLoading: false, path, params, layouts };
}

function firstDecision(
  guards: GuardNode[],
  args: Parameters<GuardNode["check"]>[0],
): Decision {
  for (const guard of guards) {
    const decision = guard.check(args);
    if (decision) return decision;
  }
}

function pick(
  params: Record<string, string>,
  names: readonly string[],
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(params).filter(([name]) => names.includes(name)),
  );
}

/** Nano Stores Router gives an optional param that's missing as an empty string. */
function withoutMissing(params: object): Record<string, string> {
  return Object.fromEntries(
    Object.entries(params).filter(([, value]) => value !== ""),
  );
}
