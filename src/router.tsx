import { useStore } from "@nanostores/react";
import {
  createRouter as createUrlRouter,
  getPagePath,
} from "@nanostores/router";
import type { ComponentType, ReactNode } from "react";
import {
  ErrorBoundary,
  ShownContext,
  type ErrorFallback,
} from "./error-boundary";
import type { PageNode, PagesIn, PathParams, TreeNode } from "./tree";
import { createView, type Route, type Store, type View } from "./view";

type LinkParams<Path extends string> = {
  [Name in keyof PathParams<Path>]: PathParams<Path>[Name] | number;
};

type LinkSearch<Page> =
  Page extends PageNode<any, infer Search>
    ? keyof Search extends never
      ? Record<string, never>
      : Partial<Search>
    : never;

/** Params can be left out when the path doesn't require any. */
type LinkArgs<Page, Path extends string> =
  {} extends PathParams<Path>
    ? [params?: LinkParams<Path>, search?: LinkSearch<Page>]
    : [params: LinkParams<Path>, search?: LinkSearch<Page>];

type LinkFunction<Pages extends PageNode, Result> = <
  Path extends Pages["path"],
>(
  path: Path,
  ...args: LinkArgs<Extract<Pages, { path: Path }>, Path>
) => Result;

export type Router<Pages extends PageNode> = {
  /** Renders the current page inside its layouts. */
  Routes: ComponentType;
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
  /** What `Routes` shows. */
  $view: Store<View>;
};

/** When several pages match a URL, the first wins: put `/users/new` before `/users/:id`. */
export function createRouter<
  const Nodes extends readonly TreeNode<NoInfer<Context>>[],
  Context = undefined,
>(options: {
  /**
   * Passed to every guard. When `get` returns something new, everything is checked, loaded and
   * rendered again, so return the same object until it changes.
   */
  context?: Store<Context>;
  routes: Nodes;
  notFound: ComponentType;
  /** Replaces the whole page, layouts included, when anything throws outside an `ErrorBoundary`. */
  error: ErrorFallback;
  /** Shown until the first page is ready. Nothing by default. */
  pending?: ComponentType;
}): Router<PagesIn<Nodes[number]>> {
  const routes = collectRoutes(options.routes);
  const paths: Record<string, string> = Object.fromEntries(
    [...routes.keys()].map((path) => [path, path]),
  );
  const $url = createUrlRouter(paths);
  const { $view, refresh, retry } = createView(
    $url,
    options.context ?? { get: () => undefined, subscribe: () => () => {} },
    routes,
  );

  const { notFound: NotFound, error, pending: Pending } = options;

  function Routes(): ReactNode {
    const view = useStore($view);
    // Loading the next page changes the view, but not its layouts, so boundaries wait for the page.
    const id = "layouts" in view ? view.layouts : view;
    return (
      <ShownContext value={{ id, retry }}>
        <ErrorBoundary fallback={error}>{renderView(view)}</ErrorBoundary>
      </ShownContext>
    );
  }

  function renderView(view: View): ReactNode {
    switch (view.kind) {
      case "pending":
        return Pending ? <Pending /> : null;
      case "not-found":
        return <NotFound />;
      case "error":
        return wrapInLayouts(view, <Throw error={view.error} />);
      case "ready":
        return wrapInLayouts(view, view.content);
      default:
        return view satisfies never;
    }
  }

  function href(path: string, params?: object, search: object = {}): string {
    const given = Object.entries(search).filter(
      ([, value]) => value !== undefined,
    );
    return getPagePath($url, path, params as {}, Object.fromEntries(given));
  }

  return {
    Routes,
    href,
    push: (path: string, params?: object, search?: object) =>
      $url.open(href(path, params, search)),
    replace: (path: string, params?: object, search?: object) =>
      $url.open(href(path, params, search), true),
    refresh,
    $view: {
      get: () => $view.get(),
      subscribe: (listener: () => void) => $view.listen(() => listener()),
    },
  } as Router<PagesIn<Nodes[number]>>;
}

/** Hands an error from loading to the nearest boundary, as if a component had thrown it. */
function Throw({ error }: { error: unknown }): ReactNode {
  throw error;
}

/** From the innermost out. */
function wrapInLayouts(
  { layouts, params }: Extract<View, { kind: "ready" | "error" }>,
  content: ReactNode,
): ReactNode {
  let wrapped = content;
  for (const { node, data } of layouts.toReversed()) {
    const Layout = node.component;
    wrapped = (
      <Layout params={params} data={data}>
        {wrapped}
      </Layout>
    );
  }
  return wrapped;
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
