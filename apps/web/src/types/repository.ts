import type { ReactNode } from "react";

import type { RepositoryWatch } from "@/components/notifications/common";
import type { ViewerRole } from "@/lib/repository-role";

export type RepositoryParent = {
  username: string;
  slug: string;
  name: string;
};

export type RepositoryFrameProps = {
  viewer: string;
  viewerRole: ViewerRole | null;
  username: string;
  slug: string;
  name: string;
  description?: string | null;
  visibility: string;
  defaultBranch: string | null;
  branches?: string[];
  starCount: number;
  viewerHasStarred: boolean;
  /** How the viewer watches the repository; null for a signed-out visitor. Streamed, so the header renders before it lands. */
  watch: Promise<RepositoryWatch | null>;
  forkCount: number;
  openPullRequestCount: number;
  openIssueCount: number;
  parent?: RepositoryParent | null;
  /** Whether the file tree beside a file starts collapsed, from the viewer's cookie. */
  fileTreeCollapsed: boolean;
  /** Second column on the repository root, under the listing on a phone: what it is, then the `@sidebar` slot. */
  about: ReactNode;
  sidebar: ReactNode;
  children: ReactNode;
};
