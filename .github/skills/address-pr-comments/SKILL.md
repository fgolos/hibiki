---
name: address-pr-comments
description: "Verify and address review comments on an existing Hibiki pull request, keeping fixes in the same PR."
---

# address-pr-comments

1. Read `AGENTS.md`, the linked issue, current PR diff, all submitted reviews and inline/comment threads directly from GitHub. Do not rely only on pasted feedback.
2. Work on the PR's existing branch (or a worktree if another task is active). Do not open a second PR.
3. Classify each finding as confirmed, partially valid or incorrect; explain any disagreement. Fix confirmed issues without widening scope or weakening security.
4. Add focused regression tests; where feasible, demonstrate that the problematic case fails before the fix. Check the original issue's remaining acceptance criteria, not just the newest comment.
5. Run `npm test` and relevant offline/UI checks on the final tree. Arrange independent review for significant changes and security review where available for auth/storage changes. Mark unperformed checks as unverified, never PASS.
6. Preserve Hibiki boundaries: no unapproved TTS, cloud mutations, credential access, Production changes or deployment. No special migration/backfill solely for experimental episodes.
7. If authorized, commit and push a consolidated set of fixes to the same PR branch. Review final CI for the exact SHA; no blind retries or empty diagnostic commits.
8. Respond to each substantive review finding with disposition and evidence. Report remaining acceptance checks to the owner. Never merge the PR.
