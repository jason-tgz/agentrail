import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_MANAGED_RUN_RECLAIM_POLICY,
  resolveManagedRunReclaimPolicy,
} from "../src/managed-run-reclaim-policy.ts";

test("resolveManagedRunReclaimPolicy returns conservative defaults", () => {
  const policy = resolveManagedRunReclaimPolicy({});

  assert.deepEqual(policy, DEFAULT_MANAGED_RUN_RECLAIM_POLICY);
});

test("resolveManagedRunReclaimPolicy accepts millisecond config overrides", () => {
  const policy = resolveManagedRunReclaimPolicy({
    config: {
      managedRuns: {
        startingStaleAfterMs: 1_000,
        runningStaleAfterMs: 2_000,
        failureWindowMs: 3_000,
        maxInfrastructureFailures: 4,
        supervisorRestartWindowMs: 5_000,
        supervisorMaxRestarts: 6,
      },
    },
  });

  assert.equal(policy.startingStaleAfterMs, 1_000);
  assert.equal(policy.runningStaleAfterMs, 2_000);
  assert.equal(policy.failureWindowMs, 3_000);
  assert.equal(policy.maxInfrastructureFailures, 4);
  assert.equal(policy.supervisorRestartWindowMs, 5_000);
  assert.equal(policy.supervisorMaxRestarts, 6);
});

test("resolveManagedRunReclaimPolicy accepts second-based environment overrides", () => {
  const policy = resolveManagedRunReclaimPolicy({
    env: {
      AGENTRAIL_MANAGED_RUN_STARTING_STALE_SECONDS: "7",
      AGENTRAIL_MANAGED_RUN_RUNNING_STALE_SECONDS: "11",
      AGENTRAIL_MANAGED_RUN_FAILURE_WINDOW_SECONDS: "13",
      AGENTRAIL_MANAGED_RUN_MAX_INFRA_FAILURES: "3",
      AGENTRAIL_LOCAL_RUNNER_RESTART_WINDOW_SECONDS: "17",
      AGENTRAIL_LOCAL_RUNNER_MAX_RESTARTS: "2",
    },
  });

  assert.equal(policy.startingStaleAfterMs, 7_000);
  assert.equal(policy.runningStaleAfterMs, 11_000);
  assert.equal(policy.failureWindowMs, 13_000);
  assert.equal(policy.maxInfrastructureFailures, 3);
  assert.equal(policy.supervisorRestartWindowMs, 17_000);
  assert.equal(policy.supervisorMaxRestarts, 2);
});

test("resolveManagedRunReclaimPolicy lets environment override config", () => {
  const policy = resolveManagedRunReclaimPolicy({
    config: {
      managedRuns: {
        runningStaleAfterMs: 60_000,
        maxInfrastructureFailures: 5,
      },
    },
    env: {
      AGENTRAIL_MANAGED_RUN_RUNNING_STALE_SECONDS: "10",
      AGENTRAIL_MANAGED_RUN_MAX_INFRA_FAILURES: "2",
    },
  });

  assert.equal(policy.runningStaleAfterMs, 10_000);
  assert.equal(policy.maxInfrastructureFailures, 2);
});

test("resolveManagedRunReclaimPolicy ignores invalid config and environment values", () => {
  const policy = resolveManagedRunReclaimPolicy({
    config: {
      managedRuns: {
        startingStaleAfterMs: -1,
        runningStaleAfterMs: Number.NaN,
        failureWindowMs: 0,
        maxInfrastructureFailures: 0,
        supervisorRestartWindowMs: Number.POSITIVE_INFINITY,
        supervisorMaxRestarts: -2,
      },
    },
    env: {
      AGENTRAIL_MANAGED_RUN_STARTING_STALE_SECONDS: "nope",
      AGENTRAIL_MANAGED_RUN_RUNNING_STALE_SECONDS: "-10",
      AGENTRAIL_MANAGED_RUN_FAILURE_WINDOW_SECONDS: "0",
      AGENTRAIL_MANAGED_RUN_MAX_INFRA_FAILURES: "0",
      AGENTRAIL_LOCAL_RUNNER_RESTART_WINDOW_SECONDS: "Infinity",
      AGENTRAIL_LOCAL_RUNNER_MAX_RESTARTS: "1.5",
    },
  });

  assert.deepEqual(policy, DEFAULT_MANAGED_RUN_RECLAIM_POLICY);
});
