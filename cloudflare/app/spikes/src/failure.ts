// What a failed call answers with. The message goes back to the driver; the
// stack trace goes to the Worker's log, which `wrangler dev` prints, and never
// into a response — a habit worth keeping even in a spike that only ever
// listens on this machine.

export function failure(error: unknown): string {
  console.error(error);
  if (error instanceof Error) return error.message;
  // Something other than an Error was thrown: it has no stack, only its own text.
  return `threw ${String(error)}`;
}
