import type { Metadata } from "next";
import { ReferencedThreads } from "@/components/referenced-threads";
import { timelineTexts } from "@/components/issues/common";
import { UserLink } from "@/components/users/user-link";
import { CommentBox } from "@/components/issues/comments";
import { EditHistory } from "@/components/issues/edit-history";
import { EditableField } from "@/components/issues/editable-field";
import { Timeline } from "@/components/issues/timeline";
import {
  createServerClient,
  getServerSession,
  getViewerRole,
  notFoundIfHidden,
} from "@/lib/api/server";
import { pageLinks } from "@/lib/agent-pages";
import { atLeast } from "@ghost/permissions";

import { PinButton } from "@/components/issues/pin-button";
import { AssigneeEditor } from "./assignee-editor";
import { DeleteIssueButton } from "./delete-issue-button";
import { LabelEditor } from "./label-editor";

export async function generateMetadata({
  params,
}: PageProps<"/[username]/[repo]/issues/[number]">): Promise<Metadata> {
  const { username, repo, number } = await params;
  return pageLinks(`/${username}/${repo}/issues/${number}`);
}

export default async function IssuePage({
  params,
}: PageProps<"/[username]/[repo]/issues/[number]">) {
  const { username, repo, number } = await params;

  const [session, client, role] = await Promise.all([
    getServerSession(),
    createServerClient(),
    getViewerRole(username, repo),
  ]);

  const canTriage = atLeast(role, "triage");
  const path = { username, repo, number: Number(number) };
  const [issue, timeline, labels] = await Promise.all([
    client.GET("/api/repositories/{username}/{repo}/issues/{number}", {
      params: { path },
    }),
    client.GET("/api/repositories/{username}/{repo}/issues/{number}/timeline", {
      params: { path },
    }),
    // Only whoever can change the issue's labels chooses among them.
    canTriage
      ? client.GET("/api/repositories/{username}/{repo}/labels", {
          params: { path: { username, repo } },
        })
      : null,
  ]);

  notFoundIfHidden(issue.response);
  if (!issue.data) throw new Error(`Failed to load issue #${number}`);
  notFoundIfHidden(timeline.response);

  const viewer = session?.user.username;
  // Server-computed: the author, or whoever can write to the repository.
  const canEdit = issue.data.viewerCanEdit;

  return (
    <ReferencedThreads
      repository={{ username, repo }}
      texts={[issue.data.body, ...timelineTexts(timeline.data?.timeline ?? [])]}
    >
      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1fr)_260px]">
        <div className="flex min-w-0 flex-col gap-4">
          <EditableField
            username={username}
            repo={repo}
            number={Number(number)}
            noun="issue"
            field="body"
            value={issue.data.body ?? ""}
            canEdit={canEdit}
            header={
              <>
                <UserLink
                  username={issue.data.authorUsername}
                  name={issue.data.authorName}
                  via={issue.data.viaApp}
                />
                <EditHistory
                  username={username}
                  repo={repo}
                  targetType="issue"
                  targetId={issue.data.id}
                  lastEdit={issue.data.lastEdit}
                />
              </>
            }
          />

          <Timeline
            username={username}
            repo={repo}
            number={Number(number)}
            viewer={viewer}
            canModerate={atLeast(role, "write")}
            items={timeline.data?.timeline ?? []}
            noun="issue"
          />

          <CommentBox
            username={username}
            repo={repo}
            number={Number(number)}
            signedIn={Boolean(viewer)}
            state={issue.data.state}
            canChangeState={canEdit || canTriage}
          />
        </div>

        <aside className="flex flex-col gap-4 lg:pt-0">
          <LabelEditor
            username={username}
            repo={repo}
            number={Number(number)}
            attached={issue.data.labels}
            available={labels?.data?.labels ?? []}
            canEdit={canTriage}
            canManage={atLeast(role, "write")}
          />
          <AssigneeEditor
            username={username}
            repo={repo}
            number={Number(number)}
            assignees={issue.data.assignedUsers}
            viewer={viewer}
            canEdit={canTriage}
          />
          {atLeast(role, "write") && (
            <PinButton
              username={username}
              repo={repo}
              number={Number(number)}
              noun="issue"
              pinned={issue.data.pinned}
            />
          )}
          {atLeast(role, "admin") && (
            <div className="border-t pt-4">
              <DeleteIssueButton
                username={username}
                repo={repo}
                number={Number(number)}
              />
            </div>
          )}
        </aside>
      </div>
    </ReferencedThreads>
  );
}
