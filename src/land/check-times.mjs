// Time with at least one queued request, not time when the host was idle.
export function capacityWait(waits) {
  if (!waits?.length || waits.some((w) => w.waitMs === null)) return null;
  let end = 0;
  let total = 0;
  for (const { startMs, waitMs } of waits.toSorted((a, b) => a.startMs - b.startMs)) {
    const next = startMs + waitMs;
    total += Math.max(0, next - Math.max(startMs, end));
    end = Math.max(end, next);
  }
  return total;
}

function sample({ row, metric }) {
  if (metric.reused || metric.outcome !== "passed" || !metric.context || !metric.round) return;
  const waits = row.capacity.filter((w) => w.phase === "check" && w.round === metric.round);
  if (waits.some((w) => !w.stepId)) return;
  const own = waits.filter((w) => w.stepId === metric.stepId);
  if (!own.length) return metric.durationMs;
  // A shared identifier cannot tell which parallel step paid the wait.
  if (
    row.metrics.filter((m) => m.round === metric.round && m.stepId === metric.stepId).length !== 1
  )
    return;
  const wait = capacityWait(own);
  if (wait !== null) return metric.durationMs - wait;
}

export function median(sorted) {
  const n = sorted.length;
  return (sorted[Math.floor((n - 1) / 2)] + sorted[Math.floor(n / 2)]) / 2;
}

export const seconds = (ms) => `${(ms / 1000).toFixed(3)}s`;

export function estimates(reports, log) {
  const steps = reports.filter(({ metric }) => metric.kind === "step");
  const groups = Map.groupBy(steps, ({ row, metric }) =>
    JSON.stringify([row.selection, metric.name, metric.context]),
  );
  let reused = 0;
  let covered = 0;
  let total = 0;
  for (const group of groups.values()) {
    const count = group.filter(({ metric }) => metric.reused).length;
    if (!count) continue;
    reused += count;
    const { row, metric } = group[0];
    const label = `${metric.name} [${row.selection}, ${metric.context ?? "no context"}]`;
    const samples = group
      .map(sample)
      .filter((ms) => ms > 0)
      .sort((a, b) => a - b);
    if (samples.length < 3) {
      log(`${label} baseline: insufficient data (n=${samples.length}, minimum=3)`);
      continue;
    }
    const baseline = median(samples);
    covered += count;
    total += count * baseline;
    log(
      `${label} baseline: median ${seconds(baseline)} (n=${samples.length}); estimated check time avoided: ${seconds(count * baseline)}`,
    );
  }
  if (!reused) return;
  log(`Estimated aggregate check time avoided: ${covered ? seconds(total) : "insufficient data"}`);
  log(
    `Estimated for ${covered} of ${reused} reused steps; ${reused - covered} insufficient data. Parallel checks can overlap.`,
  );
}
