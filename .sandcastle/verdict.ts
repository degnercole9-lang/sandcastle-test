export function parseVerdict(stdout: string): "PASS" | "FAIL" | null {
  const match = stdout.match(/<verdict>(PASS|FAIL)<\/verdict>/);
  const verdict = match?.[1];

  if (verdict === "PASS" || verdict === "FAIL") {
    return verdict;
  }

  return null;
}
