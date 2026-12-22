/** Query key of the project list; keys that start with it reload together with it. */
export const PROJECTS_KEY = ["projects"] as const;

const DAY_MS = 86_400_000;

/** How long a deleted project can still be restored. */
export function daysLeft(expiresAt: number, now = Date.now()): string {
  const days = Math.max(1, Math.ceil((expiresAt - now) / DAY_MS));
  return `${days} day${days === 1 ? "" : "s"} left`;
}
