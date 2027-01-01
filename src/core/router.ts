import {
  createRouter as createUrlRouter,
  getPagePath,
} from "@nanostores/router";
import type { PageNode, PagesIn, PathParams, TreeNode } from "./tree";
import {
  createView,
  isPageView,
  type Route,
  type Store,
  type View,
} from "./view";

type LinkParams<Path extends string> = {
  [Name in keyof PathParams<Path>]: PathParams<Path>[Name] | number;
};

type LinkSearch<Page> =
  Page extends PageNode<any, infer Search>
    ? keyof Search extends never
      ? Record<string, never>
      : Partial<Search>
    : never;

type LinkArgs<Page, Path extends string> =
  {} extends PathParams<Path>
    ? [options?: { params?: LinkParams<Path>; search?: LinkSearch<Page> }]
    : [options: { params: LinkParams<Path>; search?: LinkSearch<Page> }];

type LinkFunction<Pages extends PageNode, Result> = <
  Path extends Pages["path"],
>(
  path: Path,
  ...args: LinkArgs<Extract<Pages, { path: Path }>, Path>
) => Result;

type LinkOptions = { params?: object; search?: object };

export type CoreRouter<Pages extends PageNode> = {
  /** For an `<a>`. The router handles clicks on it without loading the page again. */
  href: LinkFunction<Pages, string>;
  push: LinkFunction<Pages, void>;
  /** Like `push`, but takes the place of the current history entry. */
  replace: LinkFunction<Pages, void>;
  /**
   * Checks, loads and renders the current page again, and keeps it up meanwhile. If that fails, the
   * page stays as it was and this rejects, so that the page can say so.
   */
  refresh: () => Promise<void>;
  /**
   * The path of the page that's up, or that failed, as it's declared, such as `/teams/:teamId`. It
   * changes once the next page is ready. `undefined` while nothing is up yet, and when no page
   * matches. To mark the current link, read it with `useSyncExternalStore`.
   */
  $path: Store<Pages["path"] | undefined>;
  /** What `Routes` shows. */
  $view: Store<View>;
};

export type CoreOptions<Nodes, Context> = {
  /**
   * Passed to every guard. When `get` returns something new, everything is checked, loaded and
   * rendered again, so return the same object until it changes.
   */
  context?: Store<Context>;
  /**
   * Where the app is served when that isn't the root, such as `/app`. Only the browser's URLs and
   * what `href` returns have it: paths, guards' `url` and redirects are written without it.
   */
  base?: string;
  routes: Nodes;
};

/** Everything about a router but showing it, which each framework does its own way. */
export function createCoreRouter<const Nodes extends readonly TreeNode[]>({
  context = { get: () => undefined, subscribe: () => () => {} },
  base = "",
  routes: nodes,
}: CoreOptions<Nodes, unknown>): {
  router: CoreRouter<PagesIn<Nodes[number]>>;
  /** Like `refresh`, but shows an error if that fails. */
  retry: () => void;
} {
  const isBaseValid =
    base === "" || (base.startsWith("/") && !base.endsWith("/"));
  if (!isBaseValid) {
    throw new Error(
      `The base ${base} must start with a slash and not end with one`,
    );
  }
  const routes = collectRoutes(nodes);
  // A route is named by its path, which links are built from, and matched with the base.
  const patterns: Record<string, string> = Object.fromEntries(
    [...routes.keys()].map((path) => [path, base + path]),
  );
  const $url = createUrlRouter(patterns);
  const { $view, refresh, retry } = createView($url, context, routes, base);

  function href(
    path: string,
    { params, search = {} }: LinkOptions = {},
  ): string {
    const given = Object.entries(search).filter(
      ([, value]) => value !== undefined,
    );
    return getPagePath($url, path, params as {}, Object.fromEntries(given));
  }

  const subscribe = (listener: () => void) => $view.listen(() => listener());

  const router = {
    href,
    push: (path: string, options?: LinkOptions) =>
      $url.open(href(path, options)),
    replace: (path: string, options?: LinkOptions) =>
      $url.open(href(path, options), true),
    refresh,
    $path: { get: () => shownPath($view.get()), subscribe },
    $view: { get: () => $view.get(), subscribe },
  };
  return { router: router as CoreRouter<PagesIn<Nodes[number]>>, retry };
}

function shownPath(view: View): string | undefined {
  return isPageView(view) ? view.path : undefined;
}

/** Each page's route by its path, in the order they're declared. */
function collectRoutes(nodes: readonly TreeNode[]): Map<string, Route> {
  const routes = new Map<string, Route>();

  function visit(node: TreeNode, around: Omit<Route, "page">) {
    switch (node.kind) {
      case "page":
        if (routes.has(node.path)) {
          throw new Error(`Two pages have the path ${node.path}`);
        }
        routes.set(node.path, { ...around, page: node });
        return;
      case "guard": {
        const guards = [...around.guards, node];
        for (const child of node.children) visit(child, { ...around, guards });
        return;
      }
      case "layout": {
        const layouts = [...around.layouts, node];
        for (const child of node.children) visit(child, { ...around, layouts });
        return;
      }
      default:
        node satisfies never;
    }
  }

  for (const node of nodes) visit(node, { guards: [], layouts: [] });
  return routes;
}
