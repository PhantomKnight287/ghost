import path from 'node:path';
import { type Database, schema } from '@ghost/db';
import { Inject, Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';

import { DATABASE } from '../../database/database.module.js';
import { listCommits } from '../../lib/git/commits/list-commits.js';
import { isAncestor } from '../../lib/git/diff/diff.js';
import { lfsPointersIn } from '../../lib/git/lfs/lfs-pointer.js';
import {
  commitTree,
  mergeTree,
  packRange,
  rebaseCommits,
} from '../../lib/git/merge/merge.js';
import { addedCommits } from '../../lib/git/refs/added-commits.js';
import { pullHeadRef } from '../../lib/git/refs/pull-refs.js';
import { resolveCommit } from '../../lib/git/tree/resolve-ref.js';
import { PullRequestConflictError } from '../../lib/pull-requests/pull-requests.errors.js';
import { ownerNameOf } from '../../lib/repositories/access/repository-access.js';
import { refTargeted } from '../../lib/rulesets/ref-pattern.js';
import type {
  PullRequestRuleParameters,
  RefFacts,
  Ruleset,
  RuleType,
} from '../../lib/rulesets/rulesets.types.js';
import { CommitChecksService } from '../../resources/checks/commit-checks.service.js';
import type { MergeMethod } from '../../resources/pull-requests/dto/pull-request-changes.dto.js';
import type { LiveComparison } from '../../resources/pull-requests/pull-requests.service.js';
import { LfsService } from '../git/lfs/lfs.service.js';
import { CommitSigningService } from '../gpg/commit-signing.service.js';
import { CommitVerificationService } from '../gpg/commit-verification.service.js';
import { PullRequestRulesService } from '../rulesets/pull-request-rules.service.js';
import { RulesetVerdictsService } from '../rulesets/ruleset-verdicts.service.js';
import { UsersService } from '../users/users.service.js';

// ponytail: a squash message lists at most this many of the head's commits; older ones are left out of the body, not the tree.
const MAX_SQUASH_MESSAGES = 250;

/** The steps of landing a pull request on its base: building the merge, judging it against the rulesets, and packing what it adds. */
@Injectable()
export class MergeBuilderService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly users: UsersService,
    private readonly signing: CommitSigningService,
    private readonly verification: CommitVerificationService,
    private readonly lfs: LfsService,
    private readonly commitChecks: CommitChecksService,
    private readonly verdicts: RulesetVerdictsService,
    private readonly rules: PullRequestRulesService,
  ) {}

  /** Builds the merge commit of `git`'s head onto `git.baseSha`. `mergeBase` overrides the computed one: the head of the entry directly below, for an upper stack entry. `below` is the head of a merged entry below, whose commits a squash or rebase leaves out even when the range starts past it. */
  async build(
    git: LiveComparison,
    {
      method,
      mergeBase,
      below,
      title,
      message,
      committer,
    }: {
      method: MergeMethod;
      mergeBase?: string;
      below?: string;
      title?: string;
      message?: string;
      committer: { name: string; email: string };
    },
  ): Promise<string> {
    if (method === 'rebase') {
      const rebased = await rebaseCommits({
        gitDir: git.baseDirectory,
        alternates: git.alternates,
        onto: git.baseSha,
        from: mergeBase ?? git.mergeBase!,
        exclude: below ? [below] : [],
        to: git.headSha,
        committer,
        sign: this.signing.signer,
      });
      if (!rebased.clean) throw new PullRequestConflictError(rebased.conflicts);
      return rebased.tip;
    }

    const { tree, clean, conflicts } = await mergeTree({
      gitDir: git.baseDirectory,
      alternates: git.alternates,
      base: git.baseSha,
      head: git.headSha,
      mergeBase,
    });
    if (!clean) throw new PullRequestConflictError(conflicts);

    const { pullRequest } = git;
    if (method === 'squash') {
      const author = await this.users.getUserById(pullRequest.authorId);
      const fallback = await this.squashMessage({
        ...git,
        mergeBase: mergeBase ?? git.mergeBase,
        below,
      });
      const body = (message ?? fallback.message).trim();
      return commitTree({
        gitDir: git.baseDirectory,
        alternates: git.alternates,
        tree,
        parents: [git.baseSha],
        message: `${title ?? fallback.title}\n${body && `\n${body}\n`}`,
        author: { name: author.name, email: author.email },
        committer,
        sign: this.signing.signer,
      });
    }

    // a fork's branch name is ambiguous on its own, so the merge subject carries the owner exactly as the request was opened with
    let headLabel = pullRequest.headRef;
    if (git.head.id !== git.base.id) {
      const [owner] = await this.db
        .select({ username: ownerNameOf(schema.user, schema.organization) })
        .from(schema.repository)
        .innerJoin(schema.user, eq(schema.user.id, schema.repository.ownerId))
        .leftJoin(
          schema.organization,
          eq(schema.organization.id, schema.repository.organizationId),
        )
        .where(eq(schema.repository.id, git.head.id));
      headLabel = `${owner.username}:${pullRequest.headRef}`;
    }
    return commitTree({
      gitDir: git.baseDirectory,
      alternates: git.alternates,
      tree,
      parents: [git.baseSha, git.headSha],
      message: `${title ?? `Merge pull request #${pullRequest.number} from ${headLabel}`}\n`,
      author: committer,
      sign: this.signing.signer,
    });
  }

  /** What a squash commit says unless the merger rewrites it: the request title, then the head's commit messages oldest first. */
  async squashMessage({
    pullRequest,
    baseDirectory,
    env,
    mergeBase,
    below,
    headSha,
  }: {
    pullRequest: { title: string; number: number };
    baseDirectory: string;
    env?: Record<string, string>;
    mergeBase: string | null;
    below?: string;
    headSha: string;
  }) {
    const { commits } = await listCommits({
      gitDir: baseDirectory,
      env,
      ref: [headSha, `^${mergeBase}`, ...(below ? [`^${below}`] : [])],
      limit: MAX_SQUASH_MESSAGES,
    });
    return {
      title: `${pullRequest.title} (#${pullRequest.number})`,
      message: commits
        .reverse()
        .map(
          (commit) =>
            `* ${[commit.subject, commit.body].filter(Boolean).join('\n\n')}`,
        )
        .join('\n\n'),
    };
  }

  /** The verdict on moving the base to `mergeCommitSha`, with the pull request facts the rules need, judged against the head `git` loaded. */
  async judge(
    git: LiveComparison,
    {
      requesterId,
      method,
      mergeCommitSha,
      rulesets,
      belowHeadSha,
    }: {
      requesterId: string | null;
      /** Left out, the first method the rules allow is judged, so the answer does not hinge on one they forbid. */
      method?: MergeMethod;
      mergeCommitSha: string;
      rulesets?: Ruleset[];
      /** An upper stack entry's: it is up to date once its head holds the head of the entry below, which the merge it lands on holds too. */
      belowHeadSha?: string;
    },
  ) {
    const ref = `refs/heads/${git.pullRequest.baseRef}`;
    const applicable = await this.rules.applicable(
      git.base,
      git.baseDirectory,
      git.pullRequest.baseRef,
      rulesets,
    );
    const judged = method ?? applicable.allowedMethods[0] ?? 'merge';
    const verdict = await this.verdicts.judge({
      repository: git.base,
      gitDir: git.baseDirectory,
      userId: requesterId,
      write: 'pull_request_merge',
      transitions: [
        {
          ref,
          oldOid: Buffer.from(git.baseSha, 'hex'),
          newOid: Buffer.from(mergeCommitSha, 'hex'),
        },
      ],
      facts: new Map([
        [
          ref,
          {
            isFastForward: true,
            introducesMergeCommit: judged === 'merge',
            ...(await this.mergeConditions(git, {
              rulesets: applicable.rulesets.filter((ruleset) =>
                refTargeted(ruleset, ref, applicable.defaultBranch),
              ),
              method: judged,
              mergeCommitSha,
              belowHeadSha,
            })),
          },
        ],
      ]),
      rulesets: applicable.rulesets,
      pullRequest:
        applicable.pullRequestRules.length > 0
          ? await this.rules.factsOf(git, applicable.pullRequestRules, judged)
          : undefined,
    });
    return {
      verdict,
      allowedMethods: applicable.allowedMethods,
      // What GitHub's reviewDecision answers to: a rule that asks for approvals or code owners.
      reviewsRequired: applicable.pullRequestRules.some(
        (ruleset) =>
          ruleset.enforcement === 'active' &&
          ruleset.rules.some((rule) => {
            if (rule.type !== 'pull_request') return false;
            const parameters = rule.parameters as PullRequestRuleParameters;
            return (
              parameters.required_approving_review_count > 0 ||
              parameters.require_code_owner_review
            );
          }),
      ),
    };
  }

  /** Packs into `directory` what landing `merges`, in landing order, adds to the base, and copies the LFS objects a fork's merged commits point at into the base. The first merge's base tip is the one the push moves from. Returns the pack and the copied LFS objects, which the push must record. */
  async pack(
    directory: string,
    merges: { git: LiveComparison; mergeCommitSha: string }[],
  ) {
    const [{ git: first }] = merges;
    // The pull head ref is in the base log, so whatever it reaches was already written there by the last sync and only the merge itself is new.
    const pulledHeads = await Promise.all(
      merges.map(({ git }) =>
        resolveCommit(git.baseDirectory, pullHeadRef(git.pullRequest.number)),
      ),
    );
    // ponytail: excludes only the base tip and the pull heads, so objects on the base repository's other branches can be packed again. Exclude every base ref if entry size matters.
    const pack = await packRange({
      gitDir: first.baseDirectory,
      alternates: [...new Set(merges.flatMap(({ git }) => git.alternates))],
      // The head rides along even when a squash or rebase leaves it unreachable: a merged request reads its commits and diff from the base alone.
      include: merges.flatMap(({ git, mergeCommitSha }) => [
        mergeCommitSha,
        git.headSha,
      ]),
      exclude: [
        first.baseSha,
        ...pulledHeads.filter((sha): sha is string => sha !== null),
      ],
      prefix: path.join(directory, 'merge'),
    });

    // A fork's LFS objects stay in the fork, so the merge brings along the ones its commits point at. Bytes go first: a merge that fails afterwards leaves only orphans (0010).
    const lfsObjects: { oid: string; size: number }[] = [];
    for (const { git } of merges) {
      if (git.head.id === git.base.id) continue;
      // An object two merges point at is copied, and recorded, once.
      const missing = (
        await this.lfs.missingFrom(
          git.base.id,
          git.head.id,
          await lfsPointersIn({
            gitDir: git.headDirectory,
            include: [git.headSha],
            exclude: [git.mergeBase!],
          }),
        )
      ).filter(({ oid }) => !lfsObjects.some((copied) => copied.oid === oid));
      await this.lfs.copy(missing, git.head.id, git.base.id);
      lfsObjects.push(...missing);
    }
    return { pack, lfsObjects };
  }

  /** What status check and signature rules read about a merge: the head's statuses on the base repository, whether the head contains the base tip, and the commits the method lands that do not verify. Ghost writes the merge, squash or rebase commits itself, so they verify only while it can sign. */
  private async mergeConditions(
    git: LiveComparison,
    {
      rulesets,
      method,
      mergeCommitSha,
      belowHeadSha,
    }: {
      rulesets: Ruleset[];
      method: MergeMethod;
      mergeCommitSha: string;
      belowHeadSha?: string;
    },
  ): Promise<Partial<RefFacts>> {
    const wants = (type: RuleType) =>
      rulesets.some(
        (ruleset) =>
          ruleset.enforcement !== 'disabled' &&
          ruleset.rules.some((rule) => rule.type === type),
      );
    const conditions: Partial<RefFacts> = {};
    if (wants('required_status_checks')) {
      // A fork's statuses never count: its owner can post anything there.
      conditions.statuses =
        (
          await this.commitChecks.requiredChecks(git.base.id, [git.headSha])
        ).get(git.headSha) ?? [];
      conditions.upToDate = belowHeadSha
        ? await isAncestor(git.baseDirectory, belowHeadSha, git.headSha)
        : git.mergeBase === git.baseSha;
    }
    if (wants('required_signatures')) {
      const landed =
        method === 'merge'
          ? await addedCommits({
              gitDir: git.baseDirectory,
              env: git.env,
              transition: {
                ref: `refs/heads/${git.pullRequest.baseRef}`,
                oldOid: Buffer.from(git.baseSha, 'hex'),
                newOid: Buffer.from(git.headSha, 'hex'),
              },
            })
          : [];
      const verdicts = await this.verification.verifyCommits({
        gitDir: git.baseDirectory,
        env: git.env,
        commits: landed,
      });
      conditions.unverifiedCommits = [
        ...landed.flatMap(({ sha }) => {
          const verdict = verdicts.get(sha);
          return verdict?.verified
            ? []
            : [{ sha, reason: verdict?.reason ?? 'Unsigned' }];
        }),
        ...(this.signing.signer
          ? []
          : [
              {
                sha: mergeCommitSha,
                reason:
                  'Ghost cannot sign the commits it writes on this server',
              },
            ]),
      ];
    }
    return conditions;
  }
}
