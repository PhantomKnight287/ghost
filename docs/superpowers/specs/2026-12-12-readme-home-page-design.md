# README-style home page

The signed-out home page (`apps/web/src/app/page.tsx`) is rebuilt as the "C · README style" design from the canvas at https://claude.ai/artifact/EmmJyp69DML6wiYXKiJJLw (artboards Readme, KawaiiDark, KawaiiLight, MobileDark, MobileKawaiiLight). The kawaii sticker logo the user commissioned appears only with `?mode=kawaii`.

## Intent

The current page is outcome copy ("Keep shipping when GitHub is down") with one screenshot. It doesn't speak to developers or say much about what Ghost does. The user wants a visitor to leave thinking "I can self-host this, or sign up and push a repo right now", and "I can keep this next to GitHub as a backup with Ghost Sync". Ghost is pitched as something to keep alongside GitHub, not a replacement. The project is large and the user wants every part of it advertised.

## Goals

- The page reads like a repository README: `# Ghost`, shields-style badges, `##` sections, real commands in code blocks.
- The copy sounds like a person wrote it (user decision). No "X, not Y" slogans, no marketing cadence. The canvas copy is the source text.
- It covers, in this order: Getting started, Using it with GitHub (Ghost Sync), Your tools, Code review, Issues, Security, Search, Apps and webhooks, Moving in, For AI agents, Self-hosting, Haunted headers.
- The hero shows what `git push ghost <branch>` really prints, using the hint text from `apps/api/src/services/pull-requests/pull-request-hints.service.ts`.
- Ghost Sync gets a three-box diagram (GitHub ⇄ Ghost Sync ⇄ Ghost) and the "won't destroy anything on its own" note.
- `?mode=kawaii` replaces the `# Ghost` heading with the sticker: GhostWhite on dark themes, GhostBlack on light ones (user decision). Without the parameter the sticker appears nowhere.
- Desktop shows a sticky contents sidebar. Below the breakpoint, the sidebar and the nav's text links are hidden, and a contents button at the far right of the heading row opens a drawer listing every section (user decision). Choosing a section scrolls to it and closes the drawer.

## Non-goals

- The logo stays out of the header, favicon and app icon (user decision: hero only, behind the parameter).
- No changes to `apps/landing`, the docs or the signed-in app.
- No new copy beyond the canvas unless a fact needs correcting.

## Anti-goals

- Claims Ghost can't back up. Every feature line traces to the docs, the changelog (`src/app/changelog/entries.ts`) or the code. The canvas was checked this way; keep it that way.
- Hard-coded hosts. A self-hosted instance must show its own hosts in every command.
- Breaking custom themes. The page must use the app's theme tokens so Dracula, Tokyo Night and the rest still look right.

## Constraints

- Follow `docs/code-standards.md`: one component family per file; route-only components sit next to `page.tsx`; comments explain why; no dead code.
- Next 16 App Router: `searchParams` is a promise (`PageProps<"/">`, as in `src/app/search/page.tsx`). Read `node_modules/next/dist/docs/` before relying on anything version-specific.
- The page stays a server component. It still redirects signed-in users to `/dashboard`, and it keeps its JSON-LD structured data and canonical URL.
- Themes come from `next-themes` with `attribute="class"`. Dark-kind themes add `.dark` to the root (`src/components/theme-effects.tsx`), so the sticker can switch with the `dark:` variant in CSS and needs no client code.

## Approaches

1. **Port the canvas markup into the existing page, using the app's tokens (picked).** Server-rendered sections with Tailwind and the theme tokens (`bg-background`, `bg-card`, `border`, `text-muted-foreground`, `text-primary`). Only the drawer is a client component. This matches the rest of the web app and keeps custom themes working.
2. Copy the canvas's own CSS variables and hex colours. That's quicker, but it ignores the user's chosen theme and duplicates the design tokens.
3. Render the README as Markdown through the existing `Markdown` component. That would be authentic, but the badges, the diagram, the drawer and the kawaii heading don't fit Markdown, and it would fight the sanitizer.

## Decided

- **Hosts:** web links use `SITE_URL`, and git, `gh` and REST commands use the host of `API_URL`. The canvas's `api.ghost.procrastinator.fyi` becomes whatever the instance is configured with.
- **Logo files:** they live in `apps/web/public/`, served as static files and rendered with `next/image` (`unoptimized`, as SVG), one per theme, toggled with `dark:hidden` / `hidden dark:block`. Their alt text is "Ghost", because the sticker is the page's `<h1>`.
- **Contents:** one list of sections (id and label) feeds both the sidebar and the drawer.
- **Drawer:** built on the existing Radix `Dialog` (`src/components/ui/dialog.tsx`), positioned as a right-hand panel. It brings focus trapping, Escape to close and the overlay for free. The trigger is a 44px icon button labelled "Table of contents".
- **Haunted headers:** the code block shows real header names and one real `X-Haunted-By` line from `HAUNTINGS`. It's static text, so the page doesn't call the API.
- **Removed as unused:** `plan.tsx`, `screen-card.tsx` and the screenshots in `public/landing/`, once nothing else references them.

## Left to the builder (Claude's calls, flagged for the user)

- **Bug invasion:** `BugInvasion` stays on the page. It's an existing easter egg, and nothing in the design removes it.
- **Learn link:** the web app has no Learn URL, so the nav and the self-hosting section link only to the docs, changelog and source. Adding a Learn link would need a new env var, which is out of scope here.
- **Theme picker:** it stays in the nav, as it is today, so visitors can see the light version.
- **Breakpoints:** desktop at `md` and up. Below `md`, the sidebar and the nav links hide and the drawer button shows.
- **Section components:** which section markup becomes small components is decided in the plan.

## Verification

- Unit tests for any pure helpers, such as parsing `mode` or building the command hosts.
- In the browser on the dev server, check the page:
  - at desktop and phone widths;
  - in light and dark themes;
  - with and without `?mode=kawaii`;
  - with the drawer opening and closing, and its links scrolling to their sections;
  - signed in, where `/` should still redirect.
