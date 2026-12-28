import { createElement, type ReactNode } from "react";
import type { LoadArgs, PageNode, PathParams, ReadSearch } from "../core/tree";
import { createDataContext, type DataComponent, type WithData } from "./data";

type Render<Path extends string, Search> = (
  args: LoadArgs<Path, Search>,
) => ReactNode | Promise<ReactNode>;

type PageContent = Render<any, any> | PageOptions<any, any, unknown>;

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
