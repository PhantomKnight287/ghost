import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type Browser, chromium, type Page } from "playwright-core";

// Text only wraps in a real browser. CI's runners have Chrome; elsewhere CHROME_PATH can name one, and without any the suite is skipped.
const launched: Browser | null = await chromium
  .launch({
    ...(process.env.CHROME_PATH
      ? { executablePath: process.env.CHROME_PATH }
      : { channel: "chrome" }),
    // Playwright hides them, and one test is about the room they take.
    ignoreDefaultArgs: ["--hide-scrollbars"],
  })
  .catch((error: unknown) => {
    if (process.env.CI) throw error;
    return null;
  });

/** Monospace, so where each character has to be follows from its column: 20 to a line, 20px high, inside a 2px border and 8px of padding. */
const STYLE =
  "position:absolute;top:100px;left:50px;box-sizing:content-box;width:20ch;height:100px;margin:0;border:2px solid;padding:8px;font:16px/20px monospace;resize:none;";

describe.skipIf(!launched)("a character's place in a textarea", () => {
  let page: Page;
  let columnWidth: number;

  beforeAll(async () => {
    const built = await Bun.build({
      entrypoints: [`${import.meta.dir}/caret-position.ts`],
      format: "esm",
    });
    page = await launched!.newPage();
    await page.setContent(
      `<textarea></textarea><span style="position:absolute;font:16px/20px monospace">${"x".repeat(100)}</span>`,
    );
    await page.addScriptTag({
      type: "module",
      content: (await built.outputs[0].text()).replace(
        /export\s*\{([^}]*)\};?\s*$/,
        "Object.assign(window, {$1});",
      ),
    });
    columnWidth = await page.evaluate(
      () => document.querySelector("span")!.getBoundingClientRect().width / 100,
    );
  });
  afterAll(() => launched?.close());

  /** The line and column, counted from the text's own corner, that the `#` of `value` is measured at. */
  async function placeOf(value: string, style = "", scrollTop = 0) {
    const box = await page.evaluate(
      ({ value, style, scrollTop }) => {
        const textarea = document.querySelector("textarea")!;
        textarea.style.cssText = style;
        textarea.value = value;
        textarea.scrollTop = scrollTop;
        const { inWindow, measureCharacter } =
          window as unknown as typeof import("./caret-position");
        return inWindow(
          textarea,
          measureCharacter(textarea, value.indexOf("#")),
        );
      },
      { value, style: STYLE + style, scrollTop },
    );
    return {
      line: Math.floor((box.top - 110) / 20),
      column: Math.round((box.left - 60) / columnWidth),
      top: Math.round(box.top),
    };
  }

  test("on the first and last lines", async () => {
    expect(await placeOf("#\nb")).toMatchObject({ line: 0, column: 0 });
    expect(await placeOf("a\nb\nsee #")).toMatchObject({ line: 2, column: 4 });
  });

  test("on a wrapped line, where the whole word moves down with it", async () => {
    expect(await placeOf("0123456789 12345 #12")).toMatchObject({
      line: 0,
      column: 17,
    });
    expect(await placeOf("0123456789 12345 #1234")).toMatchObject({
      line: 1,
      column: 0,
    });
  });

  test("beside a scrollbar, which narrows the text", async () => {
    expect(
      await placeOf("0123456789 12345 #12", "overflow-y:scroll;"),
    ).toMatchObject({ line: 1, column: 0 });
  });

  test("when scrolled, and at the edge once out of sight", async () => {
    const value = `${"line\n".repeat(10)}#${"\nline".repeat(20)}`;
    // Its line starts 200px down the text, inside the 10px of border and padding.
    expect((await placeOf(value, "overflow-y:scroll;", 150)).top).toBe(160);
    expect((await placeOf(value, "overflow-y:scroll;", 400)).top).toBe(100);
    expect((await placeOf(value, "overflow-y:scroll;", 0)).top).toBe(220);
  });
});
