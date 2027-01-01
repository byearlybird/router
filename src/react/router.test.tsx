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

  const userPage = createPage({
    params: ["id"],
    readSearch: (raw) => ({
      tab: raw.tab === "logs" ? ("logs" as const) : ("info" as const),
    }),
    loader: async ({ params, search, signal }) => {
      calls.push(`${params.id} ${search.tab}`);
      signals[params.id] = signal;
      if (params.id === "slow") await slow.promise;
      if (params.id === "bad") throw new Error("boom");
      return `${params.id.toUpperCase()} ${search.tab}`;
    },
    component: () => <p>{userPage.useData()}</p>,
  });

  const router = createRouter({
    ...fallbacks,
    context: session,
    routes: [
      createPage({ component: () => <p>sign in</p> }).at("/sign-in"),
      createGuard(requireSession).wrap([
        createLayout({
          component: ({ children }) => <main>{children}</main>,
        }).wrap([
          createPage({ component: () => <p>home</p> }).at("/"),
          usersLayout.wrap([
            createPage({ component: () => <p>no user</p> }).at("/users"),
            userPage.at("/users/:id"),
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
  expect(router.href(USER, { params: { id: 1 } })).toBe("/users/1");
  expect(
    router.href(USER, { params: { id: "a b" }, search: { tab: "logs" } }),
  ).toBe("/users/a%20b?tab=logs");
  expect(
    router.href(USER, { params: { id: "a" }, search: { tab: undefined } }),
  ).toBe("/users/a");
  stop();
});

test("wraps a page in its layouts, with their data and the page's params", async () => {
  const { router, html, stop } = createUsersApp();
  expect(html()).toBe("<main><p>home</p></main>");
  router.push(USER, { params: { id: "a" }, search: { tab: "logs" } });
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
    router.push(USER, { params: { id }, search: { tab } });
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
  router.push(USER, { params: { id: "slow" } });
  expect(html()).toBe("<main><p>home</p></main>");
  expect(router.$view.get()).toMatchObject({ kind: "ready", isLoading: true });

  router.push(USER, { params: { id: "b" } });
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

test("tells the path of the page that's up", async () => {
  const { router, session, slow, stop } = createUsersApp();
  expect(router.$path.get()).toBe("/");

  router.push(USER, { params: { id: "slow" } });
  await settle();
  expect(router.$path.get()).toBe("/");
  slow.resolve();
  await settle();
  expect(router.$path.get()).toBe(USER);

  router.push("/users");
  await settle();
  router.push(USER, { params: { id: "bad" } });
  await settle();
  expect(router.$path.get()).toBe(USER);

  session.set("loading");
  expect(router.$path.get()).toBeUndefined();
  session.set("signed-out");
  await settle();
  expect(router.$path.get()).toBe("/sign-in");

  history.pushState(null, "", "/nope");
  window.dispatchEvent(new window.Event("popstate"));
  await settle();
  expect(router.$path.get()).toBeUndefined();
  stop();
});

test("checks guards before anything loads", async () => {
  const { router, html, session, calls, stop } = createUsersApp();
  session.set("loading");
  router.push(USER, { params: { id: "a" } });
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
  router.push(USER, { params: { id: "a" } });
  await settle();
  expect(calls.splice(0)).toEqual(["list", "a info"]);

  session.set("signed-in");
  await settle();
  expect(calls).toEqual([]);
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
        createPage({
          loader: ({ signal }) => {
            pageSignal = signal;
            return new Promise<string>((_, reject) => {
              signal.addEventListener("abort", () => reject(signal.reason));
            });
          },
          component: () => null,
        }).at("/"),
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

  const userPage = createPage({
    params: ["id"],
    readSearch: (raw) => ({ tab: raw.tab ?? "info" }),
    loader: async ({ params, search }) => `${params.id} ${search.tab}`,
    component: UserPage,
  });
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
      createPage({ component: () => null }).at("/"),
      createPage({
        component: () => <UserPage params={{ id: "" }} search={{ tab: "" }} />,
      }).at("/outside"),
      teamLayout.wrap([
        createPage({
          params: ["teamId"],
          component: ({ params }) => params.teamId,
        }).at("/teams/:teamId"),
        userPage.at("/teams/:teamId/users/:id"),
      ]),
    ],
  });
  return { router, loaded, teamLayout, userPage, ...start(router) };
}

test("loads a layout again only when a param it lists changes", async () => {
  const { router, loaded, html, stop } = createTeamsApp();
  router.push("/teams/:teamId", { params: { teamId: "a" } });
  await settle();
  router.push("/teams/:teamId/users/:id", { params: { teamId: "a", id: 1 } });
  await settle();
  expect(html()).toStartWith('<main title="A">');
  expect(loaded).toEqual(["a"]);

  router.push("/teams/:teamId/users/:id", { params: { teamId: "b", id: 1 } });
  await settle();
  expect(html()).toStartWith('<main title="B">');
  expect(loaded).toEqual(["a", "b"]);
  stop();
});

test("gives a page's component its data, and the data of the layouts around it", async () => {
  const { router, html, stop } = createTeamsApp();
  router.push("/teams/:teamId/users/:id", {
    params: { teamId: "a", id: 1 },
    search: { tab: "logs" },
  });
  await settle();
  expect(html()).toBe('<main title="A">1 logs,A,1,logs</main>');

  router.push("/outside");
  expect(html()).toBe(
    "<p>Error: useData() was called outside the page UserPage</p>",
  );
  stop();
});

test("goes back to the guarded URL after signing in", async () => {
  const session = createStore<Session>("signed-out");
  const router = createRouter({
    ...fallbacks,
    context: session,
    routes: [
      createPage({ component: () => null }).at("/"),
      createGuard(
        ({
          context,
          search,
        }: {
          context: Session;
          search: { from?: string };
        }) =>
          context === "signed-in" ? redirect(search.from ?? "/") : undefined,
      ).wrap([createPage({ component: () => "sign in" }).at("/sign-in")]),
      createGuard(({ context, url }: { context: Session; url: string }) =>
        context === "signed-out"
          ? redirect(`/sign-in?from=${encodeURIComponent(url)}`)
          : undefined,
      ).wrap([
        createPage({
          params: ["id"],
          readSearch: (raw) => raw,
          component: ({ params, search }) => `${params.id} ${search.tab}`,
        }).at("/users/:id"),
      ]),
    ],
  });
  const { html, stop } = start(router);
  router.push("/users/:id", { params: { id: "a b" }, search: { tab: "x&y" } });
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
        createPage({ component: () => <p>home</p> }).at("/"),
        createPage({ component: Crash }).at("/crash"),
        createPage({
          readSearch: (raw) => {
            if (raw.q === "bad") throw new Error("search");
            return raw;
          },
          component: () => null,
        }).at("/search"),
        createLayout({
          loader: async () => load("inner"),
          component: ({ children }) => <section>{children}</section>,
        }).wrap([
          createPage({
            loader: async () => load("page"),
            component: () => <p>page</p>,
          }).at("/page"),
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

  router.push("/search", { search: { q: "bad" } });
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
  // Rendering again doesn't clear it.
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
  const homePage = createPage({
    loader: () => reply(),
    component: () => <p>{homePage.useData()}</p>,
  });
  const router = createRouter({
    ...fallbacks,
    routes: [homePage.at("/")],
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
      }).wrap([createPage({ component: () => null }).at("/")]),
      createGuard(() => redirect("/")).wrap([
        createPage({ component: () => null }).at("/other"),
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

test("shows a page at several paths, with the params it lists", async () => {
  const seen: object[] = [];
  const userPage = createPage({
    params: ["id", "database?"],
    loader: ({ params }) => {
      seen.push(params);
    },
    component: ({ params }) => params.database ?? "no database",
  });
  const router = createRouter({
    ...fallbacks,
    routes: [
      createPage({ component: () => null }).at("/"),
      userPage.at("/users/:id"),
      userPage.at("/users/:id/databases/:database"),
      userPage.at("/teams/:teamId/:id/:database?"),
    ],
  });
  const { html, stop } = start(router);
  router.push("/users/:id", { params: { id: 1 } });
  expect(html()).toBe("no database");
  router.push("/users/:id/databases/:database", {
    params: { id: 1, database: "a" },
  });
  expect(html()).toBe("a");
  router.push("/teams/:teamId/:id/:database?", {
    params: { teamId: "x", id: 2 },
  });
  expect(html()).toBe("no database");
  // The page doesn't list this param, so it doesn't load again.
  router.push("/teams/:teamId/:id/:database?", {
    params: { teamId: "y", id: 2 },
  });
  stop();
  expect(seen).toStrictEqual([
    { id: "1" },
    { id: "1", database: "a" },
    { id: "2" },
  ]);
});

test("serves the app under a base that its paths, guards and redirects leave out", async () => {
  history.replaceState(null, "", "/app/users/a?tab=x");
  const session = createStore<Session>("signed-out");
  const router = createRouter({
    ...fallbacks,
    context: session,
    base: "/app",
    routes: [
      createPage({ component: () => null }).at("/"),
      createGuard(
        ({
          context,
          search,
        }: {
          context: Session;
          search: { from?: string };
        }) =>
          context === "signed-in" ? redirect(search.from ?? "/") : undefined,
      ).wrap([createPage({ component: () => "sign in" }).at("/sign-in")]),
      createGuard(({ context, url }: { context: Session; url: string }) =>
        context === "signed-out"
          ? redirect(`/sign-in?from=${encodeURIComponent(url)}`)
          : undefined,
      ).wrap([
        createPage({
          params: ["id"],
          readSearch: (raw) => raw,
          component: ({ params, search }) => `${params.id} ${search.tab}`,
        }).at("/users/:id"),
      ]),
    ],
  });
  const { html, stop } = start(router);
  await settle();
  expect(html()).toBe("sign in");
  expect(location.pathname + location.search).toBe(
    "/app/sign-in?from=%2Fusers%2Fa%3Ftab%3Dx",
  );

  session.set("signed-in");
  await settle();
  expect(html()).toBe("a x");
  expect(location.pathname + location.search).toBe("/app/users/a?tab=x");
  expect(router.$path.get()).toBe("/users/:id");
  expect(router.href("/users/:id", { params: { id: "b" } })).toBe(
    "/app/users/b",
  );

  stop();
});

test("matches the base itself, and nothing outside it", async () => {
  async function open(url: string) {
    history.replaceState(null, "", url);
    const router = createRouter({
      ...fallbacks,
      base: "/app",
      routes: [createPage({ component: () => "home" }).at("/")],
    });
    const { html, stop } = start(router);
    await settle();
    const shown = html();
    stop();
    return shown;
  }
  expect(await open("/app")).toBe("home");
  expect(await open("/app/")).toBe("home");
  expect(await open("/")).toBe("<p>not found</p>");
});

test("refuses a base that no URL could start with", () => {
  expect(() =>
    createRouter({ ...fallbacks, base: "app/", routes: [] }),
  ).toThrow("The base app/ must start with a slash and not end with one");
});

test("refuses two pages with the same path", () => {
  expect(() =>
    createRouter({
      ...fallbacks,
      routes: [
        createPage({ component: () => null }).at("/a"),
        createPage({ component: () => null }).at("/a"),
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
  // @ts-expect-error A param is missing here too.
  router.href(USER, { search: { tab: "logs" } });
  // @ts-expect-error Not this path's param.
  router.href(USER, { params: { name: "a" } });
  // @ts-expect-error Not a tab.
  router.href(USER, { params: { id: 1 }, search: { tab: "nope" } });
  // @ts-expect-error This page reads no search.
  router.href("/", { search: { tab: "logs" } });
  // @ts-expect-error Not a page.
  router.href("/nope");
  // @ts-expect-error Not a page, so it's never up.
  expect<"/nope" | undefined>(router.$path.get()).toBeUndefined();
  // @ts-expect-error The page doesn't list this param.
  createPage({ params: ["id"], component: ({ params }) => params.name });
  // @ts-expect-error The data is a string.
  teamLayout.useData().name.toFixed();
  // @ts-expect-error The data is a string.
  userPage.useData().toFixed();
  // @ts-expect-error A page without a loader has no data.
  createPage({ component: () => null })
    .useData()
    .toString();
  createPage({
    params: ["id"],
    // @ts-expect-error The page doesn't list this param.
    loader: ({ params }) => params.name,
    component: () => null,
  });
  createPage({
    params: ["id"],
    loader: () => 1,
    // @ts-expect-error The page doesn't list the param that the component needs.
    component: ({ params }: { params: { name: string } }) => params.name,
  });
  createPage({
    params: ["tab?"],
    // @ts-expect-error The param may be missing.
    component: ({ params }) => params.tab.length,
  });
  // @ts-expect-error The path doesn't have the param that the page lists.
  userPage.at("/users");
  // @ts-expect-error The path names it differently.
  userPage.at("/users/:userId");
  // @ts-expect-error The param is optional in this path.
  userPage.at("/users/:id?");
  createPage({
    // @ts-expect-error The component needs a search that this doesn't give.
    readSearch: (raw) => ({ query: raw.query }),
    component: ({ search }: { search: { tab: string } }) => search.tab,
  });
  createPage({
    // @ts-expect-error Every Set has the same JSON, so a change to it would load nothing.
    readSearch: (raw) => ({ tags: new Set(raw.tags?.split(",")) }),
    component: () => null,
  });
  createPage({
    readSearch: (raw) => ({ tags: raw.tags?.split(","), since: new Date(0) }),
    component: ({ search }) => search.tags?.length,
  });
  // @ts-expect-error The page reads no search.
  createPage({
    loader: () => 1,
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
  teamLayout.wrap([
    userPage.at("/teams/:teamId/users/:id"),
    createPage({ component: () => null }).at("/users"),
  ]);
  // @ts-expect-error Nor here, inside a guard.
  teamLayout.wrap([
    createGuard(() => {}).wrap([createPage({ component: () => null }).at("/")]),
  ]);
  // @ts-expect-error The param is optional in this page.
  teamLayout.wrap([
    createPage({ component: () => null }).at("/teams/:teamId?"),
  ]);
  createRouter({
    ...fallbacks,
    context: createStore(1),
    routes: [
      // @ts-expect-error The guard checks a session, not a number.
      createGuard(requireSession).wrap([
        createPage({ component: () => null }).at("/"),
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
