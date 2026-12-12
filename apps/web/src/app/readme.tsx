import { ArrowUpRight } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";

import { DOCS_URL } from "@/lib/env";
import { cn } from "@/lib/utils";
import { ReplayButton } from "./replay-button";
import { SECTIONS, type SectionId } from "./sections";

/** A `##` section of the home page, titled by its entry in the contents. */
export function ReadmeSection({
  id,
  children,
}: {
  id: SectionId;
  children: ReactNode;
}) {
  const title = SECTIONS.find((section) => section.id === id)!.label;
  return (
    <section id={id} className="flex scroll-mt-8 flex-col gap-4">
      <h2 className="border-b pb-2.5 text-[28px] font-semibold tracking-[-0.02em]">
        <span
          aria-hidden
          className="font-mono font-normal text-muted-foreground"
        >
          ##
        </span>{" "}
        {title}
      </h2>
      {children}
    </section>
  );
}

export function ReadmeText({ children }: { children: ReactNode }) {
  return (
    <p className="max-w-3xl leading-relaxed text-pretty text-muted-foreground">
      {children}
    </p>
  );
}

/** Commands and output; a `$` line is typed, the rest is what came back. */
export function ReadmeCode({
  label,
  className,
  children,
}: {
  /** Names the block for screen readers when the surrounding text does not. */
  label?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <pre
      aria-label={label}
      className={cn(
        "overflow-x-auto rounded-xl border bg-card px-5 py-4 font-mono text-sm leading-7 whitespace-pre-wrap text-card-foreground [overflow-wrap:anywhere]",
        className,
      )}
    >
      {children}
    </pre>
  );
}

/** A typed command line inside `ReadmeCode`. */
export function Prompt({ children }: { children: ReactNode }) {
  return (
    <>
      <span aria-hidden className="text-primary">
        ${" "}
      </span>
      {children}
    </>
  );
}

const TYPE_START_MS = 400;
const TYPE_CHAR_MS = 55;
const OUTPUT_PAUSE_MS = 350;
const OUTPUT_LINE_MS = 90;
const OUTPUT_CHUNK_MS = 300;

/** A `ReadmeCode` that replays a command as a live session: it types itself out, then each chunk of output arrives a line at a time. Every line is in the markup from the first paint and only its visibility is animated, so the block never changes size, and with reduced motion it is simply the finished session. */
export function ReadmeSession({
  label,
  className,
  command,
  output,
}: {
  label?: string;
  className?: string;
  command: string;
  /** What came back, in the chunks a client would print them, each with an optional colour. */
  output: { text: string; className?: string }[];
}) {
  const typed = TYPE_START_MS + command.length * TYPE_CHAR_MS;
  const lines = output
    .flatMap(({ text, className }, chunk) =>
      text.split("\n").map((line) => ({ line, className, chunk })),
    )
    .map(({ line, className, chunk }, index) => ({
      line,
      className,
      at:
        typed +
        OUTPUT_PAUSE_MS +
        index * OUTPUT_LINE_MS +
        chunk * (OUTPUT_CHUNK_MS - OUTPUT_LINE_MS),
    }));
  const done = (lines.at(-1)?.at ?? typed) + OUTPUT_CHUNK_MS;
  return (
    <ReadmeCode label={label} className={cn("relative", className)}>
      <ReplayButton className="absolute top-2.5 right-2.5 text-muted-foreground motion-reduce:hidden" />
      <Prompt>
        <span
          className="terminal-typed"
          style={
            {
              "--chars": command.length,
              "--start": `${TYPE_START_MS}ms`,
              "--duration": `${command.length * TYPE_CHAR_MS}ms`,
            } as CSSProperties
          }
        >
          {command}
        </span>
      </Prompt>
      <TerminalCaret
        className="terminal-caret-typing"
        style={{ "--until": `${typed + OUTPUT_PAUSE_MS}ms` } as CSSProperties}
      />
      {lines.map(({ line, className, at }, index) => (
        <span
          key={index}
          className={cn("terminal-line", className)}
          style={{ "--at": `${at}ms` } as CSSProperties}
        >
          {`\n${line}`}
        </span>
      ))}
      <span
        aria-hidden
        className="terminal-line"
        style={{ "--at": `${done}ms` } as CSSProperties}
      >
        {"\n"}
        <span className="text-primary">$ </span>
        <TerminalCaret className="terminal-caret-idle" />
      </span>
    </ReadmeCode>
  );
}

function TerminalCaret({
  className,
  style,
}: {
  className: string;
  style?: CSSProperties;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "inline-block h-[1.1em] w-[1ch] translate-y-[0.2em] bg-foreground/70",
        className,
      )}
      style={style}
    />
  );
}

/** Feature cards; one with a docs path links to that page of the docs. */
export function ReadmeGrid({
  items,
}: {
  items: [title: string, body: string, docs?: string][];
}) {
  return (
    <ul className="grid grid-cols-[repeat(auto-fit,minmax(250px,1fr))] gap-3">
      {items.map(([title, body, docs]) => {
        const content = (
          <>
            <span className="flex items-center justify-between gap-2 text-base font-semibold text-card-foreground">
              {title}
              {docs && (
                <ArrowUpRight
                  aria-hidden
                  className="size-4 shrink-0 text-muted-foreground transition-colors group-hover:text-primary"
                />
              )}
            </span>
            {body}
          </>
        );
        const card =
          "flex h-full flex-col gap-1.5 rounded-xl border bg-card p-[18px] text-[15px] leading-normal text-muted-foreground";
        return (
          <li key={title}>
            {docs ? (
              <a
                href={`${DOCS_URL}/${docs}`}
                className={cn(
                  card,
                  "group transition-colors hover:border-primary",
                )}
              >
                {content}
              </a>
            ) : (
              <div className={card}>{content}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

const BADGE_TONES = {
  green: "bg-green-800 text-green-50",
  violet: "bg-violet-800 text-violet-50",
  blue: "bg-blue-900 text-blue-50",
};

/** A shields-style badge: a grey label and a coloured value. */
export function ReadmeBadge({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone: keyof typeof BADGE_TONES;
}) {
  return (
    <span className="flex overflow-hidden rounded-md font-mono text-xs">
      <span className="bg-zinc-700 px-2 py-1 text-zinc-50">{label}</span>
      <span className={cn("px-2 py-1", BADGE_TONES[tone])}>{value}</span>
    </span>
  );
}
