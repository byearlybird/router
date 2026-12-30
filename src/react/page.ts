import { createElement } from "react";
import type {
  ListedParams,
  LoadArgs,
  PageNode,
  PathWith,
  ReadSearch,
  RequireJsonSafe,
} from "../core/tree";
import { createDataContext, type DataComponent, type WithData } from "./data";

type PageOptions<ParamName extends string, Search, Data> = {
  /**
   * The params that the page uses. Every path it's at must have them, except for the ones that end
   * in `?`, such as `"tab?"`, which may be missing.
   */
  params?: readonly ParamName[];
  /** Runs again when a param the page lists, the search or the router's context changes. */
  loader?: (
    args: LoadArgs<ListedParams<NoInfer<ParamName>>, NoInfer<Search>>,
  ) => Data | Promise<Data>;
  /** Shown once the loader is done. It and what's inside it read the data with `useData`. */
  component: DataComponent<{
    params: ListedParams<NoInfer<ParamName>>;
    // Inferred from here too. A component that calls `useData` is checked before `readSearch` is,
    // and would otherwise be compared with a search that isn't known yet.
    search: Search;
  }>;
};

type PageDeclaration<
  ParamName extends string,
  Search,
  Data,
> = WithData<Data> & {
  /** Gives the page a path in the router's tree. It can be at several. */
  at: <const Path extends `/${string}`>(
    path: PathWith<RequiredName<ParamName>, Path>,
  ) => PageNode<Path, Search>;
};

type RequiredName<ParamName extends string> = ParamName extends `${string}?`
  ? never
  : ParamName;

/** Declares a page. Its `at` puts it in the router's tree. */
export function createPage<
  const ParamName extends string = never,
  Data = undefined,
>(
  options: PageOptions<ParamName, {}, Data> & { readSearch?: undefined },
): PageDeclaration<ParamName, {}, Data>;
/** Declares a page. Its `at` puts it in the router's tree. */
export function createPage<
  const ParamName extends string = never,
  Search = {},
  Data = undefined,
>(
  options: PageOptions<ParamName, Search, Data> & {
    /**
     * Turns the query string into what the loader, the component and links to this page use as
     * `search`. Return plain data: the page loads again when its JSON changes.
     */
    readSearch: ReadSearch<Search> & RequireJsonSafe<Search>;
  },
): PageDeclaration<ParamName, Search, Data>;
export function createPage({
  params: listedNames = [],
  readSearch = () => ({}),
  loader,
  component,
}: PageOptions<string, any, unknown> & {
  readSearch?: ReadSearch<unknown>;
}): PageDeclaration<any, any, unknown> {
  const { provide, useData } = createDataContext<unknown>(
    `the page ${component.name}`,
  );
  const paramNames = listedNames.map((name) => name.replace(/\?$/, ""));
  return {
    useData,
    at: (path: any) => ({
      kind: "page",
      path,
      paramNames,
      readSearch,
      render: ({ params, search, signal }) => {
        const show = (data: unknown) =>
          provide(data, createElement(component, { params, search }));
        const result = loader?.({ params, search, signal });
        return result instanceof Promise ? result.then(show) : show(result);
      },
    }),
  };
}
