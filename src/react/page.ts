import { createElement } from "react";
import type { LoadArgs, PageNode, PathParams, ReadSearch } from "../core/tree";
import { createDataContext, type DataComponent, type WithData } from "./data";

type PageOptions<Path extends string, Search, Data> = {
  /** Runs again when the params, the search or the router's context change. */
  loader?: (args: LoadArgs<Path, Search>) => Data | Promise<Data>;
  /** Shown once the loader is done. It and what's inside it read the data with `useData`. */
  component: DataComponent<{
    params: PathParams<Path>;
    search: Search;
  }>;
};

/**
 * Declares a page by its full path. `readSearch` turns the query string into what the loader, the
 * component and links to this page use as `search`.
 */
export function createPage<const Path extends `/${string}`, Data = undefined>(
  path: Path,
  options: PageOptions<Path, {}, Data>,
): PageNode<Path, {}> & WithData<Data>;
export function createPage<
  const Path extends `/${string}`,
  Search,
  Data = undefined,
>(
  path: Path,
  readSearch: ReadSearch<Search>,
  options: PageOptions<Path, Search, Data>,
): PageNode<Path, Search> & WithData<Data>;
export function createPage(
  path: string,
  ...args:
    | [PageOptions<any, any, unknown>]
    | [ReadSearch<unknown>, PageOptions<any, any, unknown>]
): PageNode & WithData<unknown> {
  const [readSearch, { loader, component }] =
    args.length === 2 ? args : [() => ({}), args[0]];
  const { provide, useData } = createDataContext<unknown>(`the page ${path}`);
  return {
    kind: "page",
    path,
    readSearch,
    render: ({ params, search, signal }) => {
      const show = (data: unknown) =>
        provide(data, createElement(component, { params, search }));
      const result = loader?.({ params, search, signal });
      return result instanceof Promise ? result.then(show) : show(result);
    },
    useData,
  };
}
