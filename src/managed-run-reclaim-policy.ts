export interface ManagedRunReclaimPolicy {
  startingStaleAfterMs: number;
  runningStaleAfterMs: number;
  failureWindowMs: number;
  maxInfrastructureFailures: number;
  supervisorRestartWindowMs: number;
  supervisorMaxRestarts: number;
}

export const DEFAULT_MANAGED_RUN_RECLAIM_POLICY: ManagedRunReclaimPolicy = {
  startingStaleAfterMs: 5 * 60_000,
  runningStaleAfterMs: 90 * 60_000,
  failureWindowMs: 60 * 60_000,
  maxInfrastructureFailures: 2,
  supervisorRestartWindowMs: 60_000,
  supervisorMaxRestarts: 5,
};

interface ManagedRunReclaimPolicyConfig {
  managedRuns?: Partial<ManagedRunReclaimPolicy>;
}

export function resolveManagedRunReclaimPolicy(input: {
  config?: ManagedRunReclaimPolicyConfig | null;
  env?: NodeJS.ProcessEnv;
} = {}): ManagedRunReclaimPolicy {
  const config = input.config?.managedRuns ?? {};
  const env = input.env ?? process.env;

  return {
    startingStaleAfterMs: positiveNumber(
      envSeconds(env.AGENTRAIL_MANAGED_RUN_STARTING_STALE_SECONDS),
      positiveNumber(config.startingStaleAfterMs, DEFAULT_MANAGED_RUN_RECLAIM_POLICY.startingStaleAfterMs),
    ),
    runningStaleAfterMs: positiveNumber(
      envSeconds(env.AGENTRAIL_MANAGED_RUN_RUNNING_STALE_SECONDS),
      positiveNumber(config.runningStaleAfterMs, DEFAULT_MANAGED_RUN_RECLAIM_POLICY.runningStaleAfterMs),
    ),
    failureWindowMs: positiveNumber(
      envSeconds(env.AGENTRAIL_MANAGED_RUN_FAILURE_WINDOW_SECONDS),
      positiveNumber(config.failureWindowMs, DEFAULT_MANAGED_RUN_RECLAIM_POLICY.failureWindowMs),
    ),
    maxInfrastructureFailures: positiveInteger(
      envInteger(env.AGENTRAIL_MANAGED_RUN_MAX_INFRA_FAILURES),
      positiveInteger(config.maxInfrastructureFailures, DEFAULT_MANAGED_RUN_RECLAIM_POLICY.maxInfrastructureFailures),
    ),
    supervisorRestartWindowMs: positiveNumber(
      envSeconds(env.AGENTRAIL_LOCAL_RUNNER_RESTART_WINDOW_SECONDS),
      positiveNumber(config.supervisorRestartWindowMs, DEFAULT_MANAGED_RUN_RECLAIM_POLICY.supervisorRestartWindowMs),
    ),
    supervisorMaxRestarts: positiveInteger(
      envInteger(env.AGENTRAIL_LOCAL_RUNNER_MAX_RESTARTS),
      positiveInteger(config.supervisorMaxRestarts, DEFAULT_MANAGED_RUN_RECLAIM_POLICY.supervisorMaxRestarts),
    ),
  };
}

function envSeconds(value: string | undefined): number | undefined {
  if (value === undefined || value.trim().length === 0) {
    return undefined;
  }
  const seconds = Number(value);
  return Number.isFinite(seconds) ? seconds * 1000 : undefined;
}

function envInteger(value: string | undefined): number | undefined {
  if (value === undefined || value.trim().length === 0) {
    return undefined;
  }
  const parsed = Number(value);
  return Number.isInteger(parsed) ? parsed : undefined;
}

function positiveNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : fallback;
}

function positiveInteger(value: unknown, fallback: number): number {
  return Number.isInteger(value) && Number(value) > 0
    ? Number(value)
    : fallback;
}
