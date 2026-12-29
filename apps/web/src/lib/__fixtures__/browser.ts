import { type Browser, chromium } from "playwright-core";

/** A real browser, for what only one can lay out. CI's runners have Chrome; elsewhere CHROME_PATH can name one, and without any this is null and the suite is skipped. */
export async function launchBrowser(): Promise<Browser | null> {
  try {
    return await chromium.launch({
      ...(process.env.CHROME_PATH
        ? { executablePath: process.env.CHROME_PATH }
        : { channel: "chrome" }),
      // Playwright hides them, and they take room from the text.
      ignoreDefaultArgs: ["--hide-scrollbars"],
    });
  } catch (error) {
    if (process.env.CI) throw error;
    return null;
  }
}
