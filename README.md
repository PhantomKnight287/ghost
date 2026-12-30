<h1 align="center">
    Ghost
</h1>

<p align="center">A git hosting platform</p>

![Ghost](screenshots/homepage.png)

Self-hosted git that speaks GitHub's API. Push over HTTP or SSH, open pull
requests, stack them, review the diff, merge. `gh`, Octokit and Probot work
against it, and [Ghost Sync](#ghost-sync) keeps a repository in step with
GitHub. Object storage holds the truth, local disk is a cache.

[Hosted instance](https://web.ghost.procrastinator.fyi) ·
[Docs](https://docs.ghost.procrastinator.fyi) ·
[Changelog](https://web.ghost.procrastinator.fyi/changelog) ·
[Self-hosting](#self-hosting)

## Screens

Ghost's own repository, on the hosted instance.

Repository listing. Directories first, last commit per row, branch switcher.

![Repository](screenshots/repository.png)

File view with a file tree, syntax highlighting, blame and history.

![File view](screenshots/file.png)

Commit history for any branch, with checks and signatures.

![Commits](screenshots/commits.png)

Pull request list, filtered by state. Open count sits on the tab.

![Pull request list](screenshots/pull-requests.png)

Pull request overview: markdown description, reviewers, comments and timeline.
This one was synced to GitHub.

![Pull request](screenshots/pull-request.png)

Split diff with a file tree, computed from the merge base rather than the branch
tips.

![Files changed](screenshots/files-changed.png)

## Features

**Code**

- Push and pull over HTTP with a personal access token, or over SSH with a key on the account
- Every push saved to an S3-compatible bucket first; the local disk is a cache that can be rebuilt
- Trees, blobs, blame, file history, READMEs, branch switching, language breakdown
- Code search across every repository you can read, indexed on push (Zoekt)
- Git LFS, submodules, tags, releases and forks
- Commits and tags signed with GPG or SSH shown as verified

**Pull requests and issues**

- Pull requests across branches and forks: split or unified diff from the merge base, reviews pinned to the head they read, merge commit, squash or rebase
- Stacked pull requests, from the browser or with GitHub's `gh stack`: merging one merges everything open below it in a single push
- Review requests, CODEOWNERS, and rulesets that can require reviews, checks or signed commits
- Commit statuses and check runs reported by any CI
- Issues with labels, assignees, templates, forms, `#123` cross references, search and filters

**Integrations**

- GitHub's REST and GraphQL APIs, close enough for `gh`: point `GH_HOST` at the API host
- Webhooks, OAuth apps, and Ghost Apps, which work like GitHub Apps, with a public marketplace
- Imports from GitHub: git history, releases, issues, pull requests and comments

**Accounts**

- Organizations, teams and outside collaborators, with read, triage, write, maintain and admin roles
- Two-factor authentication, passkeys, multiple emails, notifications, contribution graph
- Themes, including a custom one

Not built yet: a CI runner, gists, wikis, projects, milestones and reactions.
External CI can report back through statuses and check runs.

## Ghost Sync

Pairs a Ghost repository with a GitHub one and keeps the two in step. Work on
either side, and the other keeps up.

- **Nobody has to move.** Half the team on GitHub, half on Ghost, all in the same pull requests and issues.
- **Keep your CI and bots.** They run on GitHub as they do today, and their results show up on Ghost too.
- **GitHub is down? Carry on.** Push, review and merge on Ghost. GitHub catches up when it's back.

Ghost is built this way. On one of our pull requests, CodeRabbit
[left a comment on GitHub](https://github.com/PhantomKnight287/ghost/pull/332#discussion_r4988227295).
It [showed up on Ghost](https://web.ghost.procrastinator.fyi/ghost/ghost/pull/340#discussion_rprc_bumzynuuv1ope442cqhst9ev),
we [replied there](https://web.ghost.procrastinator.fyi/ghost/ghost/pull/340#discussion_rprc_qfqoxhla5nbgrtek062ti1e4),
and the reply [went back to GitHub](https://github.com/PhantomKnight287/ghost/pull/332#discussion_r4988257662).

Releases sync too, with their notes, files and latest mark. The code is in
[`apps/sync`](apps/sync), and [the configuration guide](apps/docs/content/docs/self-hosting/configuration.mdx#ghost-sync)
covers running it next to your own instance.

## Stack

| Layer    | Choice                                          |
| -------- | ----------------------------------------------- |
| Web      | Next.js 16, React 19, Tailwind, shadcn/ui       |
| API      | NestJS 12, OpenAPI client generated for the web |
| Database | Postgres, Drizzle                               |
| Storage  | S3-compatible bucket (RustFS locally)           |
| Search   | Zoekt                                           |
| Delivery | Go service sending webhooks and email           |
| Runtime  | Bun, Turborepo workspace                        |

## Self-hosting

Needs Docker. The script asks for a domain (or IP), an SMTP server or email
relay, and where to store data; it generates every secret you skip.

```sh
./docker/setup.sh                                           # macOS / Linux
powershell -ExecutionPolicy Bypass -File docker\setup.ps1   # Windows
```

Full guide: [`apps/docs/content/docs/self-hosting/index.mdx`](apps/docs/content/docs/self-hosting/index.mdx).

## Running it for development

Needs Bun and Docker.

```sh
cp .env.example .env      # set BETTER_AUTH_SECRET, WEB_API_SECRET and GRAFANA_PASSWORD, the rest matches compose
docker compose up -d      # Postgres, Redis, RustFS, and the ghost bucket
bun install
bun run db:migrate
bun run dev
```

Web on `http://localhost:3000`, API on `http://localhost:3001`, RustFS console
on `http://localhost:9001`.

`db:migrate` creates tables only. Once the API has built, register gh as a
built-in OAuth app for `gh auth login --web`:

```sh
node apps/api/dist/scripts/seed-github-cli-app.js
```

Push an existing repository. The password is a personal access token from
account settings, not the login password.

```sh
git remote add origin http://localhost:3001/<username>/<repo>.git
git push -u origin main
```

For SSH, give the API a host key and add your public key under
**Settings → Security**:

```sh
ssh-keygen -t ed25519 -N '' -f ghost_host_key
echo "GIT_SSH_HOST_KEY=$(base64 -i ghost_host_key)" >> .env
git remote set-url origin ssh://git@localhost:1031/<username>/<repo>.git
```

Without `GIT_SSH_HOST_KEY` the listener never starts and git speaks HTTP only.

## Layout

```
apps/api      NestJS API and the git HTTP transport
apps/web      Next.js frontend
apps/docs     Fumadocs user guide, e.g. how to sign commits (port 3003)
apps/learn    How Ghost works inside, a course for maintainers and contributors (port 3005)
apps/landing  Marketing page linking out to the app, docs and source (port 3008)
apps/delivery Sends webhooks and email, in Go
apps/importer Imports repositories from GitHub, optional (port 3004)
apps/zoekt    Code search
apps/sync/api Ghost Sync's API: two-way sync between Ghost and GitHub (port 3006)
apps/sync/web Ghost Sync's web app (port 3009)
packages/     Shared code: Drizzle schema and migrations, permissions, webhook events, templates
docker/       Self-hosting: compose file, Caddyfile, setup scripts
docs/         Design decisions, one file each
```

## User guide

[`apps/docs`](apps/docs) is the guide for people using an instance: SSH keys,
commit signing, the GitHub CLI, webhooks, OAuth apps, Ghost Apps and
self-hosting. Run it with `bun run dev` alongside everything else, or on its
own:

```bash
bun run --filter @ghost/docs dev
```

## Code standards

[`docs/code-standards.md`](docs/code-standards.md) is the contract for contributions: DRY and SOLID, no DTO reshaping helpers, no concatenated strings, comments that explain why and fit on one line, and `services/` holding nothing but services.

## Design decisions

[`docs/`](docs/README.md) covers why the transport takes streams instead of
`Request`/`Response`, why a push is one compare-and-swap against a write-ahead
log, why materialization is forward-only replay, and why a pull request spans
two logs and lends objects instead of copying them. Each file lists what was
rejected and what it costs.

## License

[MIT](LICENSE)
