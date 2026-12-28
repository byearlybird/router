import {
  createContext,
  createElement,
  useContext,
  type ComponentClass,
  type ReactNode,
} from "react";

export type WithData<Data> = {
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
export type DataComponent<Props> =
  ((props: Props) => any) | ComponentClass<Props>;

/** Not `undefined`, because a loader can return that. */
const missing = Symbol("missing");

/** Passes what a loader returned down to the components inside its page or layout. */
export function createDataContext<Data>(owner: string): {
  provide: (data: Data, children: ReactNode) => ReactNode;
  useData: () => Data;
} {
  const DataContext = createContext<Data | typeof missing>(missing);

  return {
    provide: (data, children) =>
      createElement(DataContext, { value: data }, children),
    useData: () => {
      const data = useContext(DataContext);
      if (data === missing) {
        throw new Error(`useData() was called outside ${owner}`);
      }
      return data;
    },
  };
}
