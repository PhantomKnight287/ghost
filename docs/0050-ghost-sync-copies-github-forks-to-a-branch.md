# 0050 — Ghost Sync copies a GitHub fork's pull request from a branch it owns

**Status:** adopted

## Decision

A pull request from a fork on GitHub is copied to Ghost from `github-pr/<number>`, a branch inside the Ghost repository, as a Ghost fork's is copied to GitHub from `ghost-pr/<number>`. Sync reads the head from the base repository's `refs/pull/<number>/head`, so it needs no access to the fork, and pushes the original commits, so SHAs, authors and signatures stay.

- **The fork's head wins.** The branch follows the fork, force pushes included. A commit pushed to it on the other side is replaced on the next pass, which the push itself starts.
- **The branch lasts as long as the pull request.** It is pushed before the copy opens or reopens, and removed after the copy closes, whichever side closed or merged it. Deleting it first would close the copy ([0044](0044-deleting-a-branch-closes-its-pull-requests.md)) before Sync could say why. A copy that stays open because its base diverged keeps its branch.
- **A fork's pull request that closed before it was copied is not copied.** The activity log says so.
- **`github-pr/*` holds a stranger's code.** CI on Ghost must treat a pull request headed by it, and a push to it, as coming from a fork: no secrets, and a read-only token. That the branch is in the repository says nothing about who wrote it.

## Why

The first design skipped these pull requests, since copying them puts any stranger's code into the Ghost repository. Most outside contributions on GitHub come from forks, so they could be seen and reviewed only there. The code lands on a branch nobody merges by accident, and Ghost runs no CI yet.

## Consequences

- Ghost's CI has to enforce the last rule before it runs workflows on these branches. An external CI that builds every branch pushed to Ghost already builds them, so it needs to leave out `github-pr/*` if it holds secrets.
- A pull request that was already open when a sync gained this is copied the next time it changes on GitHub.
- `github-pr/` and `ghost-pr/` are reserved on both sides: other branches under them are not synced.
