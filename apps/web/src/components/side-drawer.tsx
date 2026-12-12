"use client";

import type { ComponentProps, ReactNode } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { cn } from "cn";

/** Below `md` a sidebar gives way to this button, pinned to the bottom right so it stays in reach while scrolling, which opens the same content in a drawer from the right. */
export function SideDrawer({
  label,
  icon,
  title,
  className,
  children,
  open,
  onOpenChange,
  ...content
}: {
  /** Names the floating button. */
  label: string;
  icon: ReactNode;
  title: string;
  children: ReactNode;
} & Pick<ComponentProps<typeof Dialog>, "open" | "onOpenChange"> &
  Pick<
    ComponentProps<typeof DialogContent>,
    "className" | "onCloseAutoFocus"
  >) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>
        <Button
          variant="outline"
          size="icon"
          aria-label={label}
          className="fixed right-4 bottom-4 z-40 size-12 rounded-full bg-background/80 shadow-lg backdrop-blur md:hidden"
        >
          {icon}
        </Button>
      </DialogTrigger>
      <DialogContent
        {...content}
        className={cn(
          "top-0 right-0 left-auto flex h-dvh overflow-y-auto overscroll-contain w-[min(300px,85%)] max-w-none translate-x-0 translate-y-0 flex-col gap-1 rounded-none border-l p-5 sm:max-w-none data-open:slide-in-from-right data-closed:slide-out-to-right",
          className,
        )}
      >
        <DialogTitle className="mb-2 font-mono text-xs font-normal tracking-[0.08em] text-muted-foreground uppercase">
          {title}
        </DialogTitle>
        {children}
      </DialogContent>
    </Dialog>
  );
}
