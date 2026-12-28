import "./test-dom";
import { beforeEach, expect, test } from "bun:test";
import type { ComponentType, ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import {
  createGuard,
  createLayout,
  createPage,
  createRouter,
  ErrorBoundary,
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

  const usersLayout = createLayout({
    loader: async () => {
      calls.push("list");
      return ["a", "b"];
    },
    component: UsersLayout,
  });
  function UsersLayout({
    params,
    children,
  }: {
    params: { id?: string };
    children: ReactNode;
  }) {
    const users = usersLayout.useData();
    return (
      <section title={`${params.id ?? "none"} of ${users.join()}`}>
        {children}
      </section>
    );
  }

  const userPage = createPage(
    "/users/:id",
    (raw) => ({
      tab: raw.tab === "logs" ? ("logs" as const) : ("info" as const),
    }),
    {
      loader: async ({ params, search, signal }) => {
        calls.push(`${params.id} ${search.tab}`);
        signals[params.id] = signal;
        if (params.id === "slow") await slow.promise;
        if (params.id === "bad") throw new Error("boom");
        return `${params.id.toUpperCase()} ${search.tab}`;
      },
      component: () => <p>{userPage.useData()}</p>,
    },
  );

  const router = createRouter({
    ...fallbacks,
    context: session,
    routes: [
      createPage("/sign-in", { component: () => <p>sign in</p> }),
      createGuard(requireSession).wrap([
        createLayout({
          component: ({ children }) => <main>{children}</main>,
        }).wrap([
          createPage("/", { component: () => <p>home</p> }),
          usersLayout.wrap([
            createPage("/users", { component: () => <p>no user</p> }),
            userPage,
          ]),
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
      createLayout({
        loader: () => {
          throw new Error("boom");
        },
        component: ({ children }) => children,
      }).wrap([
        createPage("/", {
          loader: ({ signal }) => {
            pageSignal = signal;
            return new Promise<string>((_, reject) => {
              signal.addEventListener("abort", () => reject(signal.reason));
            });
          },
          component: () => null,
        }),
      ]),
    ],
  });
  const { html, stop } = start(router);
  expect(html()).toBe("<p>Error: boom</p>");
  expect(pageSignal!.aborted).toBe(true);
  // An unhandled rejection would fail this test.
  await settle();
  stop();
});

function createTeamsApp() {
  const loaded: string[] = [];

  const teamLayout = createLayout({
    params: ["teamId"],
    loader: async ({ params }) => {
      loaded.push(Object.values(params).join());
      return { name: params.teamId.toUpperCase() };
    },
    component: TeamLayout,
  });
  function TeamLayout({ children }: { children: ReactNode }) {
    return <main title={teamLayout.useData().name}>{children}</main>;
  }

  const userPage = createPage(
    "/teams/:teamId/users/:id",
    (raw) => ({ tab: raw.tab ?? "info" }),
    {
      loader: async ({ params, search }) => `${params.id} ${search.tab}`,
      component: UserPage,
    },
  );
  function UserPage({
    params,
    search,
  }: {
    params: { id: string };
    search: { tab: string };
  }) {
    const user = userPage.useData();
    const team = teamLayout.useData();
    // Types that depend on the data mustn't make the page's own type depend on itself.
    return user && [user, team.name, params.id, search.tab].join();
  }

  const router = createRouter({
    ...fallbacks,
    routes: [
      createPage("/", { component: () => null }),
      createPage("/outside", {
        component: () => <UserPage params={{ id: "" }} search={{ tab: "" }} />,
      }),
      teamLayout.wrap([
        createPage("/teams/:teamId", {
          component: ({ params }) => params.teamId,
        }),
        userPage,
      ]),
    ],
  });
  return { router, loaded, teamLayout, userPage, ...start(router) };
}

test("loads a layout again only when a param it lists changes", async () => {
  const { router, loaded, html, stop } = createTeamsApp();
  router.push("/teams/:teamId", { teamId: "a" });
  await settle();
  router.push("/teams/:teamId/users/:id", { teamId: "a", id: 1 });
  await settle();
  expect(html()).toStartWith('<main title="A">');
  expect(loaded).toEqual(["a"]);

  router.push("/teams/:teamId/users/:id", { teamId: "b", id: 1 });
  await settle();
  expect(html()).toStartWith('<main title="B">');
  expect(loaded).toEqual(["a", "b"]);
  stop();
});

test("gives a page's component its data, and the data of the layouts around it", async () => {
  const { router, html, stop } = createTeamsApp();
  router.push(
    "/teams/:teamId/users/:id",
    { teamId: "a", id: 1 },
    { tab: "logs" },
  );
  await settle();
  expect(html()).toBe('<main title="A">1 logs,A,1,logs</main>');

  router.push("/outside");
  expect(html()).toBe(
    "<p>Error: useData() was called outside the page /teams/:teamId/users/:id</p>",
  );
  stop();
});

test("goes back to the guarded URL after signing in", async () => {
  const session = createStore<Session>("signed-out");
  const router = createRouter({
    ...fallbacks,
    context: session,
    routes: [
      createPage("/", { component: () => null }),
      createGuard(
        ({
          context,
          search,
        }: {
          context: Session;
          search: { from?: string };
        }) =>
          context === "signed-in" ? redirect(search.from ?? "/") : undefined,
      ).wrap([createPage("/sign-in", { component: () => "sign in" })]),
      createGuard(({ context, url }: { context: Session; url: string }) =>
        context === "signed-out"
          ? redirect(`/sign-in?from=${encodeURIComponent(url)}`)
          : undefined,
      ).wrap([
        createPage("/users/:id", (raw) => raw, {
          component: ({ params, search }) => `${params.id} ${search.tab}`,
        }),
      ]),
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
      createLayout({
        loader: async () => load("outer"),
        component: ({ children }) => (
          <main>
            <ErrorBoundary fallback={Fallback}>{children}</ErrorBoundary>
          </main>
        ),
      }).wrap([
        createPage("/", { component: () => <p>home</p> }),
        createPage("/crash", { component: Crash }),
        createPage(
          "/search",
          (raw) => {
            if (raw.q === "bad") throw new Error("search");
            return raw;
          },
          { component: () => null },
        ),
        createLayout({
          loader: async () => load("inner"),
          component: ({ children }) => <section>{children}</section>,
        }).wrap([
          createPage("/page", {
            loader: async () => load("page"),
            component: () => <p>page</p>,
          }),
        ]),
      ]),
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
  const homePage = createPage("/", {
    loader: () => reply(),
    component: () => <p>{homePage.useData()}</p>,
  });
  const router = createRouter({
    ...fallbacks,
    routes: [homePage],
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
      createGuard(({ context }: { context: Mode }) => {
        if (context === "throw") throw new Error("boom");
        return redirect(context === "self" ? "/" : "/other");
      }).wrap([createPage("/", { component: () => null })]),
      createGuard(() => redirect("/")).wrap([
        createPage("/other", { component: () => null }),
      ]),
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
      createPage("/", { component: () => null }),
      createPage("/users/:tab?", {
        loader: ({ params }) => {
          seen = params;
        },
        component: () => null,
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
      routes: [
        createPage("/a", { component: () => null }),
        createPage("/a", { component: () => null }),
      ],
    }),
  ).toThrow("Two pages have the path /a");
});

/** Never runs: `bun check` fails if one of these stops being an error. */
function _typeErrors(
  { router }: ReturnType<typeof createUsersApp>,
  { teamLayout, userPage }: ReturnType<typeof createTeamsApp>,
) {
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
  createPage("/users/:id", { component: ({ params }) => params.name });
  // @ts-expect-error The data is a string.
  teamLayout.useData().name.toFixed();
  // @ts-expect-error The data is a string.
  userPage.useData().toFixed();
  // @ts-expect-error A page without a loader has no data.
  createPage("/", { component: () => null })
    .useData()
    .toString();
  createPage("/users/:id", {
    // @ts-expect-error Not this path's param.
    loader: ({ params }) => params.name,
    component: () => null,
  });
  createPage("/users/:id", {
    loader: () => 1,
    // @ts-expect-error This path doesn't have the param that the component needs.
    component: ({ params }: { params: { name: string } }) => params.name,
  });
  createPage("/users", {
    loader: () => 1,
    // @ts-expect-error The page reads no search.
    component: ({ search }: { search: { tab: string } }) => search.tab,
  });
  createLayout({
    params: ["teamId"],
    // @ts-expect-error The layout doesn't list this param.
    loader: ({ params }) => params.id,
    component: () => null,
  });
  createLayout({
    // @ts-expect-error A param that isn't listed may be missing.
    component: ({ params }) => params.id.length,
  });
  // @ts-expect-error Not every page inside has the param.
  teamLayout.wrap([userPage, createPage("/users", { component: () => null })]);
  // @ts-expect-error Nor here, inside a guard.
  teamLayout.wrap([
    createGuard(() => {}).wrap([createPage("/", { component: () => null })]),
  ]);
  // @ts-expect-error The param is optional in this page.
  teamLayout.wrap([createPage("/teams/:teamId?", { component: () => null })]);
  createRouter({
    ...fallbacks,
    context: createStore(1),
    routes: [
      // @ts-expect-error The guard checks a session, not a number.
      createGuard(requireSession).wrap([
        createPage("/", { component: () => null }),
      ]),
    ],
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
    routes: [
      // @ts-expect-error There's no context for the guard to check.
      createLayout({ component: () => null }).wrap([
        createGuard(requireSession).wrap([]),
      ]),
    ],
  });
}
