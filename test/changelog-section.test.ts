import assert from "node:assert/strict";
import test from "node:test";
import { changelogSection } from "../scripts/changelog-section.ts";

const changelog = `# Changelog

## Unreleased

Candidate: 0.5.0-alpha.8

- Eight

## 0.5.0-alpha.7 - 2026-10-22

Published.

- Seven
`;
test("release notes use the exact version heading or a matching Unreleased candidate", () => {
  assert.equal(changelogSection(changelog, "0.5.0-alpha.7"), "Published.\n\n- Seven");
  assert.equal(changelogSection(changelog, "0.5.0-alpha.8"), "- Eight");
  assert.equal(changelogSection(changelog, "0.5.0-alpha.9"), undefined);
  assert.equal(
    changelogSection(changelog.replace("alpha.8", "alpha.9"), "0.5.0-alpha.8"),
    undefined,
  );
});

test("an explicit version heading takes precedence over a matching candidate", () => {
  assert.equal(
    changelogSection(
      "## Unreleased\nCandidate: 1.0.0-alpha.1\n- Pending\n## 1.0.0-alpha.1\n- Published",
      "1.0.0-alpha.1",
    ),
    "- Published",
  );
});
