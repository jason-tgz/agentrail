export type CodeReviewPolicy = "github_rules" | "always_require" | "never_require";

export const DEFAULT_CODE_REVIEW_POLICY: CodeReviewPolicy = "github_rules";
export const SUPPORTED_CODE_REVIEW_POLICIES = ["github_rules", "always_require", "never_require"] as const;

const CODE_REVIEW_POLICY_ALIASES: Record<string, CodeReviewPolicy> = {
  github_rules: "github_rules",
  follow_github_rules: "github_rules",
  always_require: "always_require",
  always_required: "always_require",
  require_approval: "always_require",
  never_require: "never_require",
  not_required: "never_require",
  no_review: "never_require",
};

export function normalizeCodeReviewPolicy(value: unknown): CodeReviewPolicy {
  return parseCodeReviewPolicy(value) ?? DEFAULT_CODE_REVIEW_POLICY;
}

export function parseCodeReviewPolicy(value: unknown): CodeReviewPolicy | null {
  const normalized = typeof value === "string" ? value.trim().replace(/-/gu, "_").toLowerCase() : "";
  return CODE_REVIEW_POLICY_ALIASES[normalized] ?? null;
}

export function codeReviewPolicyFlagValue(policy: CodeReviewPolicy): string {
  return policy.replace(/_/gu, "-");
}

export function describeCodeReviewPolicy(policy: CodeReviewPolicy): string {
  if (policy === "always_require") {
    return "Always require approval";
  }
  if (policy === "never_require") {
    return "Do not require approval";
  }
  return "Follow GitHub repository rules";
}
