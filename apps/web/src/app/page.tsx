import { ArrowRight, Ghost, Info, Layers } from "lucide-react";
import type { Metadata } from "next";
import Image from "next/image";
import { redirect } from "next/navigation";

import { Link } from "@/components/link";
import { BugInvasion } from "@/components/bug-invasion";
import { ThemePicker } from "@/components/theme-picker";
import { Button } from "@/components/ui/button";
import { getServerSession } from "@/lib/api/server";
import { API_URL, DOCS_URL, SITE_URL } from "@/lib/env";
import { ContentsDrawer, ContentsSidebar } from "./contents";
import {
  Prompt,
  ReadmeBadge,
  ReadmeCode,
  ReadmeGrid,
  ReadmeSection,
  ReadmeSession,
  ReadmeText,
} from "./readme";

export const metadata: Metadata = { alternates: { canonical: "/" } };

const SOURCE_URL = "https://github.com/PhantomKnight287/ghost";
/** One pull request of ours on both hosts, shown as an example of Ghost Sync. */
const SYNCED_ON_GITHUB = `${SOURCE_URL}/pull/332`;
const SYNCED_ON_GHOST =
  "https://web.ghost.procrastinator.fyi/ghost/ghost/pull/340";

const STRUCTURED_DATA = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "Organization",
      "@id": `${SITE_URL}/#organization`,
      name: "Ghost",
      url: SITE_URL,
      logo: `${SITE_URL}/icon.svg`,
    },
    {
      "@type": "SoftwareApplication",
      name: "Ghost",
      url: SITE_URL,
      description:
        "Git hosting with pull requests, code review, issues, releases, code search across every repository, organizations and teams, and verified commits. Use Ghost Cloud or run it on your own server.",
      applicationCategory: "DeveloperApplication",
      operatingSystem: "Web",
      publisher: { "@id": `${SITE_URL}/#organization` },
      softwareHelp: DOCS_URL,
    },
  ],
};

export default async function LandingPage({ searchParams }: PageProps<"/">) {
  const session = await getServerSession();
  if (session) redirect("/dashboard");
  const kawaii = (await searchParams).mode === "kawaii";

  const apiHost = new URL(API_URL).host;
  const remote = `${API_URL}/you/app.git`;

  return (
    <div className="flex min-h-full flex-col overflow-x-clip">
      <script
        type="application/ld+json"
        // Static and ours; `<` is escaped so nothing in it can close the script.
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(STRUCTURED_DATA).replace(/</g, "\\u003c"),
        }}
      />
      <header className="border-b">
        <nav
          aria-label="Primary"
          className="mx-auto flex w-full max-w-7xl items-center gap-1 px-5 py-3 font-mono text-sm md:px-8"
        >
          <span className="mr-auto flex items-center gap-2.5 text-muted-foreground">
            <Ghost aria-hidden className="size-5 text-primary" />
            ghost <span aria-hidden>/</span>
            <span className="font-semibold text-foreground">README.md</span>
          </span>
          <Button
            asChild
            variant="ghost"
            size="sm"
            className="hidden text-muted-foreground md:inline-flex"
          >
            <a href={DOCS_URL}>docs</a>
          </Button>
          <Button
            asChild
            variant="ghost"
            size="sm"
            className="hidden text-muted-foreground md:inline-flex"
          >
            <Link href="/changelog">changelog</Link>
          </Button>
          <Button
            asChild
            variant="ghost"
            size="sm"
            className="hidden text-muted-foreground md:inline-flex"
          >
            <a href={SOURCE_URL}>source</a>
          </Button>
          <ThemePicker />
          <Button asChild variant="outline" size="sm">
            <Link href="/auth/sign-in">sign in</Link>
          </Button>
        </nav>
      </header>

      <div className="mx-auto flex w-full max-w-7xl flex-1 gap-12 px-5 md:px-8">
        <aside className="hidden w-52 shrink-0 pt-14 md:block">
          <ContentsSidebar />
        </aside>

        <main className="flex min-w-0 flex-1 flex-col gap-16 pt-8 pb-24 md:pt-14">
          <div className="flex flex-wrap items-start gap-10">
            <div className="flex min-w-0 flex-[1_1_380px] flex-col gap-5">
              <a
                href="#stacks"
                className="flex items-center gap-2 self-start rounded-full border border-primary/40 bg-primary/10 px-3.5 py-1.5 text-sm font-medium transition-colors hover:border-primary"
              >
                <Layers aria-hidden className="size-4 shrink-0 text-primary" />
                New: stacked pull requests are here
                <ArrowRight
                  aria-hidden
                  className="size-4 shrink-0 text-primary"
                />
              </a>
              <div className="flex items-center gap-3">
                <h1 className="min-w-0 flex-1 text-[44px] leading-none font-semibold tracking-[-0.045em] md:text-[64px]">
                  {kawaii ? (
                    <>
                      <Image
                        src="/kawaii/ghost-black.svg"
                        alt="Ghost"
                        width={515}
                        height={387}
                        priority
                        className="-my-3 -ml-2.5 h-auto w-60 md:w-[340px] dark:hidden"
                      />
                      <Image
                        src="/kawaii/ghost-white.svg"
                        alt="Ghost"
                        width={515}
                        height={387}
                        priority
                        className="-my-3 -ml-2.5 hidden h-auto w-60 md:w-[340px] dark:block"
                      />
                    </>
                  ) : (
                    <>
                      <span
                        aria-hidden
                        className="font-mono font-normal text-muted-foreground"
                      >
                        #
                      </span>{" "}
                      Ghost
                    </>
                  )}
                </h1>
                <ContentsDrawer />
              </div>
              <div className="flex flex-wrap gap-2">
                <ReadmeBadge label="status" value="up" tone="green" />
                <ReadmeBadge
                  label="api"
                  value="GitHub REST + GraphQL"
                  tone="violet"
                />
                <ReadmeBadge label="self-host" value="docker" tone="blue" />
                <ReadmeBadge
                  label="sync"
                  value="GitHub, both ways"
                  tone="violet"
                />
              </div>
              <p className="text-xl leading-relaxed text-pretty">
                Ghost is a git host you can run yourself. Most people keep it
                alongside GitHub: push to both, and when GitHub is having a bad
                day, your pull requests and issues are still here to work on.
              </p>
              <div className="flex flex-wrap gap-3">
                <Button asChild size="lg" className="h-12 px-5 text-base">
                  <Link href="/auth/sign-up">Create an account</Link>
                </Button>
                <Button
                  asChild
                  size="lg"
                  variant="outline"
                  className="h-12 px-5 text-base"
                >
                  <a href="#self-hosting">Run it yourself</a>
                </Button>
              </div>
            </div>
            <ReadmeSession
              label="Pushing a branch to Ghost"
              className="min-w-0 flex-[1_1_380px] text-[13px] leading-6"
              command="git push ghost fix/deploy"
              output={[
                {
                  text: "Enumerating objects: 9, done.\nWriting objects: 100% (5/5), 612 bytes, done.",
                  className: "text-muted-foreground",
                },
                {
                  text: `remote:
remote: Create a pull request for 'fix/deploy' on Ghost by visiting:
remote:      ${SITE_URL}/you/app/pulls/new?base=main&head=fix%2Fdeploy
remote:
remote: Or with the GitHub CLI:
remote:      gh pr create --repo ${apiHost}/you/app --base main --head fix/deploy
remote:`,
                },
                {
                  text: `To ${remote}\n * [new branch]      fix/deploy -> fix/deploy`,
                  className: "text-green-600 dark:text-green-400",
                },
              ]}
            />
          </div>

          <ReadmeSection id="start">
            <ReadmeText>
              Make an account and a repository, then add Ghost as a second
              remote. Your <code className="text-foreground">origin</code> stays
              exactly where it is.
            </ReadmeText>
            <ReadmeCode>
              <Prompt>{`git remote add ghost ${remote}`}</Prompt>
              {"\n"}
              <Prompt>git push ghost --all</Prompt>
              {"\n"}
              <Prompt>git remote -v</Prompt>
              {`\norigin  git@github.com:you/app.git (push)\nghost   ${remote} (push)`}
            </ReadmeCode>
            <ReadmeText>
              Prefer SSH?{" "}
              <a
                href={`${DOCS_URL}/ssh`}
                className="text-primary hover:underline"
              >
                Add your key
              </a>{" "}
              and use the SSH URL from the repository page instead.
            </ReadmeText>
          </ReadmeSection>

          <ReadmeSection id="github">
            <ReadmeText>
              Ghost Sync pairs a Ghost repository with a GitHub one and keeps
              the two in step. Work on either side, and the other keeps up.
            </ReadmeText>
            <ReadmeGrid
              items={[
                [
                  "Nobody has to move",
                  "Half the team on GitHub, half on Ghost, all in the same pull requests and issues",
                ],
                [
                  "Keep your CI and bots",
                  "They run on GitHub as they do today, and their results show up on Ghost too",
                ],
                [
                  "GitHub is down? Carry on",
                  "Push, review and merge on Ghost. GitHub catches up when it’s back",
                ],
              ]}
            />
            <ReadmeText>
              We build Ghost this way. On one of our pull requests, CodeRabbit{" "}
              <a
                href={`${SYNCED_ON_GITHUB}#discussion_r4988227295`}
                className="text-primary hover:underline"
              >
                left a comment on GitHub
              </a>
              . It{" "}
              <a
                href={`${SYNCED_ON_GHOST}#discussion_rprc_bumzynuuv1ope442cqhst9ev`}
                className="text-primary hover:underline"
              >
                showed up on Ghost
              </a>
              , we{" "}
              <a
                href={`${SYNCED_ON_GHOST}#discussion_rprc_qfqoxhla5nbgrtek062ti1e4`}
                className="text-primary hover:underline"
              >
                replied there
              </a>
              , and the reply{" "}
              <a
                href={`${SYNCED_ON_GITHUB}#discussion_r4988257662`}
                className="text-primary hover:underline"
              >
                went back to GitHub
              </a>
              .
            </ReadmeText>
            <div className="flex gap-3 rounded-xl border bg-card px-5 py-4 text-[15px] leading-relaxed">
              <Info
                aria-hidden
                className="mt-0.5 size-5 shrink-0 text-primary"
              />
              <p>
                <strong className="font-semibold">
                  Sync won’t destroy anything on its own.
                </strong>{" "}
                It never force-pushes or deletes a branch because it decided to.
                It only copies a deletion someone made on the other side, and
                only if nothing would be lost. When it can’t tell, it leaves
                both sides alone.
              </p>
            </div>
          </ReadmeSection>

          <ReadmeSection id="tools">
            <ReadmeText>
              Ghost speaks GitHub’s REST and GraphQL APIs, so most things
              written for GitHub work once you point them at a different host.
            </ReadmeText>
            <div className="overflow-x-auto rounded-xl border">
              <table className="w-full border-collapse text-[15px]">
                <thead>
                  <tr className="bg-card text-left text-muted-foreground">
                    <th scope="col" className="px-4 py-3 font-medium">
                      Tool
                    </th>
                    <th scope="col" className="px-4 py-3 font-medium">
                      What to do
                    </th>
                  </tr>
                </thead>
                <tbody className="[&_td]:px-4 [&_td]:py-3 [&_td:first-child]:whitespace-nowrap [&_td:last-child]:text-muted-foreground [&_tr]:border-t">
                  <tr>
                    <td>gh</td>
                    <td>
                      <code className="text-foreground">{`gh auth login --hostname ${apiHost}`}</code>
                      , then issues, pull requests, releases and{" "}
                      <code className="text-foreground">gh api</code>.{" "}
                      <a
                        href={`${DOCS_URL}/github-cli`}
                        className="text-primary hover:underline"
                      >
                        Setup guide
                      </a>
                    </td>
                  </tr>
                  <tr>
                    <td>Octokit and REST clients</td>
                    <td>
                      Set the base URL to{" "}
                      <code className="text-foreground">{`${API_URL}/api/v3`}</code>
                    </td>
                  </tr>
                  <tr>
                    <td>GraphQL</td>
                    <td>Same queries, same tokens</td>
                  </tr>
                  <tr>
                    <td>Probot</td>
                    <td>
                      Port a bot by changing its host.{" "}
                      <a
                        href={`${DOCS_URL}/apps/porting-probot`}
                        className="text-primary hover:underline"
                      >
                        The docs walk through it
                      </a>
                    </td>
                  </tr>
                  <tr>
                    <td>Anything rate-limited</td>
                    <td>
                      Responses carry GitHub’s{" "}
                      <code className="text-foreground">X-RateLimit-*</code>{" "}
                      headers, so tools that pace themselves keep doing it
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </ReadmeSection>

          <ReadmeSection id="review">
            <ReadmeGrid
              items={[
                [
                  "Comments where you need them",
                  "On a line, a range, or a single commit in the pull request",
                ],
                [
                  "Suggestions",
                  "Propose a change in a review comment, and anyone who can push applies it with one click",
                ],
                [
                  "Review requests and CODEOWNERS",
                  "The right people get asked automatically",
                  "pull-requests/review-requests",
                ],
                [
                  "Merge, squash or rebase",
                  "Merge commits can be signed by the instance",
                ],
                [
                  "Checks and statuses",
                  "CI reports back through the Checks API, and you can require it before merging",
                ],
                [
                  "Check it out locally",
                  "Every pull request shows the commands to fetch it",
                  "pull-requests/checking-out-locally",
                ],
              ]}
            />
          </ReadmeSection>

          <ReadmeSection id="stacks">
            <ReadmeText>
              Split a big change into a chain of small pull requests, each based
              on the one below it, and keep working while the first ones are in
              review. Build a stack in the browser, or with GitHub’s own{" "}
              <a
                href={`${DOCS_URL}/github-cli#stacked-pull-requests`}
                className="text-primary hover:underline"
              >
                gh stack
              </a>{" "}
              extension.
            </ReadmeText>
            <ReadmeCode>
              <Prompt>gh stack init search-index</Prompt>
              {"\n"}
              <Prompt>
                git commit -am &quot;Index what people search&quot;
              </Prompt>
              {"\n"}
              <Prompt>gh stack add search-api</Prompt>
              {"\n"}
              <Prompt>git commit -am &quot;Serve search results&quot;</Prompt>
              {"\n"}
              <Prompt>gh stack submit</Prompt>
            </ReadmeCode>
            <ReadmeGrid
              items={[
                [
                  "See the whole stack",
                  "Every pull request shows the chain it belongs to and its place in it",
                ],
                [
                  "Merge from any point",
                  "Everything open below it merges too, in one push. If one can’t merge, none do",
                ],
                [
                  "The rest moves up",
                  "After a merge, Ghost points the next pull request at the base branch for you",
                ],
              ]}
            />
          </ReadmeSection>

          <ReadmeSection id="issues">
            <ReadmeGrid
              items={[
                [
                  "Labels and assignees",
                  "Plus task lists you can tick off without opening the editor",
                ],
                [
                  "References that stay current",
                  "#123 and owner/repo#123 link up and show whether they’re open",
                ],
                [
                  "Forms and templates",
                  "Ask reporters the questions you always end up asking anyway",
                ],
                [
                  "Attachments",
                  "Drop a screenshot or log into any comment or description",
                ],
                ["Notifications", "For the repositories and threads you watch"],
                [
                  "Link to anything",
                  "A comment, a line, or several lines of a file",
                ],
              ]}
            />
          </ReadmeSection>

          <ReadmeSection id="security">
            <ReadmeGrid
              items={[
                [
                  "Rulesets",
                  "Protect branches and tags, block force pushes, require checks or linear history. Try a rule in evaluate mode first",
                ],
                [
                  "Verified commits and tags",
                  "Sign with GPG or SSH and get the Verified badge",
                  "signing",
                ],
                [
                  "Two-factor and passkeys",
                  "Authenticator apps, backup codes, or skip the password entirely",
                ],
                [
                  "Tokens with limits",
                  "Personal access tokens, and app tokens scoped to what the app was granted",
                  "apps/installation-tokens",
                ],
              ]}
            />
          </ReadmeSection>

          <ReadmeSection id="search">
            <ReadmeText>
              Search the code in every repository you can read, all at once. New
              pushes are searchable right away, and it holds up on large
              repositories. There’s a file finder and a tree browser for when
              you already know roughly where something is.
            </ReadmeText>
          </ReadmeSection>

          <ReadmeSection id="apps">
            <ReadmeGrid
              items={[
                [
                  "Ghost Apps",
                  "Bots that install on repositories, like GitHub Apps, with their own permissions and webhooks",
                  "apps",
                ],
                [
                  "App marketplace",
                  "List your app at /apps with screenshots and categories so people can find it",
                  "apps/listing",
                ],
                [
                  "OAuth apps",
                  "Let people sign in to your tool with Ghost, with expiring tokens",
                  "oauth-apps",
                ],
                [
                  "Webhooks",
                  "Signed the way GitHub signs them, so you can verify deliveries with the code you already have",
                  "webhooks",
                ],
              ]}
            />
          </ReadmeSection>

          <ReadmeSection id="moving">
            <ReadmeGrid
              items={[
                [
                  "Import from GitHub",
                  "Bring a repository over, large ones included",
                ],
                ["Git LFS", "Big files work the way you’d expect", "git-lfs"],
                [
                  "Submodules",
                  "They link to the commit they’re pinned to, on Ghost, GitHub, GitLab and other hosts",
                  "submodules",
                ],
                [
                  "Organizations and teams",
                  "Give a contractor one repository and nothing else",
                ],
              ]}
            />
          </ReadmeSection>

          <ReadmeSection id="agents">
            <ReadmeText>
              Ask any public page for Markdown and you get Markdown back,
              comments and README included.{" "}
              <a
                href="/llms.txt"
                className="font-mono text-foreground hover:underline"
              >
                /llms.txt
              </a>{" "}
              tells agents what’s available and{" "}
              <code className="text-foreground">/openapi.json</code> describes
              the whole API.
            </ReadmeText>
            <ReadmeCode>
              <Prompt>{`curl -H "Accept: text/markdown" ${SITE_URL}/you/app/issues/42`}</Prompt>
            </ReadmeCode>
          </ReadmeSection>

          <ReadmeSection id="self-hosting">
            <ReadmeText>
              You need Docker with Compose v2 and about 4 GB of free memory for
              the first build. The setup script asks a few questions, writes the
              config and starts everything, including Ghost Sync if you want it.
              With a domain, HTTPS certificates are sorted out for you.
            </ReadmeText>
            <ReadmeCode>
              <Prompt>{`git clone ${SOURCE_URL}.git`}</Prompt>
              {"\n"}
              <Prompt>cd ghost && ./docker/setup.sh</Prompt>
            </ReadmeCode>
            <ReadmeText>
              <a
                href={`${DOCS_URL}/self-hosting`}
                className="text-primary hover:underline"
              >
                Read the self-hosting guide
              </a>{" "}
              for the details.
            </ReadmeText>
          </ReadmeSection>

          <ReadmeSection id="haunted">
            <ReadmeText>
              It’s called Ghost. Of course the API is haunted.
            </ReadmeText>
            <ReadmeCode>
              <Prompt>{`curl -sI ${API_URL}/api/v3 | grep -i "^x-"`}</Prompt>
              {`
X-Powered-By: Ectoplasm
X-Haunted-By: Somewhere, a rebase is still running.
X-Spookiness: 7/10
X-Clacks-Overhead: GNU Terry Pratchett`}
            </ReadmeCode>
          </ReadmeSection>
        </main>
      </div>

      <footer className="border-t">
        <div className="mx-auto flex w-full max-w-7xl flex-wrap gap-6 px-5 pt-7 pb-10 font-mono text-[13px] text-muted-foreground md:px-8">
          <span className="mr-auto">ghost</span>
          <a href={DOCS_URL} className="hover:text-foreground">
            docs
          </a>
          <Link href="/changelog" className="hover:text-foreground">
            changelog
          </Link>
          <a href={SOURCE_URL} className="hover:text-foreground">
            source
          </a>
        </div>
      </footer>
      <BugInvasion />
    </div>
  );
}
