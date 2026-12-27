/** Run an asynchronous check with live capacity notices. Pass env to the child. */
export function withCapacityProgress<T>(
  run: (env: NodeJS.ProcessEnv) => Promise<T>,
  options?: { env?: NodeJS.ProcessEnv; report?: (line: string) => void },
): Promise<T>;
