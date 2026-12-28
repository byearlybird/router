import type { Page } from "@nanostores/router";
import {
  createElement,
  type ComponentClass,
  type ComponentType,
  type ReactNode,
} from "react";
import { createDataContext } from "./data";
import type { Decision } from "./decision";

type Simplify<T> = { [K in keyof T]: T[K] } & {};

/** `/teams/:teamId/:tab?` gives `{ teamId: string; tab?: string }`. */
export type PathParams<Path extends string> = Simplify<
  Page<{ page: Path }, "page">["params"]
>;

type ReadSearch<Search> = (raw: Record<string, string>) => Search;

type LoadArgs<Path extends string, Search> = {
  params: PathParams<Path>;
  search: Search;
  /** Aborts once the result is no longer wanted. */
  signal: AbortSignal;
};

type Render<Path extends string, Search> = (
  args: LoadArgs<Path, Search>,
) => ReactNode | Promise<ReactNode>;

export type PageNode<Path extends string = string, Search = any> = {
  kind: "page";
  path: Path;
  readSearch: ReadSearch<Search>;
  render: Render<Path, Search>;
};

/** What a guard can check. */
type GuardArgs<Context> = {
  context: Context;
  /** The path being opened, with its query string and hash. A `redirect` can lead back to it. */
  url: string;
  /** The query string's values. */
  search: Record<string, string>;
};

export type GuardNode<Context = any, Children = readonly TreeNode[]> = {
  kind: "guard";
  check: (args: GuardArgs<Context>) => Decision;
  children: Children;
};

export type LayoutNode<Children = readonly TreeNode[]> = {
  kind: "layout";
  /** The params its loader uses. */
  paramNames: readonly string[];
  loader?: (args: { params: any; signal: AbortSignal }) => unknown;
  render: (args: {
    data: unknown;
    params: Record<string, string>;
    children: ReactNode;
  }) => ReactNode;
  children: Children;
};

/** Any part of a tree whose guards can all check this context. */
export type TreeNode<Context = any> =
  | PageNode<any, any>
  | GuardNode<Context, readonly TreeNode<Context>[]>
  | LayoutNode<readonly TreeNode<Context>[]>;

/**
 * Every page inside a node. An invalid tree is typed as any tree at all, which holds itself, so
 * stopping there leaves only the error about what's invalid.
 */
export type PagesIn<Node> =
  Node extends PageNode<infer Path, infer Search>
    ? PageNode<Path, Search>
    : Node extends { children: infer Children extends readonly unknown[] }
      ? LayoutNode extends Children[number]
        ? PageNode
        : PagesIn<Children[number]>
      : never;

/** The paths inside that don't always have these params. One typed as any string is an error already. */
type PathsWithout<
  ParamName extends string,
  Path extends string,
> = Path extends unknown
  ? string extends Path
    ? never
    : PathParams<Path> extends Record<ParamName, string>
      ? never
      : Path
  : never;

/** Allows anything, or fails to compile with a message about the first problem. */
type RequireParams<
  ParamName extends string,
  Children extends readonly unknown[],
  Path extends string = PathsWithout<
    ParamName,
    PagesIn<Children[number]>["path"]
  >,
> = [Path] extends [never]
  ? unknown
  : `${Path} doesn't have every param that the layout lists`;

type PageContent = Render<any, any> | PageOptions<any, any, unknown>;

type WithData<Data> = {
  /**
   * What the loader returned, for any component inside. Declare the component in the same file, since
   * they refer to each other. Throws when used outside.
   */
  useData: () => Data;
};

/**
 * A component that can call `useData` on what it's declared with. What it returns isn't checked,
 * because that can depend on the data, whose type would then depend on itself.
 */
type DataComponent<Props> = ((props: Props) => any) | ComponentClass<Props>;

type PageOptions<Path extends string, Search, Data> = {
  /** Runs again when the params, the search or the router's context change. */
  loader: (args: LoadArgs<Path, Search>) => Data | Promise<Data>;
  /** Shown once the loader is done. */
  component: DataComponent<{
    params: PathParams<Path>;
    search: Search;
  }>;
};

/**
 * Declares a page by its full path, in one of two ways:
 *
 * - `render` fetches what the page needs and returns it. It isn't a component, so hooks belong in
 *   what it returns.
 * - `loader` fetches what the page needs, and `component` and what's inside it read that with
 *   `useData`.
 *
 * Either runs again when the params, the search or the router's context change. `readSearch` turns
 * the query string into what they and links to this page use as `search`.
 */
export function createPage<const Path extends `/${string}`>(
  path: Path,
  render: Render<Path, {}>,
): PageNode<Path, {}>;
export function createPage<const Path extends `/${string}`, Search>(
  path: Path,
  readSearch: ReadSearch<Search>,
  render: Render<Path, Search>,
): PageNode<Path, Search>;
export function createPage<const Path extends `/${string}`, Data>(
  path: Path,
  options: PageOptions<Path, {}, Data>,
): PageNode<Path, {}> & WithData<Data>;
export function createPage<const Path extends `/${string}`, Search, Data>(
  path: Path,
  readSearch: ReadSearch<Search>,
  options: PageOptions<Path, Search, Data>,
): PageNode<Path, Search> & WithData<Data>;
export function createPage(
  path: string,
  ...args: [PageContent] | [ReadSearch<unknown>, PageContent]
): PageNode & Partial<WithData<unknown>> {
  const [readSearch, content] =
    args.length === 2 ? args : [() => ({}), args[0]];
  const page = { kind: "page", path, readSearch } as const;
  if (typeof content === "function") return { ...page, render: content };

  const { loader, component } = content;
  const { provide, useData } = createDataContext<unknown>(`the page ${path}`);
  const render: Render<any, unknown> = ({ params, search, signal }) => {
    const show = (data: unknown) =>
      provide(data, createElement(component, { params, search }));
    const result = loader({ params, search, signal });
    return result instanceof Promise ? result.then(show) : show(result);
  };
  return { ...page, render, useData };
}

/**
 * Declares a check of whether the pages it wraps may open. Checks run before anything loads,
 * outermost first, and again whenever the context changes. They only decide what to show: the
 * server still has to check access.
 */
export function createGuard<Context>(
  check: (args: GuardArgs<Context>) => Decision,
): {
  wrap: <const Children extends readonly TreeNode[]>(
    children: Children,
  ) => GuardNode<Context, Children>;
} {
  return { wrap: (children) => ({ kind: "guard", check, children }) };
}

/**
 * Declares what goes around the pages it wraps. Its loader runs when one of them first opens, and
 * while moving between them, only when a param it lists changes. Each `wrap` loads on its own.
 */
export function createLayout<
  const ParamName extends string = never,
  Data = undefined,
>(options: {
  /** The params that the loader uses. Every page inside must have them in its path. */
  params?: readonly ParamName[];
  loader?: (args: {
    params: Record<NoInfer<ParamName>, string>;
    /** Aborts once the result is no longer wanted. */
    signal: AbortSignal;
  }) => Data | Promise<Data>;
  component: DataComponent<{
    /** The open page's, so the ones that aren't listed may be missing. */
    params: Record<NoInfer<ParamName>, string> &
      Partial<Record<string, string>>;
    children: ReactNode;
  }>;
}): WithData<Data> & {
  wrap: <const Children extends readonly TreeNode[]>(
    children: Children & RequireParams<ParamName, Children>,
  ) => LayoutNode<Children>;
} {
  const { params: paramNames = [], loader, component } = options;
  const { provide, useData } = createDataContext<Data>(
    `the layout ${component.name}`,
  );
  return {
    useData,
    wrap: (children) => ({
      kind: "layout",
      paramNames,
      loader,
      render: ({ data, params, children }) =>
        provide(
          data as Data,
          createElement(component as ComponentType<any>, { params }, children),
        ),
      children,
    }),
  };
}
