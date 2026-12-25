"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useQuery } from "@tanstack/react-query";
import { useAction } from "next-safe-action/hooks";
import { type ReactNode, useState } from "react";
import { Controller, useForm, useWatch } from "react-hook-form";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldSeparator,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { apiClient, unwrap } from "@/lib/api/client";

import { createRepository, importRepository } from "./actions";
import { newRepositorySchema, type NewRepositoryInput } from "./common";
import { GitHubSourceField } from "./github-source-field";
import { InitialFilesFields } from "./initial-files-fields";
import { VisibilityField } from "./visibility-field";

export function NewRepositoryDialog({
  children,
  owners,
  defaultOwner,
  importing = false,
  importError,
  defaultOpen,
  onOpenChange,
}: {
  /** What opens it; left out when it opens on its own. */
  children?: ReactNode;
  owners: string[];
  defaultOwner: string;
  /** Starts on the GitHub import rather than an empty repository. */
  importing?: boolean;
  /** Why GitHub could not be connected, when it just sent the viewer back without a link. */
  importError?: string;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  return (
    <Dialog defaultOpen={defaultOpen} onOpenChange={onOpenChange}>
      {children && <DialogTrigger asChild>{children}</DialogTrigger>}

      <DialogContent
        className="sm:max-w-lg"
        onOpenAutoFocus={(event) => {
          // The first focusable control leaves for GitHub or switches the form, so typing goes to the name instead.
          const name = document.getElementById("repository-name");
          if (!name) return;
          event.preventDefault();
          name.focus();
        }}
      >
        {/* Mounted with the dialog, and again when the session arrives, so the owner is never the empty one from before it loaded. */}
        <NewRepositoryForm
          key={defaultOwner}
          owners={owners}
          defaultOwner={defaultOwner}
          startImporting={importing}
          importError={importError}
        />
      </DialogContent>
    </Dialog>
  );
}

function NewRepositoryForm({
  owners,
  defaultOwner,
  startImporting,
  importError,
}: {
  owners: string[];
  defaultOwner: string;
  startImporting: boolean;
  importError?: string;
}) {
  const [importing, setImporting] = useState(startImporting);
  const {
    control,
    register,
    handleSubmit,
    getValues,
    setError,
    setValue,
    formState: { errors },
  } = useForm<NewRepositoryInput>({
    resolver: zodResolver(newRepositorySchema),
    defaultValues: {
      owner: defaultOwner,
      name: "",
      description: "",
      visibility: "public",
      source: "",
      readme: false,
      gitignoreTemplate: "",
      licenseTemplate: "",
    },
  });

  const typedName = useWatch({ control, name: "name" });
  const create = useAction(createRepository);
  const startImport = useAction(importRepository);
  const isExecuting = create.isExecuting || startImport.isExecuting;
  const { result } = importing ? startImport : create;

  const { data: github, error: githubError } = useQuery({
    queryKey: ["github-import"],
    queryFn: async () => {
      const data = await unwrap(apiClient.GET("/api/imports/github"));
      return data;
    },
  });

  // Organizations whose policy lets the viewer create repositories there, on top of the accounts the caller passed.
  const { data: organizations = [] } = useQuery({
    queryKey: ["my-organizations"],
    enabled: owners.length > 0,
    queryFn: async () => {
      const data = await unwrap(apiClient.GET("/api/organizations"));
      return data.organizations
        .filter((organization) => organization.canCreateRepositories)
        .map((organization) => organization.slug);
    },
  });
  const choices = [...new Set([...owners, ...organizations])];

  // There is nothing to name until GitHub is connected and a repository can be picked.
  const showsFields = !importing || Boolean(github?.connected);

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {importing ? "Import a repository" : "Create a new repository"}
        </DialogTitle>
        <DialogDescription>
          {importing
            ? "Copy a repository from GitHub, with its releases, issues and pull requests."
            : "A repository holds a project's files and their history."}{" "}
          {github?.enabled && (
            <button
              type="button"
              className="text-primary underline-offset-4 hover:underline"
              onClick={() => {
                setImporting(!importing);
                setValue("source", "");
              }}
            >
              {importing
                ? "Create an empty one instead"
                : "Import from GitHub instead"}
            </button>
          )}
        </DialogDescription>
      </DialogHeader>

      <form
        onSubmit={handleSubmit(({ source, ...input }) => {
          const organization = organizations.includes(input.owner)
            ? input.owner
            : undefined;
          if (!importing) {
            create.execute({ ...input, organization });
          } else if (source) {
            startImport.execute({ ...input, source, organization });
          } else {
            setError("source", { message: "Choose a repository to import." });
          }
        })}
        className="contents"
      >
        <FieldGroup>
          {importing && !github && !githubError && (
            <Skeleton className="h-16 w-full" />
          )}
          {importing && githubError && (
            <FieldError>{githubError.message}</FieldError>
          )}
          {importing && github && (
            <Controller
              control={control}
              name="source"
              render={({ field }) => (
                <GitHubSourceField
                  id="repository-source"
                  connected={github.connected}
                  owner={defaultOwner}
                  error={
                    errors.source ??
                    (importError ? { message: importError } : undefined)
                  }
                  value={field.value}
                  onChange={(source) => {
                    field.onChange(source);
                    // The GitHub name is the likeliest name here too.
                    const name = source.split("/")[1];
                    if (name && !getValues("name")) setValue("name", name);
                  }}
                />
              )}
            />
          )}

          {showsFields && (
            <>
              <div className="flex items-start gap-2">
                <Field className="w-40 shrink-0">
                  <FieldLabel htmlFor="repository-owner">Owner</FieldLabel>
                  <Controller
                    control={control}
                    name="owner"
                    render={({ field }) => (
                      <Select
                        value={field.value}
                        onValueChange={field.onChange}
                      >
                        <SelectTrigger id="repository-owner" className="w-full">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {choices.map((owner) => (
                            <SelectItem key={owner} value={owner}>
                              {owner}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}
                  />
                  <FieldError errors={[errors.owner]} />
                </Field>

                <span className="pt-6 text-lg text-muted-foreground">/</span>

                <Field>
                  <FieldLabel htmlFor="repository-name">
                    Repository name
                  </FieldLabel>
                  <Input
                    id="repository-name"
                    placeholder="my-project"
                    autoComplete="off"
                    aria-invalid={Boolean(errors.name)}
                    {...register("name")}
                  />
                  <FieldError errors={[errors.name]} />
                  {/\s/.test(typedName) && !errors.name && (
                    <FieldDescription>
                      Will be created as {typedName.trim().replace(/\s+/g, "-")}
                    </FieldDescription>
                  )}
                </Field>
              </div>

              <Field>
                <FieldLabel htmlFor="repository-description">
                  Description
                  <span className="font-normal text-muted-foreground">
                    (optional)
                  </span>
                </FieldLabel>
                <Textarea
                  id="repository-description"
                  placeholder="What is this project about?"
                  rows={3}
                  aria-invalid={Boolean(errors.description)}
                  {...register("description")}
                />
                <FieldError errors={[errors.description]} />
              </Field>

              <FieldSeparator />

              <Controller
                control={control}
                name="visibility"
                render={({ field }) => (
                  <VisibilityField
                    id="repository-visibility"
                    value={field.value}
                    onChange={field.onChange}
                  />
                )}
              />

              {!importing && (
                <>
                  <FieldSeparator />
                  <InitialFilesFields control={control} />
                </>
              )}
            </>
          )}

          {result.serverError && <FieldError>{result.serverError}</FieldError>}
        </FieldGroup>

        <DialogFooter className="mt-6">
          <DialogClose asChild>
            <Button type="button" variant="outline">
              Cancel
            </Button>
          </DialogClose>
          {showsFields && (
            <Button type="submit" disabled={isExecuting}>
              {isExecuting && <Spinner />}
              {importing ? "Import repository" : "Create repository"}
            </Button>
          )}
        </DialogFooter>
      </form>
    </>
  );
}
