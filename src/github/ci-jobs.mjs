import { ghJson } from "./gh.mjs";

export function seconds(start, end) {
  const ms = Date.parse(end) - Date.parse(start);
  return ms >= 0 ? ms / 1000 : null;
}

export function attemptJobs(base, id, attempt, flags = []) {
  const path = `${base}/runs/${id}/attempts/${attempt}/jobs?per_page=100`;
  return ghJson(["api", path, ...flags, "--paginate", "--slurp"]).flatMap((page) => page.jobs);
}
