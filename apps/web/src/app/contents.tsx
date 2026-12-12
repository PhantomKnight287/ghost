"use client";

import { ListIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { activeSection } from "./active-section";
import { SECTIONS, type SectionId } from "./sections";

/** The home page's table of contents as a sidebar, marking the section in view. */
export function ContentsSidebar() {
  const current = useCurrentSection();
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
          aria-current={section.id === current ? "location" : undefined}
          className="text-muted-foreground transition-colors hover:text-foreground aria-[current=location]:text-primary"
        >
          {section.label}
        </a>
      ))}
    </nav>
  );
}

/** The section the reader is in, measured on scroll and resize at most once a frame. */
function useCurrentSection() {
  const [current, setCurrent] = useState<SectionId | null>(null);
  useEffect(() => {
    let frame = 0;
    const measure = () => {
      frame = 0;
      const sections = SECTIONS.map(({ id }) => ({
        id,
        top: document.getElementById(id)!.getBoundingClientRect().top,
      }));
      const { scrollHeight } = document.documentElement;
      setCurrent(
        activeSection(
          sections,
          window.innerHeight / 3,
          window.scrollY + window.innerHeight >= scrollHeight - 2,
        ),
      );
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    measure();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, []);
  return current;
}

/** Below `md` the sidebar gives way to this button, pinned to the bottom right so it stays in reach while scrolling, which opens the same contents in a drawer from the right. */
export function ContentsDrawer() {
  const current = useCurrentSection();
  // Radix hands focus back to the trigger on close, which would scroll straight back up past the section just picked.
  const picked = useRef(false);

  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button
          variant="outline"
          size="icon"
          aria-label="Table of contents"
          className="fixed right-4 bottom-4 z-40 size-12 rounded-full bg-background/80 shadow-lg backdrop-blur md:hidden"
        >
          <ListIcon />
        </Button>
      </DialogTrigger>
      <DialogContent
        onCloseAutoFocus={(event) => {
          if (picked.current) event.preventDefault();
          picked.current = false;
        }}
        className="top-0 right-0 left-auto flex h-dvh overflow-y-auto overscroll-contain w-[min(300px,85%)] max-w-none translate-x-0 translate-y-0 flex-col gap-1 rounded-none border-l p-5 font-mono text-[15px] sm:max-w-none data-open:slide-in-from-right data-closed:slide-out-to-right"
      >
        <DialogTitle className="mb-2 font-mono text-xs font-normal tracking-[0.08em] text-muted-foreground uppercase">
          Contents
        </DialogTitle>
        {SECTIONS.map((section) => (
          <DialogClose key={section.id} asChild>
            <a
              href={`#${section.id}`}
              onClick={() => (picked.current = true)}
              aria-current={section.id === current ? "location" : undefined}
              className="border-b py-3 text-foreground aria-[current=location]:text-primary"
            >
              {section.label}
            </a>
          </DialogClose>
        ))}
      </DialogContent>
    </Dialog>
  );
}
