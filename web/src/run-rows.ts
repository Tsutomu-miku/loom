import type { Run } from "./api";

const phase: Record<Run["status"], number> = {
  pending_approval: 0,
  queued: 1,
  running: 2,
  succeeded: 3,
  failed: 3,
  timed_out: 3,
  rejected: 3,
};

export function newerRun(previous: Run | undefined, incoming: Run): Run {
  return previous?.run_id === incoming.run_id &&
    phase[previous.status] > phase[incoming.status]
    ? previous
    : incoming;
}

export function reconcileRunRows(
  rows: Run[] | undefined,
  latest: Run | undefined,
  status: string,
) {
  if (!latest) return rows;
  return rows?.flatMap((row) => {
    if (row.run_id !== latest.run_id) return [row];
    const selected = newerRun(row, latest);
    return !status || selected.status === status ? [selected] : [];
  });
}
