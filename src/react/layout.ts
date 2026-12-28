import { createElement, type ComponentType, type ReactNode } from "react";
import type { LayoutNode, RequireParams, TreeNode } from "../core/tree";
import { createDataContext, type DataComponent, type WithData } from "./data";

/** What a layout's `render` takes. */
export type LayoutArgs = {
  data: unknown;
  params: Record<string, string>;
  children: ReactNode;
};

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
      render: ({ data, params, children }: LayoutArgs): ReactNode =>
        provide(
          data as Data,
          createElement(component as ComponentType<any>, { params }, children),
        ),
      children,
    }),
  };
}
