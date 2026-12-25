"use client";

import { Trash2 } from "lucide-react";
import { useAction } from "next-safe-action/hooks";

import { deleteTag } from "@/components/releases/actions";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";

export function DeleteTagButton({
  username,
  repo,
  tag,
}: {
  username: string;
  repo: string;
  tag: string;
}) {
  const { execute, isExecuting, result } = useAction(deleteTag);

  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button variant="outline" size="sm" aria-label={`Delete ${tag}`}>
          <Trash2 />
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete {tag}?</AlertDialogTitle>
          <AlertDialogDescription>
            The tag is removed from the repository; its commits stay. Clones
            that already have it keep their copy.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {result.serverError && <FieldError>{result.serverError}</FieldError>}
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <Button
            variant="destructive"
            disabled={isExecuting}
            onClick={() => execute({ username, repo, tag })}
          >
            {isExecuting && <Spinner />}
            Delete tag
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
