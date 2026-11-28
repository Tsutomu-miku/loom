import type { Run } from "./api";

export function reconcileRunRows(
  rows: Run[] | undefined,
  latest: Run | undefined,
  status: string,
) {
  if (!latest) return rows;
  return rows?.flatMap((row) =>
    row.run_id !== latest.run_id
      ? [row]
      : !status || latest.status === status
        ? [latest]
        : [],
  );
}
