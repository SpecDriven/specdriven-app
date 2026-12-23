// A time in a table's cell, short: the issues list, and a plugin's rows
// through `@specdriven/client`.

/** "Sep 5, 14:02"; what is no date as it is, and nothing for nothing. */
export function formatWhen(iso: string | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}
