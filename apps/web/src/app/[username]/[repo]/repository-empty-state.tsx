import type { ReactNode } from "react";

import { Link } from "@/components/link";
import {
  CloneTransports,
  CloneUrlField,
  CommandsField,
} from "@/components/repositories/clone-popover";

export function RepositoryEmptyState({
  name,
  cloneUrl,
  sshCloneUrl,
  defaultBranch,
}: {
  name: string;
  cloneUrl: string;
  sshCloneUrl?: string;
  defaultBranch: string;
}) {
  return (
    <div className="flex flex-col gap-6 rounded-lg border p-6">
      <div className="flex flex-col gap-2">
        <h2 className="text-base font-semibold">Quick setup</h2>
        <p className="text-sm text-muted-foreground">
          This repository is empty. Push a commit and it shows up here.
        </p>
      </div>

      <CloneTransports
        http={
          <QuickSetup
            name={name}
            cloneUrl={cloneUrl}
            defaultBranch={defaultBranch}
            note={
              <>
                When git asks for a password, paste a{" "}
                <Link
                  href="/settings/tokens"
                  className="text-primary underline-offset-4 hover:underline"
                >
                  personal access token
                </Link>
                . Your login password will not work.
              </>
            }
          />
        }
        ssh={
          sshCloneUrl && (
            <QuickSetup
              name={name}
              cloneUrl={sshCloneUrl}
              defaultBranch={defaultBranch}
              note={
                <>
                  <Link
                    href="/settings/keys"
                    className="text-primary underline-offset-4 hover:underline"
                  >
                    Add an SSH key
                  </Link>{" "}
                  to your account first, or these commands will be refused.
                </>
              }
            />
          )
        }
      />
    </div>
  );
}

function QuickSetup({
  name,
  cloneUrl,
  defaultBranch,
  note,
}: {
  name: string;
  cloneUrl: string;
  defaultBranch: string;
  /** What git needs to sign in over this transport. */
  note: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-6">
      <CloneUrlField cloneUrl={cloneUrl} />
      <p className="-mt-4 text-sm text-muted-foreground">{note}</p>

      <Setup
        title="Start a new project"
        commands={[
          `echo "# ${name}" >> README.md`,
          "git init",
          "git add README.md",
          'git commit -m "first commit"',
          `git branch -M ${defaultBranch}`,
          `git remote add origin ${cloneUrl}`,
          `git push -u origin ${defaultBranch}`,
        ]}
      />

      <Setup
        title="Push a project you already have"
        commands={[
          `git remote add origin ${cloneUrl}`,
          "git push -u origin --all",
        ]}
        description="Is origin already taken, by GitHub for example? Put another name in its place, such as ghost."
      />
    </div>
  );
}

function Setup({
  title,
  description,
  commands,
}: {
  title: string;
  description?: string;
  commands: string[];
}) {
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold">{title}</h3>
      {description && (
        <p className="text-sm text-muted-foreground">{description}</p>
      )}
      <CommandsField commands={commands} />
    </div>
  );
}
