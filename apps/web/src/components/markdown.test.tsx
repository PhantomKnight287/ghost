import { describe, expect, it } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";

import { textOf } from "@/lib/__fixtures__/text-of";
import type { ReferencedThread } from "@/lib/references";
import { Markdown } from "./markdown";

/** The rendered markdown, without the wrapper or the image preloads React hoists ahead of it. */
function render(
  markdown: string,
  resolveUrl?: (url: string, key: string) => string,
  repository?: { username: string; repo: string },
) {
  const html = renderToStaticMarkup(
    <Markdown resolveUrl={resolveUrl} repository={repository}>
      {markdown}
    </Markdown>,
  );
  const open = '<div class="markdown">';
  return html.slice(html.indexOf(open) + open.length, -6);
}

const REPOSITORY = { username: "me", repo: "app" };

/** Issue text in me/app, with the threads the reader's browser has looked up so far. */
function renderReferences(
  markdown: string,
  threads: Record<string, Partial<ReferencedThread> | null> = {},
) {
  const client = new QueryClient();
  for (const [reference, thread] of Object.entries(threads))
    client.setQueryData(
      ["referenced-thread", reference],
      thread && {
        reference,
        state: "open",
        isDraft: false,
        isPullRequest: false,
        ...thread,
      },
    );
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <Markdown repository={REPOSITORY}>{markdown}</Markdown>
    </QueryClientProvider>,
  );
}

describe("Markdown", () => {
  it("hands a fenced block with a language to the highlighter, without its trailing newline, and leaves other code as written", () => {
    expect(render("```ts\nconst a = 1;\n```")).toBe(
      "<pre><code>const a = 1;</code></pre>",
    );
    expect(render("```\nplain\n```")).toBe("<pre><code>plain\n</code></pre>");
    expect(render("`inline`")).toBe("<p><code>inline</code></p>");
  });

  it("renders an alert title an author wrote by hand as text, whatever it says", () => {
    for (const title of ["constructor", "__proto__", "toString", "Hello"])
      expect(render(`<p class="markdown-alert-title">${title}</p>`)).toBe(
        `<p class="markdown-alert-title">${title}</p>`,
      );
  });

  it("turns GitHub emoji shortcodes into emoji, outside code", () => {
    expect(render("Ship it :ship: :+1:")).toBe("<p>Ship it 🚢 👍</p>");
    expect(render("`:ship:`")).toBe("<p><code>:ship:</code></p>");
    expect(render(":not-an-emoji:")).toBe("<p>:not-an-emoji:</p>");
  });

  it("keeps the HTML READMEs are actually written with", () => {
    expect(render('<h1 align="center">Ghost</h1>')).toBe(
      '<h1 align="center">Ghost</h1>',
    );
    expect(
      render("<details><summary>s</summary>\n\nbody\n\n</details>"),
    ).toContain("<details><summary>s</summary>");
    expect(
      render('<table><tr><td align="center">x</td></tr></table>'),
    ).toContain('<td style="text-align:center">x</td>');
  });

  it("drops script, event handlers, javascript: and inline style", () => {
    expect(render("<script>alert(1)</script>")).not.toContain("alert");
    expect(render('<img src="x" onerror="alert(1)">')).toBe('<img src="x"/>');
    expect(render('<a href="javascript:alert(1)">x</a>')).not.toContain("href");
    expect(render('<iframe src="https://evil.example.com"></iframe>')).toBe("");
    expect(render('<div style="position:fixed;inset:0">x</div>')).toBe(
      "<div>x</div>",
    );
  });

  /** `align` on a cell becomes `style="text-align:<value>"` downstream of the sanitizer, so anything but the legal values is a CSS injection. */
  it("refuses an align value that would smuggle CSS into style", () => {
    expect(
      render(
        '<table><tr><td align="right;position:fixed;inset:0">x</td></tr></table>',
      ),
    ).not.toContain("position:fixed");
    expect(render("| a |\n|:-:|\n| b |")).toContain(
      'style="text-align:center"',
    );
  });

  it("keeps target and rel, and never opens a tab that keeps the opener", () => {
    expect(
      render('<a href="https://x.example.com" target="_blank">x</a>'),
    ).toContain('rel="noopener noreferrer"');
    expect(
      render(
        '<a href="https://x.example.com" target="_blank" rel="nofollow">x</a>',
      ),
    ).toContain('rel="nofollow noopener noreferrer"');
    expect(
      render('<a href="https://x.example.com" target="_top">x</a>'),
    ).toContain('target="_top"');
    // not a real target: dropped before the component ever sees it
    expect(
      render('<a href="https://x.example.com" target="evilframe">x</a>'),
    ).not.toContain("evilframe");
  });

  it("breaks lines on every newline in comment text, but not in a README", () => {
    expect(render("one\r\ntwo", undefined, REPOSITORY)).toBe(
      "<p>one<br/>\ntwo</p>",
    );
    expect(render("one\ntwo")).toBe("<p>one\ntwo</p>");
    expect(render("`a\nb`", undefined, REPOSITORY)).toBe(
      "<p><code>a b</code></p>",
    );
  });

  it("renders GitHub alerts, and leaves look-alikes as quotes", () => {
    const alert = render(
      "> [!IMPORTANT]\n> ## Revert\n> first",
      undefined,
      REPOSITORY,
    );
    expect(alert).toStartWith(
      '<div class="markdown-alert markdown-alert-important">\n<p class="markdown-alert-title"><svg',
    );
    expect(alert).toContain("Important</p>");
    expect(alert).toContain("<h2>Revert</h2>");
    expect(render("> [!note]\n> body")).toContain("markdown-alert-note");
    expect(render("> [!NOTE]")).toStartWith("<blockquote>");
    expect(render("> [!NOTE] **x**")).toStartWith("<blockquote>");
    expect(render("- > [!NOTE]\n  > body")).not.toContain("markdown-alert");
  });

  it("allows only the alert classes through", () => {
    expect(render('<div class="markdown-alert evil">x</div>')).toBe(
      '<div class="markdown-alert">x</div>',
    );
    expect(render('<p class="evil">x</p>')).toBe("<p>x</p>");
  });

  it("rewrites relative URLs, in markdown and in raw HTML alike", () => {
    const resolveUrl = (url: string, key: string) => `/${key}/${url}`;

    expect(render("![x](shot.png)", resolveUrl)).toContain(
      'src="/src/shot.png"',
    );
    expect(render('<img src="shot.png">', resolveUrl)).toContain(
      'src="/src/shot.png"',
    );
    expect(render("[x](docs/a.md)", resolveUrl)).toContain(
      'href="/href/docs/a.md"',
    );
    expect(render("[x](https://example.com)", resolveUrl)).toContain(
      'href="https://example.com"',
    );
    expect(render("[x](#anchor)", resolveUrl)).toContain('href="#anchor"');
  });

  it("links references in issue text, but not in code, links or files", () => {
    const html = renderReferences(
      "Fixes #1 and them/lib#2, cc @bob. `#3` [#4](https://x.io)",
    );

    expect(html).toContain('href="/me/app/issues/1"');
    expect(html).toContain('href="/them/lib/issues/2"');
    expect(html).toContain('href="/bob"');
    expect(html).toContain("Fixes ");
    expect(html).toContain("<code>#3</code>");
    expect(html).not.toContain("issues/4");
    expect(render("see #1")).not.toContain("href");
  });

  it("renders inline text without a paragraph, inside a span, for use in a label", () => {
    expect(
      renderToStaticMarkup(
        <Markdown inline repository={REPOSITORY}>
          {"I agree to the [Code of Conduct](https://example.com/coc) *now*"}
        </Markdown>,
      ),
    ).toBe(
      '<span class="markdown">I agree to the <a href="https://example.com/coc">Code of Conduct</a> <em>now</em></span>',
    );
  });
});

describe("Markdown task lists", () => {
  function boxes(markdown: string, onTaskToggle?: () => void) {
    const html = renderToStaticMarkup(
      <Markdown onTaskToggle={onTaskToggle}>{markdown}</Markdown>,
    );
    return [...html.matchAll(/<input[^>]*>/g)].map(([box]) =>
      box.includes("disabled") ? "disabled" : "live",
    );
  }

  it("keeps every box disabled without a handler", () => {
    expect(boxes("- [ ] one\n- [x] two")).toEqual(["disabled", "disabled"]);
  });

  it("enables only the boxes whose task can be toggled", () => {
    expect(boxes("- [ ] one\n\n- [\n  ] split", () => {})).toEqual([
      "live",
      "disabled",
    ]);
  });

  it("shows a reference's title, kind and state beside what was typed", async () => {
    const html = renderReferences("#1, them/lib#2, #3", {
      "me/app#1": { title: "Crash <b>now</b>", state: "closed" },
      "them/lib#2": { title: "Add x", state: "merged", isPullRequest: true },
      "me/app#3": { title: "Try y", isDraft: true, isPullRequest: true },
    });
    expect(await textOf(html)).toBe(
      "Crash &lt;b&gt;now&lt;/b&gt; #1, Add x them/lib#2, Try y #3",
    );
    for (const label of [
      "closed issue",
      "merged pull request",
      "draft pull request",
    ])
      expect(html).toContain(`aria-label="${label}"`);
    expect(html).toContain('href="/me/app/issues/1"');
    expect(html).toContain('href="/them/lib/pull/2"');
    expect(html).toContain("lucide-git-merge");
    expect(html).toContain("lucide-git-pull-request-draft");
  });

  it("leaves a reference the reader cannot see as it was typed", () => {
    expect(
      renderReferences("see them/secret#2", { "them/secret#2": null }),
    ).toBe(
      '<div class="markdown"><p>see <a href="/them/secret/issues/2">them/secret#2</a></p></div>',
    );
  });

  it("links references again after an author's own link ends", () => {
    expect(renderReferences('<a href="https://x.io">#1</a> #2')).toContain(
      '<a href="https://x.io">#1</a> <a href="/me/app/issues/2">#2</a>',
    );
  });

  it("links references after a block of HTML that closes its own link, or only mentions one in a comment", () => {
    for (const block of [
      '<a href="https://x.io">\nhello\n</a>',
      "<!-- <a href='x'> -->",
      '<a name="top"/>',
      '<a id="x">',
    ])
      expect(renderReferences(`${block}\n\n#2`)).toContain(
        'href="/me/app/issues/2"',
      );
  });

  it("puts no title on a link an author wrote to look like a reference", () => {
    const threads = { "me/app#1": { title: "Trusted" } };
    for (const markdown of [
      '<a href="https://evil.test" data-reference="me/app#1">#1</a>',
      '<a href="https://evil.test">see **#1**</a>',
      '<a href="/me/app/issues/1" data-reference="me/app#1" target="_blank">#1</a>',
      "[#1](/me/app/issues/1)",
      "`#1`",
    ])
      expect(renderReferences(markdown, threads)).not.toContain("Trusted");
  });
});
