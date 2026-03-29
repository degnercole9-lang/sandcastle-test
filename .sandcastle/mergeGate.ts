export interface PlannedIssue {
  number: number;
  title: string;
  branch: string;
}

export type WorkIssueResult =
  | {
      status: "passed";
      issue: PlannedIssue;
      branch: string;
      commits: { sha: string }[];
    }
  | {
      status: "exhausted";
      issue: PlannedIssue;
    };

export const filterPassedWithCommits = (
  settled: PromiseSettledResult<WorkIssueResult>[],
): Extract<WorkIssueResult, { status: "passed" }>[] =>
  settled.flatMap((outcome) =>
    outcome.status === "fulfilled" &&
    outcome.value.status === "passed" &&
    outcome.value.commits.length > 0
      ? [outcome.value as Extract<WorkIssueResult, { status: "passed" }>]
      : [],
  );
