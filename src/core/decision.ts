/** What a guard's check returns. Nothing means its children may open. */
export type Decision =
  { kind: "pending" } | { kind: "redirect"; to: string } | void;

/** It's too early to tell. The check runs again when the context changes. */
export function pending(): Decision {
  return { kind: "pending" };
}

/** Takes the place of the current history entry, so Back skips the guarded page. */
export function redirect(to: string): Decision {
  return { kind: "redirect", to };
}
