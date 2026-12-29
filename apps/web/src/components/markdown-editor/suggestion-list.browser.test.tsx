import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Page } from "playwright-core";

import { launchBrowser } from "@/lib/__fixtures__/browser";

const launched = await launchBrowser();

/** The list over a textarea, with three issues to choose from and the first highlighted. */
const PAGE = `
  import { useRef, useState } from "react";
  import { createRoot } from "react-dom/client";
  import { SuggestionList } from "${import.meta.dir}/suggestion-list";
  const suggestions = [5, 4, 3].map((number) => ({ number, title: "Issue " + number, state: "open", isPullRequest: false }));
  function Editor() {
    const textarea = useRef(null);
    const [open, setOpen] = useState(false);
    const [highlighted, setHighlighted] = useState(0);
    return <>
      <textarea ref={textarea} rows={8} onChange={() => setOpen(true)} />
      {open && <SuggestionList textarea={textarea} start={0} suggestions={suggestions} highlighted={highlighted} onHighlight={setHighlighted} onChoose={() => {}} />}
    </>;
  }
  createRoot(document.getElementById("root")).render(<Editor />);
`;

describe.skipIf(!launched)("the suggestion list in a browser", () => {
  let script: string;
  beforeAll(async () => {
    const entry = `${import.meta.dir}/suggestion-list-page.tsx`;
    const built = await Bun.build({
      entrypoints: [entry],
      files: { [entry]: PAGE },
      target: "browser",
      // What Next.js puts in place of the variables the app reads.
      banner: 'globalThis.process = { env: { NODE_ENV: "production" } };',
    });
    script = await built.outputs[0].text();
  });
  afterAll(() => launched?.close());

  async function open(before?: () => void) {
    const page = await launched!.newPage();
    if (before) await page.addInitScript(before);
    await page.goto("about:blank");
    // What the list's classes come to, without a stylesheet.
    await page.setContent(
      '<style>ul { position: fixed; inset: auto; margin: 0 }</style><div id="root"></div>',
    );
    if (before) await page.evaluate(before);
    await page.addScriptTag({ content: script });
    return page;
  }
  const highlighted = (page: Page) =>
    page.locator('[aria-selected="true"]').innerText();

  test("does not take a mouse at rest under it for a choice, but follows one that moves", async () => {
    const second = (page: Page) => page.getByRole("option").nth(1);
    const first = await open();
    await first.locator("textarea").fill("#");
    const box = (await second(first).boundingBox())!;
    await first.close();
    const at = { x: box.x + 5, y: box.y + box.height / 2 };

    const page = await open();
    await page.mouse.click(at.x, at.y);
    await page.keyboard.type("#");
    expect(await second(page).boundingBox()).toEqual(box);
    // The browser reports the pointer over what appeared there a moment later.
    await page.waitForTimeout(200);
    expect(await highlighted(page)).toContain("#5");

    await page.mouse.move(at.x + 5, at.y);
    expect(await highlighted(page)).toContain("#4");
    await page.close();
  });

  test("still opens where the browser has no popovers", async () => {
    const page = await open(() => {
      delete (HTMLElement.prototype as Partial<HTMLElement>).showPopover;
    });
    await page.locator("textarea").fill("#");
    // By its tag: this browser still hides a popover nobody showed, which one that never heard of them does not.
    expect(await page.locator("ul").count()).toBe(1);
    expect(await page.locator("textarea").count()).toBe(1);
    await page.close();
  });
});
