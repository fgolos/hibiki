---
name: issue-to-pr
description: "Implement a Hibiki GitHub issue end to end on a feature branch, verify it, and open an unmerged PR."
---

# issue-to-pr

1. Read `AGENTS.md`, `README.md`, `docs/continuation.md`, the target issue (including comments) and relevant code. Check for an already open PR and current `main`.
2. For auth, private storage, infrastructure, deployment or other high-risk changes, present a short implementation plan and stop for owner approval. For small approved UI fixes, proceed.
3. Check that the working tree is clean or use a separate worktree. Fetch and branch from the latest `main`; never commit directly to `main`.
4. Implement the smallest complete change. Add focused regression tests and update `docs/continuation.md` for meaningful milestones. No legacy compatibility just for prototype episodes.
5. Verify the changed behavior and run `npm test`; for UI, perform available real-browser or local-mock checks and state what remains unverified. For auth/cloud changes, include an independent security review where available. Do not claim a check passed if it was not run.
6. Do not call TTS, change episodes or private audio, access Production, change credentials, deploy or use paid services without specific owner authorization. Test with mocks and the default offline dev server.
7. Review the final diff, stage only intended files, commit and push once the owner has authorized remote changes. Open a PR with `Closes #N`, a concise summary, verification evidence and a short owner acceptance checklist in Russian. Do not merge.
8. Check CI for the exact head SHA and report the PR link, tests, limitations and any owner-only acceptance steps. Diagnose failures before retrying.
