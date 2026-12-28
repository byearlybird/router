import {
  Component,
  createContext,
  useContext,
  type ComponentType,
  type ReactNode,
} from "react";

export type ErrorFallback = ComponentType<{
  error: unknown;
  retry: () => void;
}>;

/** What `Routes` tells the boundaries inside it. */
type Shown = {
  /** Changes when something new is shown, which is when boundaries try their children again. */
  id: unknown;
  /** Checks, loads and renders the current page again. */
  retry?: () => void;
};

export const ShownContext = createContext<Shown>({ id: undefined });

type BoundaryProps = {
  fallback: ErrorFallback;
  children: ReactNode;
};

/**
 * Shows `fallback` in place of its children when one of them throws, until the next page or a
 * successful `retry`. Around a layout's `children`, it also catches what the page or a layout
 * inside throws as it loads, and the layout stays up.
 */
export function ErrorBoundary(props: BoundaryProps): ReactNode {
  return <Catch {...props} shown={useContext(ShownContext)} />;
}

type CatchProps = BoundaryProps & { shown: Shown };

type CatchState = {
  /** Wrapped, because anything can be thrown, even `undefined`. */
  caught?: { error: unknown };
};

/** A class, because React has no hook for catching errors. */
class Catch extends Component<CatchProps, CatchState> {
  override state: CatchState = {};

  static getDerivedStateFromError(error: unknown): CatchState {
    return { caught: { error } };
  }

  override componentDidUpdate(previous: CatchProps, { caught }: CatchState) {
    const isSomethingNewShown = previous.shown.id !== this.props.shown.id;
    // An error that wasn't there before the update came from what's new, so it stays.
    if (caught && isSomethingNewShown) this.setState({ caught: undefined });
  }

  override render(): ReactNode {
    const { fallback: Fallback, children, shown } = this.props;
    const { caught } = this.state;
    if (!caught) return children;

    // Outside `Routes` there's nothing to load again, only the children to try again.
    const retry = shown.retry ?? (() => this.setState({ caught: undefined }));
    return <Fallback error={caught.error} retry={retry} />;
  }
}
