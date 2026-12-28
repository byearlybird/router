import {
  createContext,
  createElement,
  useContext,
  type ReactNode,
} from "react";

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
