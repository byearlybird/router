import "./test-dom";
import { beforeEach, expect, test } from "bun:test";
import type { ComponentType } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import {
  createRouter,
  ErrorBoundary,
  guard,
  layout,
  page,
  pending,
  redirect,
} from "./index";

beforeEach(() => history.replaceState(null, "", "/"));

type Session = "loading" | "signed-in" | "signed-out";

const fallbacks = {
  notFound: () => <p>not found</p>,
  error: ({ error }: { error: unknown }) => <p>{String(error)}</p>,
  pending: () => <p>pending</p>,
};

function requireSession({ context }: { context: Session }) {
  if (context === "loading") return pending();
  if (context === "signed-out") return redirect("/sign-in");
}

/** Lets loaders and guards that have what they need finish. */
const settle = () => Bun.sleep(0);

/** Tells its listeners about every `set`, even to the same value. */
function createStore<Value>(value: Value) {
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set: (next: Value) => {
      value = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

function mount(App: ComponentType) {
  const container = document.createElement("div");
  // React listens for clicks here, and they only bubble in the document.
  document.body.append(container);
  // Errors are expected here, so React needn't log them.
  const root = createRoot(container, { onCaughtError: () => {} });
  return {
    html: () => {
      flushSync(() => root.render(<App />));
      return container.innerHTML;
    },
    retry: () => container.querySelector("button")!.click(),
    stop: () => {
      root.unmount();
      container.remove();
    },
  };
}

function start(router: {
  $view: { subscribe: (listener: () => void) => () => void };
  Routes: ComponentType;
}) {
  const stopListening = router.$view.subscribe(() => {});
  const mounted = mount(router.Routes);
  return {
    ...mounted,
    stop: () => {
      mounted.stop();
      stopListening();
    },
  };
}

function createUsersApp() {
  const calls: string[] = [];
  const signals: Record<string, AbortSignal> = {};
  const slow = Promise.withResolvers<void>();
  const session = createStore<Session>("signed-in");

  const router = createRouter({
    ...fallbacks,
    context: session,
    routes: [
      page("/sign-in", () => <p>sign in</p>),
      guard(requireSession, [
        layout({ component: ({ children }) => <main>{children}</main> }, [
          page("/", () => <p>home</p>),
          layout(
            {
              loader: async () => {
                calls.push("list");
                return ["a", "b"];
              },
              component: ({ data, params, children }) => (
                <section title={`${params.id ?? "none"} of ${data.join()}`}>
                  {children}
                </section>
              ),
            },
            [
              page("/users", () => <p>no user</p>),
              page(
                "/users/:id",
                (raw) => ({
                  tab:
                    raw.tab === "logs" ? ("logs" as const) : ("info" as const),
                }),
                async ({ params, search, signal }) => {
                  calls.push(`${params.id} ${search.tab}`);
                  signals[params.id] = signal;
                  if (params.id === "slow") await slow.promise;
                  if (params.id === "bad") throw new Error("boom");
                  return (
                    <p>
                      {params.id.toUpperCase()} {search.tab}
                    </p>
                  );
                },
              ),
            ],
          ),
        ]),
      ]),
    ],
  });

  return { router, session, calls, signals, slow, ...start(router) };
}

const USER = "/users/:id";

test("builds links from paths", () => {
  const { router, stop } = createUsersApp();
  expect(router.href("/")).toBe("/");
  expect(router.href(USER, { id: 1 })).toBe("/users/1");
  expect(router.href(USER, { id: "a b" }, { tab: "logs" })).toBe(
    "/users/a%20b?tab=logs",
  );
  expect(router.href(USER, { id: "a" }, { tab: undefined })).toBe("/users/a");
  stop();
});

test("wraps a page in its layouts, with their data and the page's params", async () => {
  const { router, html, stop } = createUsersApp();
  expect(html()).toBe("<main><p>home</p></main>");
  router.push(USER, { id: "a" }, { tab: "logs" });
  await settle();
  expect(html()).toBe(
    '<main><section title="a of a,b"><p>A logs</p></section></main>',
  );
  router.push("/users");
  expect(html()).toBe(
    '<main><section title="none of a,b"><p>no user</p></section></main>',
  );
  stop();
});

test("renders a page again only when its params or search change, and loads its layout once", async () => {
  const { router, calls, session, stop } = createUsersApp();
  const push = async (id: string, tab?: "info" | "logs") => {
    router.push(USER, { id }, { tab });
    await settle();
    return calls.splice(0);
  };
  expect(await push("a")).toEqual(["list", "a info"]);
  expect(await push("b")).toEqual(["b info"]);
  expect(await push("b", "logs")).toEqual(["b logs"]);

  await router.refresh();
  expect(calls.splice(0)).toEqual(["list", "b logs"]);

  session.set("signed-out");
  await settle();
  session.set("signed-in");
  expect(calls).toEqual([]);
  stop();
});

test("keeps the page up while the next loads, and drops what it no longer needs", async () => {
  const { router, html, calls, signals, slow, stop } = createUsersApp();
  router.push(USER, { id: "slow" });
  expect(html()).toBe("<main><p>home</p></main>");
  expect(router.$view.get()).toMatchObject({ kind: "ready", isLoading: true });

  router.push(USER, { id: "b" });
  expect(signals.slow!.aborted).toBe(true);
  // The layout was still loading too, but both pages need it.
  expect(calls).toEqual(["list", "slow info", "b info"]);
  await settle();
  slow.resolve();
  await settle();
  expect(html()).toContain("B info");
  expect(router.$view.get()).toMatchObject({ isLoading: false });
  stop();
});

test("checks guards before anything loads", async () => {
  const { router, html, session, calls, stop } = createUsersApp();
  session.set("loading");
  router.push(USER, { id: "a" });
  await settle();
  expect(html()).toBe("<p>pending</p>");

  session.set("signed-out");
  expect(html()).toBe("<p>pending</p>");
  await settle();
  expect(html()).toBe("<p>sign in</p>");
  expect(calls).toEqual([]);
  stop();
});

test("loads nothing again when the store changes but the context doesn't", async () => {
  const { router, session, calls, stop } = createUsersApp();
  router.push(USER, { id: "a" });
  await settle();
  expect(calls.splice(0)).toEqual(["list", "a info"]);

  session.set("signed-in");
  await settle();
  expect(calls).toEqual([]);
  stop();
});

test("shows an error until the next page", async () => {
  const { router, html, stop } = createUsersApp();
  router.push(USER, { id: "bad" });
  await settle();
  expect(html()).toBe("<p>Error: boom</p>");
  router.push("/");
  expect(html()).toBe("<main><p>home</p></main>");
  stop();
});

test("aborts what's inside a layout that fails", async () => {
  let pageSignal: AbortSignal | undefined;
  const router = createRouter({
    ...fallbacks,
    routes: [
      layout(
        {
          loader: () => {
            throw new Error("boom");
          },
          component: ({ children }) => children,
        },
        [
          page("/", ({ signal }) => {
            pageSignal = signal;
            return new Promise<string>((_, reject) => {
              signal.addEventListener("abort", () => reject(signal.reason));
            });
          }),
        ],
      ),
    ],
  });
  const { html, stop } = start(router);
  expect(html()).toBe("<p>Error: boom</p>");
  expect(pageSignal!.aborted).toBe(true);
  // An unhandled rejection would fail this test.
  await settle();
  stop();
});

test("loads a layout again only when its deps change", async () => {
  const loaded: string[] = [];
  const router = createRouter({
    ...fallbacks,
    routes: [
      page("/", () => null),
      layout(
        {
          loaderDeps: ({ params }) => ({ teamId: params.teamId }),
          loader: async ({ deps }) => {
            loaded.push(deps.teamId);
            return deps.teamId.toUpperCase();
          },
          component: ({ data, children }) => (
            <main title={data}>{children}</main>
          ),
        },
        [
          page("/teams/:teamId", ({ params }) => params.teamId),
          page("/teams/:teamId/users/:id", ({ params }) => params.id),
        ],
      ),
    ],
  });
  const { html, stop } = start(router);
  router.push("/teams/:teamId", { teamId: "a" });
  await settle();
  router.push("/teams/:teamId/users/:id", { teamId: "a", id: 1 });
  await settle();
  expect(html()).toBe('<main title="A">1</main>');
  expect(loaded).toEqual(["a"]);

  router.push("/teams/:teamId/users/:id", { teamId: "b", id: 1 });
  await settle();
  expect(html()).toBe('<main title="B">1</main>');
  expect(loaded).toEqual(["a", "b"]);
  stop();
});

test("goes back to the guarded URL after signing in", async () => {
  const session = createStore<Session>("signed-out");
  const router = createRouter({
    ...fallbacks,
    context: session,
    routes: [
      page("/", () => null),
      guard(
        ({
          context,
          search,
        }: {
          context: Session;
          search: { from?: string };
        }) =>
          context === "signed-in" ? redirect(search.from ?? "/") : undefined,
        [page("/sign-in", () => "sign in")],
      ),
      guard(
        ({ context, url }: { context: Session; url: string }) =>
          context === "signed-out"
            ? redirect(`/sign-in?from=${encodeURIComponent(url)}`)
            : undefined,
        [
          page(
            "/users/:id",
            (raw) => raw,
            ({ params, search }) => `${params.id} ${search.tab}`,
          ),
        ],
      ),
    ],
  });
  const { html, stop } = start(router);
  router.push("/users/:id", { id: "a b" }, { tab: "x&y" });
  await settle();
  expect(html()).toBe("sign in");

  session.set("signed-in");
  await settle();
  expect(html()).toBe("a b x&amp;y");
  expect(location.pathname + location.search).toBe("/users/a%20b?tab=x%26y");
  stop();
});

function createFailingApp() {
  const failing = new Set<string>();
  const calls: string[] = [];
  const load = (name: string) => {
    calls.push(name);
    if (failing.has(name)) throw new Error(name);
  };
  const Crash = () => {
    if (failing.has("render")) throw new Error("render");
    return <p>fine</p>;
  };
  const Fallback = ({
    error,
    retry,
  }: {
    error: unknown;
    retry: () => void;
  }) => <button onClick={retry}>{String(error)}</button>;

  const router = createRouter({
    ...fallbacks,
    routes: [
      layout(
        {
          loader: async () => load("outer"),
          component: ({ children }) => (
            <main>
              <ErrorBoundary fallback={Fallback}>{children}</ErrorBoundary>
            </main>
          ),
        },
        [
          page("/", () => <p>home</p>),
          page("/crash", () => <Crash />),
          page(
            "/search",
            (raw) => {
              if (raw.q === "bad") throw new Error("search");
              return raw;
            },
            () => null,
          ),
          layout(
            {
              loader: async () => load("inner"),
              component: ({ children }) => <section>{children}</section>,
            },
            [
              page("/page", async () => {
                load("page");
                return <p>page</p>;
              }),
            ],
          ),
        ],
      ),
    ],
  });
  return { router, failing, calls, ...start(router) };
}

test("shows what fails to load in the nearest boundary, inside the layouts around it", async () => {
  const { router, failing, calls, html, retry, stop } = createFailingApp();
  await settle();
  calls.length = 0;

  failing.add("page");
  router.push("/page");
  await settle();
  expect(html()).toBe("<main><button>Error: page</button></main>");
  expect(calls.splice(0)).toEqual(["inner", "page"]);

  router.push("/");
  expect(html()).toBe("<main><p>home</p></main>");

  failing.add("inner");
  router.push("/page");
  await settle();
  expect(html()).toBe("<main><button>Error: inner</button></main>");

  retry();
  expect(html()).toBe("<main><button>Error: inner</button></main>");
  failing.clear();
  retry();
  await settle();
  expect(html()).toBe("<main><section><p>page</p></section></main>");

  router.push("/search", {}, { q: "bad" });
  expect(html()).toBe("<main><button>Error: search</button></main>");

  failing.add("outer");
  retry();
  await settle();
  expect(html()).toBe("<p>Error: outer</p>");
  stop();
});

test("catches what throws as it renders, until a retry or the next page", async () => {
  const { router, failing, html, retry, stop } = createFailingApp();
  await settle();
  failing.add("render");
  router.push("/crash");
  expect(html()).toBe("<main><button>Error: render</button></main>");

  router.push("/");
  expect(html()).toBe("<main><p>home</p></main>");

  router.push("/crash");
  expect(html()).toContain("Error: render");
  failing.clear();
  // Still there until the retry has loaded.
  expect(html()).toContain("Error: render");
  retry();
  await settle();
  expect(html()).toBe("<main><p>fine</p></main>");
  stop();
});

test("tries a boundary's children again outside the router", () => {
  let isBroken = true;
  const Crash = () => {
    if (isBroken) throw new Error("boom");
    return "fine";
  };
  const { html, retry, stop } = mount(() => (
    <ErrorBoundary
      fallback={({ retry }) => <button onClick={retry}>retry</button>}
    >
      <Crash />
    </ErrorBoundary>
  ));
  expect(html()).toBe("<button>retry</button>");
  isBroken = false;
  retry();
  expect(html()).toBe("fine");
  stop();
});

test("keeps the page up when refreshing it fails", async () => {
  let reply = () => Promise.resolve("first");
  const router = createRouter({
    ...fallbacks,
    routes: [page("/", async () => <p>{await reply()}</p>)],
  });
  const { html, stop } = start(router);
  await settle();

  reply = () => Promise.reject(new Error("boom"));
  const interrupted = router.refresh();
  await expect(router.refresh()).rejects.toThrow("boom");
  await interrupted;
  expect(html()).toBe("<p>first</p>");
  expect(router.$view.get()).toMatchObject({ isLoading: false });

  reply = () => Promise.resolve("second");
  await router.refresh();
  expect(html()).toBe("<p>second</p>");
  stop();
});

test("shows an error when a guard throws or redirects forever", async () => {
  type Mode = "throw" | "self" | "loop";
  const mode = createStore<Mode>("throw");
  const router = createRouter({
    ...fallbacks,
    context: mode,
    routes: [
      guard(
        ({ context }: { context: Mode }) => {
          if (context === "throw") throw new Error("boom");
          return redirect(context === "self" ? "/" : "/other");
        },
        [page("/", () => null)],
      ),
      guard(() => redirect("/"), [page("/other", () => null)]),
    ],
  });
  const { html, stop } = start(router);
  expect(html()).toContain("boom");
  for (const next of ["self", "loop"] as const) {
    mode.set(next);
    await settle();
    expect(html()).toContain("Guards keep redirecting");
  }
  stop();
});

test("leaves out optional params that are missing", () => {
  let seen: object | undefined;
  const router = createRouter({
    ...fallbacks,
    routes: [
      page("/", () => null),
      page("/users/:tab?", ({ params }) => {
        seen = params;
        return null;
      }),
    ],
  });
  const { stop } = start(router);
  router.push("/users/:tab?");
  stop();
  expect(seen).toEqual({});
});

test("refuses two pages with the same path", () => {
  expect(() =>
    createRouter({
      ...fallbacks,
      routes: [page("/a", () => null), page("/a", () => null)],
    }),
  ).toThrow("Two pages have the path /a");
});

/** Never runs: `bun check` fails if one of these stops being an error. */
function _typeErrors({ router }: ReturnType<typeof createUsersApp>) {
  // @ts-expect-error A param is missing.
  router.href(USER);
  // @ts-expect-error Not this path's param.
  router.href(USER, { name: "a" });
  // @ts-expect-error Not a tab.
  router.href(USER, { id: 1 }, { tab: "nope" });
  // @ts-expect-error This page reads no search.
  router.href("/", {}, { tab: "logs" });
  // @ts-expect-error Not a page.
  router.href("/nope");
  // @ts-expect-error Not this path's param.
  page("/users/:id", ({ params }) => params.name);
  layout(
    {
      // @ts-expect-error No page inside has this param.
      component: ({ params }) => params.name,
    },
    [page("/users/:id", () => null)],
  );
  layout(
    {
      // @ts-expect-error The component expects a string.
      loader: () => 1,
      component: ({ data }: { data: string }) => data,
    },
    [],
  );
  layout(
    {
      // @ts-expect-error Not every page inside has this param.
      loaderDeps: ({ params }) => params.id.length,
      component: () => null,
    },
    [page("/users", () => null), page("/users/:id", () => null)],
  );
  layout(
    {
      // @ts-expect-error The param is optional in one of the pages.
      loaderDeps: ({ params }) => params.id.length,
      component: () => null,
    },
    [page("/a/:id", () => null), page("/b/:id?", () => null)],
  );
  layout(
    {
      loaderDeps: ({ params }) => ({ id: params.id }),
      // @ts-expect-error The param is a string.
      loader: ({ deps }) => deps.id.toFixed(),
      component: () => null,
    },
    [guard(() => {}, [page("/users/:id", () => null)])],
  );
  createRouter({
    ...fallbacks,
    context: createStore(1),
    // @ts-expect-error The guard checks a session, not a number.
    routes: [guard(requireSession, [page("/", () => null)])],
  });
  createRouter({
    ...fallbacks,
    // @ts-expect-error The router couldn't tell when it changes.
    context: { get: () => 1 },
    routes: [],
  });
  // @ts-expect-error Only the router sets what it shows.
  router.$view.set({ kind: "pending" });
  createRouter({
    ...fallbacks,
    // @ts-expect-error There's no context for the guard to check.
    routes: [layout({ component: () => null }, [guard(requireSession, [])])],
  });
}
