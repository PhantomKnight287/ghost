"use client";

import { ListIcon } from "lucide-react";
import { useRef } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { SECTIONS } from "./sections";

/** The home page's table of contents as a sidebar. */
export function ContentsSidebar() {
  return (
    <nav
      aria-label="Contents"
      className="sticky top-8 flex flex-col gap-2.5 font-mono text-sm"
    >
      <span className="mb-1.5 text-xs tracking-[0.08em] text-muted-foreground uppercase">
        Contents
      </span>
      {SECTIONS.map((section) => (
        <a
          key={section.id}
          href={`#${section.id}`}
          className="text-muted-foreground hover:text-foreground"
        >
          {section.label}
        </a>
      ))}
    </nav>
  );
}

/** Below `md` the sidebar gives way to this button, which opens the same contents in a drawer from the right. */
export function ContentsDrawer() {
  // Radix hands focus back to the trigger on close, which would scroll straight back up past the section just picked.
  const picked = useRef(false);

  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button
          variant="outline"
          size="icon"
          aria-label="Table of contents"
          className="size-11 shrink-0 md:hidden"
        >
          <ListIcon />
        </Button>
      </DialogTrigger>
      <DialogContent
        onCloseAutoFocus={(event) => {
          if (picked.current) event.preventDefault();
          picked.current = false;
        }}
        className="top-0 right-0 left-auto flex h-dvh w-[min(300px,85%)] max-w-none translate-x-0 translate-y-0 flex-col gap-1 rounded-none border-l p-5 font-mono text-[15px] sm:max-w-none data-open:slide-in-from-right data-closed:slide-out-to-right"
      >
        <DialogTitle className="mb-2 font-mono text-xs font-normal tracking-[0.08em] text-muted-foreground uppercase">
          Contents
        </DialogTitle>
        {SECTIONS.map((section) => (
          <DialogClose key={section.id} asChild>
            <a
              href={`#${section.id}`}
              onClick={() => (picked.current = true)}
              className="border-b py-3 text-foreground"
            >
              {section.label}
            </a>
          </DialogClose>
        ))}
      </DialogContent>
    </Dialog>
  );
}
