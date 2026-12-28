import {
  useSyncExternalStore,
  type ComponentType,
  type ReactNode,
} from "react";
import {
  createCoreRouter,
  type CoreOptions,
  type CoreRouter,
} from "../core/router";
import type { PageNode, PagesIn, TreeNode } from "../core/tree";
import { shownId, type View } from "../core/view";
import {
  ErrorBoundary,
  ShownContext,
  type ErrorFallback,
} from "./error-boundary";
import type { LayoutArgs } from "./layout";

export type Router<Pages extends PageNode> = CoreRouter<Pages> & {
  /** Renders the current page inside its layouts. */
  Routes: ComponentType;
};

/** When several pages match a URL, the first wins: put `/users/new` before `/users/:id`. */
export function createRouter<
  const Nodes extends readonly TreeNode<NoInfer<Context>>[],
  Context = undefined,
>(
  options: CoreOptions<Nodes, Context> & {
    notFound: ComponentType;
    /** Replaces the whole page, layouts included, when anything throws outside an `ErrorBoundary`. */
    error: ErrorFallback;
    /** Shown until the first page is ready. Nothing by default. */
    pending?: ComponentType;
  },
): Router<PagesIn<Nodes[number]>> {
  const { notFound: NotFound, error, pending: Pending } = options;
  const { router, retry } = createCoreRouter(options);
  const { $view } = router;

  function Routes(): ReactNode {
    const view = useSyncExternalStore($view.subscribe, $view.get, $view.get);
    return (
      <ShownContext value={{ id: shownId(view), retry }}>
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
        return wrapInLayouts(view, view.content as ReactNode);
      default:
        return view satisfies never;
    }
  }

  return { ...router, Routes };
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
    const args: LayoutArgs = { data, params, children: wrapped };
    wrapped = node.render(args) as ReactNode;
  }
  return wrapped;
}
