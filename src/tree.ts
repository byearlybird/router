import type { Page } from "@nanostores/router";
import type { ComponentType, ReactNode } from "react";
import type { Decision } from "./decision";

type Simplify<T> = { [K in keyof T]: T[K] } & {};

/** `/teams/:teamId/:tab?` gives `{ teamId: string; tab?: string }`. */
export type PathParams<Path extends string> = Simplify<
  Page<{ page: Path }, "page">["params"]
>;

type ReadSearch<Search> = (raw: Record<string, string>) => Search;

type Render<Path extends string, Search> = (args: {
  params: PathParams<Path>;
  search: Search;
  /** Aborts once the result is no longer wanted. */
  signal: AbortSignal;
}) => ReactNode | Promise<ReactNode>;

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
  loaderDeps?: (args: { params: any }) => unknown;
  loader?: (args: { deps: any; signal: AbortSignal }) => unknown;
  component: ComponentType<any>;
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

type KeysOfAny<Union> = Union extends unknown ? keyof Union : never;

/** The open page's params, which are optional unless every page has them. */
type ParamsOfAny<Children extends readonly unknown[]> = ParamsInUnion<
  PathParams<PagesIn<Children[number]>["path"]>
>;

type ParamsInUnion<Params> = Simplify<
  { [Name in KeysOfAny<Params>]?: string } & Pick<Params, keyof Params>
>;

/**
 * Declares a page by its full path. `render` fetches what the page needs and returns it. It isn't a
 * component, so hooks belong in what it returns. It runs again when the params, the search or the
 * router's context change.
 *
 * `readSearch` turns the query string into what `render` and links to this page use as `search`.
 */
export function page<const Path extends `/${string}`>(
  path: Path,
  render: Render<Path, {}>,
): PageNode<Path, {}>;
export function page<const Path extends `/${string}`, Search>(
  path: Path,
  readSearch: ReadSearch<Search>,
  render: Render<Path, Search>,
): PageNode<Path, Search>;
export function page(
  path: string,
  ...options: [Render<any, any>] | [ReadSearch<unknown>, Render<any, any>]
): PageNode {
  const [readSearch, render] =
    options.length === 2 ? options : [() => ({}), options[0]];
  return { kind: "page", path, readSearch, render };
}

/**
 * Checks whether its children may open. Checks run before anything loads, parents first, and again
 * whenever the context changes. They only decide what to show: the server still has to check access.
 */
export function guard<Context, const Children extends readonly TreeNode[]>(
  check: (args: GuardArgs<Context>) => Decision,
  children: Children,
): GuardNode<Context, Children> {
  return { kind: "guard", check, children };
}

/**
 * Wraps its children. Its loader runs when one of them first opens, and while moving between them,
 * only when its `loaderDeps` change.
 */
export function layout<
  const Children extends readonly TreeNode[],
  Data = undefined,
  Deps = undefined,
>(
  options: {
    /**
     * Picks the params that the loader uses, which it gets as `deps`. They're compared as JSON.
     * Return only what it uses, because it runs again when any of them change.
     */
    loaderDeps?: (args: { params: ParamsOfAny<Children> }) => Deps;
    loader?: (args: {
      deps: Deps;
      signal: AbortSignal;
    }) => Data | Promise<Data>;
    component: ComponentType<{
      data: Data;
      params: ParamsOfAny<Children>;
      children: ReactNode;
    }>;
  },
  children: Children,
): LayoutNode<Children> {
  return { kind: "layout", ...options, children };
}
