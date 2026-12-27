# @byearlybird/router

A router for React where the app is a tree of pages, guards and layouts, and links are typed from its paths. It's built on [Nano Stores Router](https://github.com/nanostores/router).

```tsx
import { createRouter, guard, layout, page } from "@byearlybird/router";

export const router = createRouter({
  context: { get: () => account.session, subscribe: account.subscribe },
  notFound: NotFound,
  error: ErrorPage,
  routes: [
    page("/sign-in", () => <SignIn />),
    guard(requireSession, [
      layout({ loader: listUsers, component: UsersLayout }, [
        page("/", () => <NoUserOpen />),
        page("/users/:id", async ({ params }) => (
          <UserPage user={await readUser(params.id)} />
        )),
      ]),
    ]),
  ],
});

<a href={router.href("/users/:id", { id })}>Open</a>;
```

- **What each part does:** the comments in `src/tree.ts` and `src/router.tsx`.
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

`bun run build` writes the package that gets published, with its own `package.json`, to `dist/`. Publishing a GitHub release tagged `v<version>` publishes it to npm through `.github/workflows/release.yml`; a pre-release goes out under the `next` tag.
