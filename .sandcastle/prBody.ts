import type { PlannedIssue } from "./mergeGate.js";

export function buildPrBody(issues: PlannedIssue[]): string {
  return issues.map((issue) => `Closes #${issue.number}`).join("\n");
}
