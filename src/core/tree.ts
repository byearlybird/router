import type { Page } from "@nanostores/router";
import type { Decision } from "./decision";

type Simplify<T> = { [K in keyof T]: T[K] } & {};

/** `/teams/:teamId/:tab?` gives `{ teamId: string; tab?: string }`. */
export type PathParams<Path extends string> = Simplify<
  Page<{ page: Path }, "page">["params"]
>;

export type ReadSearch<Search> = (raw: Record<string, string>) => Search;

/** `Value`, without what `JSON.stringify` flattens or refuses. */
type JsonSafe<Value> = Value extends
  | bigint
  | symbol
  | ReadonlySet<unknown>
  | ReadonlyMap<unknown, unknown>
  | ((...args: never) => unknown)
  ? never
  : Value extends { toJSON: unknown }
    ? Value
    : Value extends object
      ? { [Key in keyof Value]: JsonSafe<Value[Key]> }
      : Value;

/** Allows anything whose changes the JSON it's compared as shows, or fails to compile with a message. */
export type RequireJsonSafe<Search> = [Search] extends [JsonSafe<Search>]
  ? unknown
  : "readSearch must return plain data, such as an array in place of a Set";

/** `["id", "tab?"]` gives `{ id: string; tab?: string }`. */
export type ListedParams<ParamName extends string> = Simplify<
  {
    [Name in ParamName as Name extends `${string}?` ? never : Name]: string;
  } & {
    [
      Name in ParamName as Name extends `${infer Optional}?` ? Optional : never
    ]?: string;
  }
>;

export type LoadArgs<Params, Search> = {
  params: Params;
  search: Search;
  /** Aborts once the result is no longer wanted. */
  signal: AbortSignal;
};

export type PageNode<Path extends string = string, Search = any> = {
  kind: "page";
  path: Path;
  /** The params it uses. */
  paramNames: readonly string[];
  readSearch: ReadSearch<Search>;
  /** Loads what the page needs, and gives what its framework shows. */
  render: (args: LoadArgs<any, Search>) => unknown;
};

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
  /** Only its framework calls this, so only that knows what it takes and gives. */
  render: (args: any) => unknown;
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

/** The path itself, or a message if it doesn't always have these params. */
export type PathWith<ParamName extends string, Path extends string> = [
  PathsWithout<ParamName, Path>,
] extends [never]
  ? Path
  : `${Path} doesn't have every param that the page lists`;

/** Allows anything, or fails to compile with a message about the first problem. */
export type RequireParams<
  ParamName extends string,
  Children extends readonly unknown[],
  Path extends string = PathsWithout<
    ParamName,
    PagesIn<Children[number]>["path"]
  >,
> = [Path] extends [never]
  ? unknown
  : `${Path} doesn't have every param that the layout lists`;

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
