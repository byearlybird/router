# Router

A router for React, published to npm as `@byearlybird/router`. `src/core` knows nothing about React, so that another framework could use it: `tree.ts` has the tree's nodes and their types, `view.ts` works out what to show from the URL and the context, and `router.ts` builds links. `src/react`, published as `@byearlybird/router/react`, declares pages and layouts and renders them.

## Tooling

- Use exclusively ESM.
- Use Bun for everything: `bun install`, `bun fmt`, `bun lint`, `bun check` and `bun test` are built in. No Node, npm, Vite, Vitest, ESLint, Prettier or `tsc`.
- `bun run build` writes the published package to `dist/`. The root `package.json` is private so that the source can't be published by mistake.
- Before committing: `bun fmt --check`, `bun lint --max-warnings=0`, `bun check`, `bun test` and `bun run build` all pass.

## Skills

- Writing or reviewing TypeScript: `writing-typescript`.
- Committing: `writing-commits`.
- Reviewing code: `code-review-guidelines`.

## Conventions

- Code is a liability, and this package is small on purpose. Before adding an option, node type or dependency, ask whether an app needs it today.
- Types are part of the API. When you change them, cover what should fail to compile in `_typeErrors` in `src/react/router.test.tsx`.
- Test through the public API, not `src/core`.
- Document an export with a comment where it's declared, since users see it in their editor.
