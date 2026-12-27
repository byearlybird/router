import { expect, test } from "bun:test";
import type { ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRouter, guard, layout, page, pending, redirect } from "./index";

// Without a DOM, the router starts at `/` and keeps no history.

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

function start(router: {
  $view: { subscribe: (listener: () => void) => () => void };
  Routes: ComponentType;
}) {
  return {
    stop: router.$view.subscribe(() => {}),
    html: () => renderToStaticMarkup(<router.Routes />),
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

test("aborts a layout's loader when its page throws at once", async () => {
  const router = createRouter({
    ...fallbacks,
    routes: [
      layout(
        {
          loader: ({ signal }) =>
            new Promise<string>((_, reject) => {
              signal.addEventListener("abort", () => reject(signal.reason));
            }),
          component: ({ children }) => children,
        },
        [
          page("/", () => {
            throw new Error("boom");
          }),
        ],
      ),
    ],
  });
  const { html, stop } = start(router);
  // An unhandled rejection would fail this test.
  await settle();
  expect(html()).toBe("<p>Error: boom</p>");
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
