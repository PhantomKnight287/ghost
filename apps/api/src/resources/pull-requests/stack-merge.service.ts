import { type Database, schema } from '@ghost/db';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { asc, eq, inArray } from 'drizzle-orm';

import { DATABASE } from '../../database/database.module.js';
import { atLeast } from '@ghost/permissions';
import { DomainError } from '../../domain/errors.js';
import type { Executor } from '../../lib/db/executor.js';
import { errorMessage } from '../../lib/error-message.js';
import { publishEvent } from '../../lib/events/events.js';
import { listCommits } from '../../lib/git/commits/list-commits.js';
import { isAncestor } from '../../lib/git/diff/diff.js';
import { fileBody } from '../../lib/git/protocol/git-request-body.js';
import { resolveDefaultRef } from '../../lib/git/tree/resolve-ref.js';
import {
  closeIssue,
  MAX_CLOSING_COMMITS,
} from '../../lib/issues/close-issue.js';
import { advanceStack } from '../../lib/pull-requests/advance-stack.js';
import { lockBaseBranch } from '../../lib/pull-requests/base-branch-lock.js';
import {
  StackChangedError,
  StackedLegacyMergeError,
  StackNotRebasedError,
} from '../../lib/pull-requests/stacks.errors.js';
import {
  NothingToMergeError,
  PullRequestBaseChangedError,
  PullRequestDraftError,
  PullRequestHeadMovedError,
  PullRequestNotOpenError,
  UnrelatedHistoriesError,
} from '../../lib/pull-requests/pull-requests.errors.js';
import {
  MergeMethodNotAllowedError,
  RulesetBypassRequiredError,
  RulesetViolationError,
} from '../../lib/rulesets/rulesets.errors.js';
import { allowedMergeMethods } from '../../lib/rulesets/evaluate-rulesets.js';
import type { RulesetVerdict } from '../../lib/rulesets/rulesets.types.js';
import {
  billedKindOf,
  storageAccountOf,
} from '../../lib/storage/storage-account.js';
import { MergeStorageQuotaExceededError } from '../../lib/storage/storage.errors.js';
import { withTempDir } from '../../lib/temp-dir.js';
import { LfsService } from '../../services/git/lfs/lfs.service.js';
import { RepositoryMaterializerService } from '../../services/git/materializer/repository-materializer.service.js';
import { PullRefsService } from '../../services/git/pull-refs/pull-refs.service.js';
import { PushTransactionService } from '../../services/git/wal/push-transaction.service.js';
import { IssueReferencesService } from '../../services/issues/issue-references.service.js';
import { MergeBuilderService } from '../../services/pull-requests/merge-builder.service.js';
import { RulesetVerdictsService } from '../../services/rulesets/ruleset-verdicts.service.js';
import { RuleSuitesService } from '../../services/rulesets/rule-suites.service.js';
import { StorageQuotaService } from '../../services/storage/storage-quota.service.js';
import { UsersService } from '../../services/users/users.service.js';
import type { MergeMethod } from './dto/pull-request-changes.dto.js';
import {
  type LiveComparison,
  PullRequestsService,
  type PullRequestRef,
} from './pull-requests.service.js';
import { StacksService } from './stacks.service.js';

type GroupVerdict = {
  violations: RulesetVerdict['violations'];
  bypassed: RulesetVerdict['bypassed'];
};

const violationKey = (violation: GroupVerdict['violations'][number]) =>
  `${violation.rulesetId}|${violation.rule}|${violation.requirement}|${violation.message}`;

/** What every one of the verdicts holds against the group: a refusal only one method meets is not the group's. */
const sharedBy = (verdicts: GroupVerdict[]): GroupVerdict => {
  const shared = (
    pick: (verdict: GroupVerdict) => GroupVerdict['violations'],
  ) =>
    pick(verdicts[0]!).filter((violation) =>
      verdicts.every((verdict) =>
        pick(verdict).some(
          (other) => violationKey(other) === violationKey(violation),
        ),
      ),
    );
  return {
    violations: shared((verdict) => verdict.violations),
    bypassed: shared((verdict) => verdict.bypassed),
  };
};

/** Merges a pull request together with every unmerged stack entry below it, bottom up, moving the base branch once. A request in no stack is a group of one, so this is every merge Ghost makes. */
@Injectable()
export class StackMergeService {
  private readonly logger = new Logger(StackMergeService.name);

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly pullRequests: PullRequestsService,
    private readonly stacks: StacksService,
    private readonly builder: MergeBuilderService,
    private readonly users: UsersService,
    private readonly ruleSuites: RuleSuitesService,
    private readonly quota: StorageQuotaService,
    private readonly lfs: LfsService,
    private readonly pushTransaction: PushTransactionService,
    private readonly references: IssueReferencesService,
    private readonly pullRefs: PullRefsService,
    private readonly materializer: RepositoryMaterializerService,
    private readonly verdicts: RulesetVerdictsService,
  ) {}

  /** The request, its stack and the stack's entries as they stand, with the base repository opened for a stack. */
  private async view(
    p: PullRequestRef & {
      requesterId: string;
      compat?: boolean;
    },
  ) {
    const { pullRequest, base } = await this.pullRequests.load({
      ...p,
      operation: p.operation ?? 'write',
    });
    if (pullRequest.state !== 'open')
      throw new PullRequestNotOpenError(pullRequest.state);
    const membership = (await this.stacks.stackOf([pullRequest.id])).get(
      pullRequest.id,
    );
    if (p.compat && membership) throw new StackedLegacyMergeError();
    const stack = membership
      ? await this.stacks.get({
          repositoryId: base.id,
          stackNumber: membership.number,
        })
      : null;
    const entries = stack?.entries ?? [
      {
        pullRequestId: pullRequest.id,
        number: pullRequest.number,
        title: pullRequest.title,
        state: 'open' as const,
        merged: false,
        draft: pullRequest.draft,
        // A gone branch falls back to the stored head, and opening the request then names the branch.
        headSha:
          (await this.pullRequests.branchTip(
            pullRequest.headRepositoryId,
            pullRequest.headRef,
          )) ?? pullRequest.headSha,
      },
    ];
    // Every head of a stack is in its repository: a fork cannot join one.
    const gitDir = stack ? await this.materializer.open(base) : null;
    return { pullRequest, base, stack, entries, gitDir };
  }

  /** What stands in the way of each entry up to the target, bottom first, merged entries included but never blocked. The one definition of "can this entry be merged with the group", shared by the merge and by what the web app shows before it. */
  private async walk(view: Awaited<ReturnType<StackMergeService['view']>>) {
    const { pullRequest, entries, gitDir } = view;
    const walked: {
      entry: (typeof entries)[number];
      named: number | undefined;
      below: (typeof entries)[number] | undefined;
      based: boolean;
      blockers: ('closed' | 'draft' | 'not_rebased')[];
    }[] = [];
    let unmerged = 0;
    for (const [index, entry] of entries.entries()) {
      const named =
        entry.number === pullRequest.number ? undefined : entry.number;
      const below = entries[index - 1];
      if (entry.merged) {
        walked.push({ entry, named, below, based: false, blockers: [] });
        if (named === undefined) break;
        continue;
      }
      const based =
        below !== undefined &&
        (await isAncestor(gitDir!, below.headSha, entry.headSha));
      const blockers: ('closed' | 'draft' | 'not_rebased')[] = [];
      if (entry.state !== 'open') blockers.push('closed');
      if (entry.draft) blockers.push('draft');
      // An upper member lands on the merge of the one below, so building it from a head that one no longer has would undo what changed there.
      if (unmerged > 0 && !based) blockers.push('not_rebased');
      unmerged++;
      walked.push({ entry, named, below, based, blockers });
      if (named === undefined) break;
    }
    return walked;
  }

  /** The request and every unmerged entry below it, bottom first, merging into `baseRef`; a request not in a stack is a group of one. `belowHeadSha` is the head of the entry directly below, merged or not, when the member's head holds it: always for every member but the first, which otherwise reads from the merge base, as it does too once the head below is not at or past it. Throws PullRequestNotOpenError / PullRequestDraftError / StackNotRebasedError naming the request at fault, and StackedLegacyMergeError for a stacked request when `compat` asks for GitHub's synchronous merge. `operation` is the access the caller needs: `read` only to inspect what a merge would do. */
  async group(
    p: PullRequestRef & {
      requesterId: string;
      compat?: boolean;
    },
  ) {
    const view = await this.view(p);
    const { pullRequest, base, stack } = view;
    // Every head of a stack is in its repository: a fork cannot join one.
    const members = [];
    for (const { entry, named, below, based, blockers } of await this.walk(
      view,
    )) {
      // A merge that committed since the request was read open: going on would take in every entry above it.
      if (entry.merged) {
        if (named === undefined) throw new PullRequestNotOpenError('merged');
        continue;
      }
      if (blockers.includes('closed'))
        throw new PullRequestNotOpenError(entry.state, named);
      if (blockers.includes('draft')) throw new PullRequestDraftError(named);
      if (blockers.includes('not_rebased'))
        throw new StackNotRebasedError(entry.number, below!.number);
      members.push({
        pullRequestId: entry.pullRequestId,
        number: entry.number,
        /** Set for every member but the target, so an error about it says which request it is. */
        named,
        headSha: entry.headSha,
        belowHeadSha: based ? below!.headSha : null,
        pullRequest:
          named === undefined
            ? pullRequest
            : (
                await this.pullRequests.load({
                  ...p,
                  number: entry.number,
                  operation: p.operation ?? 'write',
                })
              ).pullRequest,
      });
    }
    // The request left the stack since its membership was read, and what is left below it is not what was asked for.
    if (members.at(-1)?.pullRequestId !== pullRequest.id)
      throw new StackChangedError();
    return {
      stackId: stack?.id ?? null,
      base,
      baseRef: stack?.baseRef ?? pullRequest.baseRef,
      members,
    };
  }

  /** The unmerged entries a merge of this request takes in, bottom first with the target last, each with what blocks it, and what stays open above it; null when the request is in no stack. Reports blockers and never throws for one. */
  async inspectGroup(p: PullRequestRef & { requesterId: string }) {
    const view = await this.view({ ...p, operation: 'read' });
    if (!view.stack) return null;
    const includes = (await this.walk(view))
      .filter(({ entry }) => !entry.merged)
      .map(({ entry, named, blockers }) => ({
        number: entry.number,
        title: entry.title,
        target: named === undefined,
        blockers,
      }));
    const target = view.entries.findIndex(
      ({ number }) => number === view.pullRequest.number,
    );
    return {
      stackNumber: view.stack.number,
      includes,
      // What stays open above the request: it is retargeted when this one merges, but not merged with it.
      above: view.entries
        .slice(target + 1)
        .filter(({ merged }) => !merged)
        .map(({ number, title }) => ({ number, title })),
      base: view.base,
      baseRef: view.stack.baseRef,
    };
  }

  /** The merge methods the rulesets allow on the stack's base branch. An upper entry's own base is the branch below it, which no ruleset need name, so its own requirements cannot say. */
  private async allowedMethodsFor(
    base: Awaited<ReturnType<StackMergeService['view']>>['base'],
    baseRef: string,
  ) {
    const checked = await this.verdicts.checked(base.id);
    if (checked.length === 0) return allowedMergeMethods([], '', '');
    const defaultBranch = await this.verdicts.defaultBranchOf(
      base,
      await this.materializer.open(base),
    );
    return allowedMergeMethods(checked, `refs/heads/${baseRef}`, defaultBranch);
  }

  /** Builds and judges the group the way `mergeGroup` does and moves nothing: the violations and bypasses of the whole group, once each. It leaves only unreferenced objects in the base cache, as the merge does before its own judgment. */
  async judgeGroup(
    p: PullRequestRef & { requesterId: string; method?: MergeMethod },
  ) {
    const { base, baseRef, members } = await this.group({
      ...p,
      operation: 'read',
    });
    // No rules, nothing to judge, so nothing is built.
    if ((await this.verdicts.active(base.id)).length === 0)
      return { violations: [], bypassed: [] };
    const merger = await this.users.getUserById(p.requesterId);
    const merges = await this.buildAndJudge({
      requesterId: p.requesterId,
      method: p.method ?? 'merge',
      base,
      baseRef,
      members,
      committer: { name: merger.name, email: merger.email },
    });
    const once = <T extends GroupVerdict['violations'][number]>(list: T[]) => [
      ...new Map(list.map((v) => [violationKey(v), v])).values(),
    ];
    return {
      violations: once(merges.flatMap(({ verdict }) => verdict.violations)),
      bypassed: once(merges.flatMap(({ verdict }) => verdict.bypassed)),
    };
  }

  /** What `GET merge-requirements` answers: the request's own requirements, and for a stacked one the group a merge takes in and the rules' verdict on all of it. A group with a blocker is not built, since the merge would refuse it before any rule is asked. */
  async requirements(
    p: PullRequestRef & { requesterId: string; method?: MergeMethod },
  ) {
    const own = await this.pullRequests.mergeRequirements(p);
    const group = await this.inspectGroup(p);
    if (!group) return { ...own, stack: null };
    const clear = group.includes.every(({ blockers }) => blockers.length === 0);
    const allowed = await this.allowedMethodsFor(group.base, group.baseRef);
    // Building the group is real work, so only someone who could merge it asks for it.
    const judged =
      clear &&
      group.includes.length > 1 &&
      atLeast(group.base.viewerRole, 'write')
        ? await this.judgeAcrossMethods(p, allowed).catch((error: unknown) => {
            // A group the merge itself would refuse, such as one that does not apply, says so when merged.
            if (error instanceof DomainError)
              return { violations: [], bypassed: [] };
            throw error;
          })
        : { violations: [], bypassed: [] };
    return {
      ...own,
      allowedMethods: own.allowedMethods.filter((method) =>
        allowed.includes(method),
      ),
      stack: {
        stackNumber: group.stackNumber,
        baseRef: group.baseRef,
        includes: group.includes,
        above: group.above,
        groupViolations: judged.violations,
        groupBypassed: judged.bypassed,
      },
    };
  }

  /** The group's verdict under the method asked for; asked for none, under the first the rules allow, and only when that finds something, under the others too, keeping what every one refuses. A preview under one method can refuse what another would merge, such as unsigned commits a squash replaces with a signed one. */
  private async judgeAcrossMethods(
    p: PullRequestRef & { requesterId: string; method?: MergeMethod },
    allowed: MergeMethod[],
  ): Promise<GroupVerdict> {
    const methods = p.method
      ? [p.method]
      : allowed.length > 0
        ? allowed
        : ['merge' as const];
    const first = await this.judgeGroup({ ...p, method: methods[0] });
    if (
      methods.length === 1 ||
      (first.violations.length === 0 && first.bypassed.length === 0)
    )
      return first;
    const rest = await Promise.all(
      methods.slice(1).map((method) => this.judgeGroup({ ...p, method })),
    );
    return sharedBy([first, ...rest]);
  }

  /** Builds each member's merge commit onto the one below and judges it against the stack base, bottom first. A refusal other than a rule's, such as a head that moved, throws. */
  private async buildAndJudge(p: {
    requesterId: string;
    method: MergeMethod;
    title?: string;
    message?: string;
    base: Awaited<ReturnType<StackMergeService['group']>>['base'];
    baseRef: string;
    members: Awaited<ReturnType<StackMergeService['group']>>['members'];
    committer: { name: string; email: string };
  }) {
    const { base, baseRef, members, method, committer } = p;
    const merges: {
      member: (typeof members)[number];
      git: LiveComparison;
      mergeCommitSha: string;
      verdict: RulesetVerdict;
      belowHeadSha: string | null;
    }[] = [];
    for (const [index, member] of members.entries()) {
      const { named } = member;
      // An upper entry lands as if it had been retargeted to the stack base, onto the merge of the entry below, so it is built and judged there.
      const git = await this.pullRequests.openLive(
        { ...member.pullRequest, baseRef },
        base,
        // An open request always has its head: a repository heading one cannot be deleted.
        member.pullRequest.headRepositoryId!,
        { baseSha: merges.at(-1)?.mergeCommitSha },
      );
      if (git.headSha !== member.headSha)
        throw new PullRequestHeadMovedError(named);
      // The bottom reads from the merged entry below only while that head is at or past the merge base; once the base is merged in, the merge base is the later one.
      const belowHeadSha =
        index === 0 &&
        member.belowHeadSha &&
        git.mergeBase &&
        !(await isAncestor(
          git.baseDirectory,
          git.mergeBase,
          member.belowHeadSha,
        ))
          ? null
          : member.belowHeadSha;
      const from = belowHeadSha ?? git.mergeBase;
      if (!from) throw new UnrelatedHistoriesError();
      if (from === git.headSha) throw new NothingToMergeError(named);
      const mergeCommitSha = await this.builder.build(git, {
        method,
        mergeBase: belowHeadSha ?? undefined,
        below: member.belowHeadSha ?? undefined,
        title: named === undefined ? p.title : undefined,
        message: named === undefined ? p.message : undefined,
        committer,
      });
      // A rebase drops merge commits, so a head made only of them replays to nothing.
      if (mergeCommitSha === git.baseSha) throw new NothingToMergeError(named);
      // Judged before anything is copied or packed, so a refused merge leaves nothing behind.
      const { verdict } = await this.builder.judge(git, {
        requesterId: p.requesterId,
        method,
        mergeCommitSha,
        // The group's bottom lands on the base tip itself, so it is judged up to date against that, whatever its range is read from.
        belowHeadSha: index > 0 ? belowHeadSha! : undefined,
      });
      merges.push({ member, git, mergeCommitSha, verdict, belowHeadSha });
    }

    return merges;
  }

  /** Builds, judges, commits and records the group through one `commitPush`, the same commit point a `git push` uses. `title` and `message` are the target request's; the others merge with their defaults. Returns the target request's merge commit, which the base now points at. */
  async mergeGroup(
    p: PullRequestRef & {
      requesterId: string;
      method?: MergeMethod;
      title?: string;
      message?: string;
      expectedHeadSha?: string;
      /** The merger ticked the box to merge over what they may bypass. */
      bypassRules?: boolean;
      /** GitHub's synchronous APIs merge over bypassable requirements without asking, as GitHub does, and never merge a stack's group: those go through merge-async. */
      compat?: boolean;
      /** Run where the merge commits, before the base moves: throws once the caller can no longer stand behind the merge. */
      assertOwner?: (tx: Executor) => Promise<void>;
      /** The stack the merge was accepted for, null for a lone request: a group read from any other is refused. */
      admittedStackId?: string | null;
    },
  ) {
    const { stackId, base, baseRef, members } = await this.group(p);
    if (p.admittedStackId !== undefined && p.admittedStackId !== stackId)
      throw new StackChangedError();
    const target = members.at(-1)!;
    if (p.expectedHeadSha && p.expectedHeadSha !== target.headSha)
      throw new PullRequestHeadMovedError();

    const method = p.method ?? 'merge';
    const merger = await this.users.getUserById(p.requesterId);
    const committer = { name: merger.name, email: merger.email };
    const merges = await this.buildAndJudge({
      requesterId: p.requesterId,
      method,
      title: p.title,
      message: p.message,
      base,
      baseRef,
      members,
      committer,
    });

    const first = merges[0]!;
    const last = merges.at(-1)!;
    const violations = merges.flatMap(({ verdict }) => verdict.violations);
    const bypassed = merges.flatMap(({ verdict }) => verdict.bypassed);
    // Asking the bypasser to opt in decides nothing, so it is not recorded; the retry with bypassRules is.
    if (
      violations.length === 0 &&
      bypassed.length > 0 &&
      !p.bypassRules &&
      !p.compat
    )
      throw new RulesetBypassRequiredError(bypassed);
    // The push moves the base once, so it carries one transition, from the tip the bottom request was judged on to the target's merge.
    const verdict: RulesetVerdict = {
      write: 'pull_request_merge',
      transitions: [
        {
          ...first.verdict.transitions[0]!,
          newOid: Buffer.from(last.mergeCommitSha, 'hex'),
        },
      ],
      violations,
      bypassed,
      suites: merges.flatMap(({ verdict }) => verdict.suites),
    };

    // Each request's rules are attempted in its own name, bottom first, so the first refused one is the one reported and recorded, and nothing lands.
    const land = merges.reduceRight<
      () => Promise<{ seq: number; retargeted: string | null }>
    >(
      (write, { member, verdict }) =>
        () => {
          const methodRefused = verdict.violations.find(
            ({ requirement }) => requirement === 'merge_method',
          );
          return this.ruleSuites.attempt(
            {
              repositoryId: base.id,
              actorId: p.requesterId,
              verdict,
              pullRequestId: member.pullRequestId,
              refusal:
                p.compat && methodRefused
                  ? new MergeMethodNotAllowedError(methodRefused.message)
                  : member.named === undefined
                    ? undefined
                    : new RulesetViolationError(
                        verdict.violations,
                        member.named,
                      ),
            },
            write,
          );
        },
      () =>
        withTempDir('ghost-merge-', async (directory) => {
          const { pack, lfsObjects } = await this.builder.pack(
            directory,
            merges,
          );

          // The rows stay locked until the merge is recorded, so no request can be closed, turned into a draft or pushed to between these checks and the push. Nothing that can fail after the push belongs in here: a rollback would leave the branch merged and the requests open.
          return this.db.transaction(async (tx) => {
            // The base branch, then the stack, before any request row, in StacksService's order, and each issue before its request, as closing and reopening take them.
            await lockBaseBranch(tx, base.id, baseRef);
            // A deleted base moves the stack, and a branch restored at the judged tip would still take the push.
            if (
              stackId &&
              (await this.stacks.lock(tx, stackId)).baseRef !== baseRef
            )
              throw new StackChangedError();
            await tx
              .select({ id: schema.issue.id })
              .from(schema.issue)
              .where(
                inArray(
                  schema.issue.id,
                  merges.map(({ member }) => member.pullRequest.issueId),
                ),
              )
              .orderBy(asc(schema.issue.id))
              .for('no key update');
            for (const { member } of merges) {
              const { named } = member;
              const [locked] = await tx
                .select({
                  state: schema.pullRequest.state,
                  draft: schema.pullRequest.draft,
                  baseRef: schema.pullRequest.baseRef,
                })
                .from(schema.pullRequest)
                .where(eq(schema.pullRequest.id, member.pullRequestId))
                .for('update');
              if (locked!.draft) throw new PullRequestDraftError(named);
              if (locked!.state !== 'open')
                throw new PullRequestNotOpenError(locked!.state, named);
              // A stacked request's base moves only with its stack, whose base was checked under its lock above.
              if (!stackId && locked!.baseRef !== baseRef)
                throw new PullRequestBaseChangedError();
              if (
                (await this.pullRequests.branchTip(
                  member.pullRequest.headRepositoryId,
                  member.pullRequest.headRef,
                  tx,
                )) !== member.headSha
              )
                throw new PullRequestHeadMovedError(named);
            }
            // Read under the locks: the stack lock holds its entries still, and the target's row lock waits out a stack being created around a lone request.
            const [joined] = await tx
              .select({ stackId: schema.pullRequestStackEntry.stackId })
              .from(schema.pullRequestStackEntry)
              .where(
                eq(
                  schema.pullRequestStackEntry.pullRequestId,
                  target.pullRequestId,
                ),
              );
            if ((joined?.stackId ?? null) !== stackId)
              throw new StackChangedError();
            if (stackId) {
              const entries = await tx
                .select({
                  id: schema.pullRequestStackEntry.pullRequestId,
                  state: schema.pullRequest.state,
                })
                .from(schema.pullRequestStackEntry)
                .innerJoin(
                  schema.pullRequest,
                  eq(
                    schema.pullRequest.id,
                    schema.pullRequestStackEntry.pullRequestId,
                  ),
                )
                .where(eq(schema.pullRequestStackEntry.stackId, stackId))
                .orderBy(asc(schema.pullRequestStackEntry.position));
              const unmerged = entries
                .slice(
                  0,
                  entries.findIndex(({ id }) => id === target.pullRequestId) +
                    1,
                )
                .filter(({ state }) => state !== 'merged')
                .map(({ id }) => id);
              if (
                unmerged.join() !==
                members.map(({ pullRequestId }) => pullRequestId).join()
              )
                throw new StackChangedError();
            }
            await this.quota.assertRoom(
              storageAccountOf(base),
              billedKindOf(base, 'repository'),
              MergeStorageQuotaExceededError,
              tx,
            );
            if (lfsObjects.length > 0) {
              await this.quota.assertRoom(
                storageAccountOf(base),
                billedKindOf(base, 'lfs'),
                MergeStorageQuotaExceededError,
                tx,
              );
              await this.lfs.record(tx, lfsObjects, base.id);
            }
            await p.assertOwner?.(tx);

            const { seq } = await this.pushTransaction.commitPush({
              repoId: base.id,
              transitions: verdict.transitions,
              body: fileBody(pack.path, pack.size),
              packOffset: 0,
              actor: { userId: p.requesterId, verdict },
            });

            for (const {
              member,
              git,
              mergeCommitSha,
              verdict,
              belowHeadSha,
            } of merges) {
              const { issueId } = member.pullRequest;
              await tx
                .update(schema.pullRequest)
                .set({
                  state: 'merged',
                  mergeCommitSha,
                  headSha: git.headSha,
                  mergedAt: new Date(),
                  // After a squash or rebase the merge's first parent is a copy of the request below, without its head, so a request above another is read from that head instead.
                  closedBaseSha: belowHeadSha,
                })
                .where(eq(schema.pullRequest.id, member.pullRequestId));
              await closeIssue(tx, {
                issueId,
                actorId: p.requesterId,
                type: 'merged',
                commitSha: mergeCommitSha,
                // An upper request keeps the lower one's branch as its base, so the branch the stack landed on is recorded here.
                details: { ref: baseRef },
              });
              if (verdict.bypassed.length > 0) {
                await tx.insert(schema.issueEvent).values({
                  issueId,
                  actorId: p.requesterId,
                  type: 'rules_bypassed',
                  details: { violations: verdict.bypassed },
                });
                await publishEvent(tx, {
                  type: 'pull_request.rules_bypassed',
                  repositoryId: base.id,
                  actorId: p.requesterId,
                  payload: { issueId },
                });
              }
            }
            // From the group's bottom, once every member reads merged: the next unmerged entry is the one above the target.
            const retargeted = await advanceStack(tx, {
              pullRequestId: first.member.pullRequestId,
              landedOn: baseRef,
              // The base is locked and was just moved to the target's merge, so no storage read can fail the merge after its push.
              branchTip: async () => last.mergeCommitSha,
            });
            return { seq, retargeted };
          });
        }),
    );
    const { seq, retargeted } = await land();

    // The base moved, so every other request into it needs a new test merge, and a request from the base branch just gained its commits; the merged ones only need their heads pinned to what merged.
    for (const { member } of merges)
      this.pullRefs.syncInBackground(member.pullRequestId);
    if (retargeted) this.pullRefs.syncInBackground(retargeted);
    // The merge has landed: one request's references failing must not skip the others' or the push's bookkeeping.
    for (const { member, git, mergeCommitSha } of merges) {
      try {
        // Only a merge into the default branch closes anything, the same rule GitHub follows.
        if (
          (await resolveDefaultRef({ gitDir: git.baseDirectory })) !==
          `refs/heads/${baseRef}`
        )
          continue;
        const { commits } = await listCommits({
          gitDir: git.baseDirectory,
          env: git.env,
          // What landed on the base: the head's own commits, or their squashed or rebased copies.
          ref: `${git.baseSha}..${method === 'merge' ? git.headSha : mergeCommitSha}`,
          limit: MAX_CLOSING_COMMITS,
        });
        await this.db.transaction(async (tx) => {
          await this.references.recordCommits(tx, {
            repository: base,
            actorId: p.requesterId,
            commits,
          });
          await this.references.closeReferenced(tx, {
            sources: [
              { type: 'issue', id: member.pullRequest.issueId },
              ...commits.map((commit) => ({
                type: 'commit' as const,
                id: commit.sha,
              })),
            ],
            actorId: p.requesterId,
            sourceIssueId: member.pullRequest.issueId,
          });
        });
      } catch (error) {
        this.logger.warn(
          `References of merged pull request ${member.pullRequestId} were not recorded: ${errorMessage(error)}`,
        );
      }
    }
    await this.pullRequests
      .afterPush({
        repositoryId: base.id,
        transitions: verdict.transitions,
        pushedBy: p.requesterId,
      })
      .catch((error: unknown) =>
        this.logger.warn(
          `Bookkeeping after merging into ${base.id} failed: ${errorMessage(error)}`,
        ),
      );

    return { mergeCommitSha: last.mergeCommitSha, seq };
  }
}
