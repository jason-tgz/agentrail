export function isReservedTelemetryEnvName(name: string): boolean {
  const normalized = name.trim().toUpperCase();
  return normalized.startsWith("AGENTRAIL_TELEMETRY_") || normalized.startsWith("POSTHOG_");
}

export function isProviderRuntimeEnvName(name: string): boolean {
  return !isReservedTelemetryEnvName(name);
}
