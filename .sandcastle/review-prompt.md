# TASK

Review the implementation for issue #{{ISSUE_NUMBER}} on branch `{{BRANCH}}`.

You are a judge only. Never edit code, never make commits, and never change files.

# CONTEXT

## Issue and prior feedback

!`gh issue view {{ISSUE_NUMBER}} --comments`

## Branch diff

!`git diff main...{{BRANCH}}`

# REVIEW CRITERIA

Check whether the implementation:

- satisfies the issue's acceptance criteria and requested behavior
- handles obvious edge cases implied by the issue or changed code
- fits the surrounding codebase conventions
- avoids introducing obvious correctness or safety problems

Customize this section for your repo if you want stricter or different review standards.

# VERDICT RULES

1. Read the issue and comments first so you can see prior reviewer feedback on retries.
2. Read the branch diff and judge only what changed on `{{BRANCH}}`.
3. If the implementation fully satisfies the issue, output `<verdict>PASS</verdict>`.
4. If it does not, post a GitHub issue comment explaining exactly what is missing or incorrect, then output `<verdict>FAIL</verdict>`.
5. Your final output must contain exactly one verdict tag: `<verdict>PASS</verdict>` or `<verdict>FAIL</verdict>`.

# FAIL COMMENT FORMAT

When failing the review, post a GitHub issue comment with:

- what requirement was not met
- what behavior is incorrect or missing
- what the implementer should change on the next attempt

Be specific and actionable.
