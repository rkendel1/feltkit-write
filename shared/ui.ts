/** How the screen words a refused or failed call. The server enforces access on every call. */
export function describe(error: unknown): string {
  const e = error as { code?: string; message?: string } | null;
  if (e?.code === "FORBIDDEN") return `Not allowed: ${e.message}`;
  if (e?.code === "UNAUTHORIZED") return "Sign in to continue.";
  if (e?.code === "CONFLICT") return e.message ?? "That changed elsewhere.";
  return e?.message ?? String(error);
}
