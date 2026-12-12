"use client";

import { ListIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { SideDrawer } from "@/components/side-drawer";
import { DialogClose } from "@/components/ui/dialog";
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

export function ContentsDrawer() {
  const current = useCurrentSection();
  // Radix hands focus back to the trigger on close, which would scroll straight back up past the section just picked.
  const picked = useRef(false);

  return (
    <SideDrawer
      label="Table of contents"
      icon={<ListIcon />}
      title="Contents"
      onCloseAutoFocus={(event) => {
        if (picked.current) event.preventDefault();
        picked.current = false;
      }}
      className="font-mono text-[15px]"
    >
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
    </SideDrawer>
  );
}
