// Parallel Reviewer — four-phase orchestration loop
//
// This template drives a multi-phase workflow:
//   Phase 1 (Plan):      An opus agent analyzes open issues, builds a dependency
//                        graph, and outputs a <plan> JSON listing unblocked issues
//                        with their target branch names.
//   Phase 2 (Execute):   N sonnet agents run in parallel, each working a single
//                        issue on its own branch.
//   Phase 3 (Review):    Each issue immediately enters a tight reviewer loop on
//                        the same branch. Failures are retried up to 3 times.
//   Phase 4 (Merge):     A sonnet agent merges only the branches that passed review.
//
// The outer loop repeats up to MAX_ITERATIONS times so that newly unblocked
// issues are picked up after each round of merges.
//
// Usage:
//   npx tsx .sandcastle/main.ts
// Or add to package.json:
//   "scripts": { "sandcastle": "npx tsx .sandcastle/main.ts" }

import * as sandcastle from "@ai-hero/sandcastle";
import { execFile } from "node:child_process";
import { parseVerdict } from "./verdict.js";
import {
  filterPassedWithCommits,
  type PlannedIssue,
  type WorkIssueResult,
} from "./mergeGate.js";
import { buildPrBody } from "./prBody.js";

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

// Maximum number of plan→execute/review→merge cycles before stopping.
const MAX_ITERATIONS = 10;

// Maximum number of failed review attempts before human escalation.
const MAX_REVIEW_ATTEMPTS = 3;

// Hooks run inside the sandbox before the agent starts each iteration.
// npm install ensures the sandbox always has fresh dependencies.
const hooks = {
  onSandboxReady: [{ command: "npm install" }],
};

// Copy node_modules from the host into the worktree before each sandbox
// starts. Avoids a full npm install from scratch; the hook above handles
// platform-specific binaries and any packages added since the last copy.
const copyToSandbox = ["node_modules"];

const execGh = (args: string[]): Promise<void> =>
  new Promise((resolve, reject) => {
    execFile("gh", args, (error, _stdout, stderr) => {
      if (error) {
        reject(new Error(stderr?.trim() || error.message));
        return;
      }

      resolve();
    });
  });

const execGhOutput = (args: string[]): Promise<string> =>
  new Promise((resolve, reject) => {
    execFile("gh", args, (error, stdout, stderr) => {
      if (error) {
        reject(new Error(stderr?.trim() || error.message));
        return;
      }
      resolve(stdout.trim());
    });
  });

const execGit = (args: string[]): Promise<void> =>
  new Promise((resolve, reject) => {
    execFile("git", args, (error, _stdout, stderr) => {
      if (error) {
        reject(new Error(stderr?.trim() || error.message));
        return;
      }
      resolve();
    });
  });

const ensureNeedsHumanReviewLabel = async (): Promise<void> => {
  try {
    await execGh([
      "label",
      "create",
      "needs-human-review",
      "--description",
      "Issue exhausted automated parallel-reviewer retries",
      "--color",
      "B60205",
    ]);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);

    if (!message.includes("already exists")) {
      throw error;
    }
  }
};

const labelIssueNeedsHumanReview = async (
  issueNumber: number,
): Promise<void> => {
  await ensureNeedsHumanReviewLabel();
  await execGh([
    "issue",
    "edit",
    String(issueNumber),
    "--add-label",
    "needs-human-review",
  ]);
};

const workIssueWithReview = async (
  issue: PlannedIssue,
): Promise<WorkIssueResult> => {
  for (let attempt = 1; attempt <= MAX_REVIEW_ATTEMPTS; attempt++) {
    console.log(
      `\nStarting issue #${issue.number} on ${issue.branch} (attempt ${attempt}/${MAX_REVIEW_ATTEMPTS})`,
    );

    const implementerResult = await sandcastle.run({
      hooks,
      copyToSandbox,
      name: "implementer",
      maxIterations: 100,
      model: "claude-sonnet-4-6",
      promptFile: "./.sandcastle/implement-prompt.md",
      promptArgs: {
        ISSUE_NUMBER: String(issue.number),
        ISSUE_TITLE: issue.title,
        BRANCH: issue.branch,
      },
      // Retries reuse the same branch so the implementer can build on
      // reviewer feedback from prior attempts.
      branch: issue.branch,
    });

    const review = await sandcastle.run({
      hooks,
      copyToSandbox,
      name: "reviewer",
      maxIterations: 10,
      model: "claude-sonnet-4-6",
      promptFile: "./.sandcastle/review-prompt.md",
      promptArgs: {
        ISSUE_NUMBER: String(issue.number),
        BRANCH: issue.branch,
      },
      branch: issue.branch,
    });

    const verdict = parseVerdict(review.stdout);

    if (verdict === "PASS") {
      return {
        status: "passed",
        issue,
        branch: issue.branch,
        commits: implementerResult.commits,
      };
    }

    if (verdict === "FAIL") {
      console.log(
        `Review failed for #${issue.number} on attempt ${attempt}/${MAX_REVIEW_ATTEMPTS}.`,
      );

      if (attempt === MAX_REVIEW_ATTEMPTS) {
        await labelIssueNeedsHumanReview(issue.number);
        return {
          status: "exhausted",
          issue,
        };
      }

      continue;
    }

    throw new Error(
      `Reviewer did not produce a valid verdict for #${issue.number}.\n\n${review.stdout}`,
    );
  }

  throw new Error(`Unreachable retry state for issue #${issue.number}.`);
};

// ---------------------------------------------------------------------------
// Main loop
// ---------------------------------------------------------------------------

for (let iteration = 1; iteration <= MAX_ITERATIONS; iteration++) {
  console.log(`\n=== Iteration ${iteration}/${MAX_ITERATIONS} ===\n`);

  // -------------------------------------------------------------------------
  // Phase 1: Plan
  //
  // The planning agent (opus, for deeper reasoning) reads the open issue list,
  // builds a dependency graph, and selects the issues that can be worked in
  // parallel right now (i.e., no blocking dependencies on other open issues).
  //
  // It outputs a <plan> JSON block — we parse that to drive Phase 2.
  // -------------------------------------------------------------------------
  const plan = await sandcastle.run({
    hooks,
    copyToSandbox,
    name: "planner",
    // One iteration is enough: the planner just needs to read and reason,
    // not write code.
    maxIterations: 1,
    // Opus for planning: dependency analysis benefits from deeper reasoning.
    model: "claude-opus-4-6",
    promptFile: "./.sandcastle/plan-prompt.md",
  });

  // Extract the <plan>…</plan> block from the agent's stdout.
  const planMatch = plan.stdout.match(/<plan>([\s\S]*?)<\/plan>/);
  if (!planMatch) {
    throw new Error(
      "Planning agent did not produce a <plan> tag.\n\n" + plan.stdout,
    );
  }

  // The plan JSON contains an array of issues, each with number, title, branch.
  const { issues } = JSON.parse(planMatch[1]!) as {
    issues: PlannedIssue[];
  };

  if (issues.length === 0) {
    // No unblocked work — either everything is done or everything is blocked.
    console.log("No unblocked issues to work on. Exiting.");
    break;
  }

  console.log(
    `Planning complete. ${issues.length} issue(s) to work in parallel:`,
  );
  for (const issue of issues) {
    console.log(`  #${issue.number}: ${issue.title} → ${issue.branch}`);
  }

  // -------------------------------------------------------------------------
  // Phase 2 + 3: Execute and review
  //
  // Spawn one tight implement→review loop per issue, all running concurrently.
  // Each issue retries on the same branch up to MAX_REVIEW_ATTEMPTS times.
  //
  // Promise.allSettled means one failing issue doesn't cancel the others.
  // -------------------------------------------------------------------------
  const settled = await Promise.allSettled(
    issues.map((issue) => workIssueWithReview(issue)),
  );

  for (const [i, outcome] of settled.entries()) {
    if (outcome.status === "rejected") {
      console.error(
        `  ✗ #${issues[i]!.number} (${issues[i]!.branch}) failed: ${outcome.reason}`,
      );
    }
  }

  const passedIssues = filterPassedWithCommits(settled);

  const exhaustedIssues = settled.flatMap((outcome) =>
    outcome.status === "fulfilled" && outcome.value.status === "exhausted"
      ? [outcome.value.issue]
      : [],
  );

  if (exhaustedIssues.length > 0) {
    console.log(
      `\nEscalated ${exhaustedIssues.length} issue(s) to needs-human-review:`,
    );
    for (const issue of exhaustedIssues) {
      console.log(`  #${issue.number}: ${issue.title}`);
    }
  }

  const completedBranches = passedIssues.map((i) => i.branch);

  console.log(
    `\nExecution and review complete. ${completedBranches.length} branch(es) passed review:`,
  );
  for (const branch of completedBranches) {
    console.log(`  ${branch}`);
  }

  if (completedBranches.length === 0) {
    // No branches passed review — nothing to merge this cycle.
    console.log("No review-passing branches produced. Nothing to merge.");
    continue;
  }

  // -------------------------------------------------------------------------
  // Phase 4: Merge
  //
  // One sonnet agent merges all completed branches into a dedicated merge
  // branch, resolving any conflicts and running tests to confirm everything
  // still works. A PR is then opened targeting main for human review.
  // -------------------------------------------------------------------------
  const now = new Date();
  const datePart = now.toISOString().slice(0, 10).replace(/-/g, ""); // YYYYMMDD
  const timePart = now.toISOString().slice(11, 19).replace(/:/g, ""); // HHmmss
  const mergeBranch = `sandcastle/merge-${datePart}-${timePart}`;

  await sandcastle.run({
    hooks,
    copyToSandbox,
    name: "merger",
    maxIterations: 10,
    // Sonnet is sufficient for merge conflict resolution.
    model: "claude-sonnet-4-6",
    promptFile: "./.sandcastle/merge-prompt.md",
    promptArgs: {
      // A markdown list of branch names, one per line.
      BRANCHES: completedBranches.map((b) => `- ${b}`).join("\n"),
    },
    branch: mergeBranch,
  });

  await execGit(["push", "origin", mergeBranch]);
  const prUrl = await execGhOutput([
    "pr",
    "create",
    "--base",
    "main",
    "--head",
    mergeBranch,
    "--title",
    `Merge ${completedBranches.length} branch(es)`,
    "--body",
    buildPrBody(passedIssues.map((i) => i.issue)),
  ]);
  console.log(`\nPR created: ${prUrl}`);

  console.log("\nBranches merged.");
}

console.log("\nAll done.");
