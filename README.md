# @byearlybird/router

A router for React where the app is a tree of pages, guards and layouts, and links are typed from its paths. It's built on [Nano Stores Router](https://github.com/nanostores/router).

```tsx
import { createGuard, createRouter } from "@byearlybird/router/react";
import { homePage } from "./home-page";
import { signInPage } from "./sign-in-page";
import { teamLayout } from "./team-layout";
import { teamPage } from "./team-page";
import { userPage } from "./user-page";

const requireSession = createGuard(checkSession);

export const router = createRouter({
  context: { get: () => account.session, subscribe: account.subscribe },
  notFound: NotFound,
  error: ErrorPage,
  routes: [
    signInPage.at("/sign-in"),
    requireSession.wrap([
      homePage.at("/"),
      teamLayout.wrap([
        teamPage.at("/teams/:teamId"),
        userPage.at("/teams/:teamId/users/:id"),
      ]),
    ]),
  ],
});

<a href={router.href("/teams/:teamId", { params: { teamId } })}>Open</a>;
```

`create…` declares something, `at` gives a page its path, and `wrap` puts pages inside a guard or a layout. So one file shows every path, and what's around it. A page or a layout gives what its `loader` returns to any component inside:

```tsx
// team-layout.tsx
export const teamLayout = createLayout({
  params: ["teamId"],
  loader: ({ params, signal }) => readTeam(params.teamId, signal),
  component: TeamLayout,
});

function TeamLayout({ children }: { children: ReactNode }) {
  const team = teamLayout.useData();
  return (
    <main>
      <h1>{team.name}</h1>
      {children}
    </main>
  );
}

// user-page.tsx
export const userPage = createPage({
  params: ["id"],
  loader: ({ params, signal }) => readUser(params.id, signal),
  component: UserPage,
});

function UserPage() {
  const user = userPage.useData();
  const team = teamLayout.useData();
  return (
    <p>
      {user.email} at {team.name}
    </p>
  );
}
```

- **Loading by param:** a layout's loader runs again only when a param it lists changes. Every page inside must have those params in its path.
- **Params:** a page can use only the params it lists, and each path it's at must have them. End one in `?`, such as `"tab?"`, if a path can go without it.
- **Where to put components:** a component that reads its own page's or layout's data goes in the same file, because the two refer to each other.
- **Serving under a path:** pass `base`, such as `/app`, to `createRouter`. Paths, guards and redirects are written without it, and `href` adds it.
- **Going back after signing in:** guards get the `url` being opened and its `search`, so one can redirect to `/sign-in?from=…`, and another around the sign-in page can redirect to `search.from`.
- **The current page:** `router.$path` holds the path of the page that's up, as in the tree. To mark the current link, read it with `useSyncExternalStore(router.$path.subscribe, router.$path.get)`.
- **Moving between params:** a page keeps its state when only its params change. To start it over, give what's inside a `key` from the param.
- **Errors:** put an `<ErrorBoundary fallback={…}>` around any part of a component. Around a layout's `children`, it also catches what fails to load inside, and the layout stays up. The router's `error` catches the rest.
- **What each part does:** the comments in `src/react`.
- **Splitting it up:** any part of the tree is a value, so it can live in its own file. Files that `router` imports can use it in components and event handlers, but not at the top level, where it may not exist yet.

## Development

[Bun](https://bun.com) 1.5 or later does everything:

```bash
bun install
bun fmt
bun lint
bun check
bun test
bun run build
```

`bun run build` writes the package that gets published, with its own `package.json`, to `dist/`. Merging a new version in `package.json` to `main` publishes it to npm through `.github/workflows/release.yml`, which then creates its tag and GitHub release. Don't push tags by hand.
