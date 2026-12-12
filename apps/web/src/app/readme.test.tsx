import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { ReadmeSession } from "./readme";

const times = (html: string, name: string) =>
  [...html.matchAll(new RegExp(`--${name}:(\\d+)ms`, "g"))].map((match) =>
    Number(match[1]),
  );

describe("ReadmeSession", () => {
  const html = renderToStaticMarkup(
    <ReadmeSession
      command="git push"
      output={[
        { text: "one\ntwo", className: "text-muted-foreground" },
        { text: "three" },
      ]}
    />,
  );

  test("has the finished session in the markup, for readers without motion or scripts", () => {
    const text = html.replace(/<[^>]+>/g, "");
    expect(text).toBe("$ git push\none\ntwo\nthree\n$ ");
    expect(html).toContain('class="terminal-line text-muted-foreground"');
  });

  test("types the command, then prints a line at a time with a pause between chunks", () => {
    // 8 characters at 55 ms after 400 ms is 840 ms; output starts 350 ms later.
    expect(times(html, "duration")).toEqual([440]);
    expect(times(html, "until")).toEqual([1190]);
    expect(times(html, "at")).toEqual([1190, 1280, 1580, 1880]);
  });

  test("ends on a prompt right after the command when nothing came back", () => {
    expect(
      times(
        renderToStaticMarkup(<ReadmeSession command="ls" output={[]} />),
        "at",
      ),
    ).toEqual([810]);
  });
});
