import { describe, expect, test } from "bun:test";

import {
  hasFilter,
  languageFilter,
  pathFilter,
  toggleFilter,
} from "./code-query";

describe("filters", () => {
  test("quote a language with a space", () => {
    expect(languageFilter("C++")).toBe("lang:C++");
    expect(languageFilter("Jupyter Notebook")).toBe('lang:"Jupyter Notebook"');
  });

  test("take a directory's characters as they are", () => {
    expect(pathFilter("apps/web")).toBe("file:^apps/web/");
    expect(pathFilter("my dir (x)/a+b")).toBe(
      "file:^my\\x20dir\\x20\\(x\\)/a\\+b/",
    );
  });
});

describe("toggleFilter", () => {
  test("adds, replaces one of its kind, and removes", () => {
    expect(toggleFilter("cursor", "lang:CSS")).toBe("cursor lang:CSS");
    expect(toggleFilter("cursor lang:css", "lang:Go")).toBe("cursor lang:Go");
    expect(toggleFilter("cursor lang:css", "lang:CSS")).toBe("cursor");
    expect(toggleFilter('cursor lang:"Jupyter Notebook"', "lang:Go")).toBe(
      "cursor lang:Go",
    );
  });

  test("keeps a file filter typed by hand beside the one it sets", () => {
    expect(toggleFilter("cursor file:\\.ts$", "file:^apps/")).toBe(
      "cursor file:\\.ts$ file:^apps/",
    );
  });

  test("brackets a query with an or, once", () => {
    const narrowed = toggleFilter("cursor or offset", "lang:CSS");
    expect(narrowed).toBe("(cursor or offset) lang:CSS");
    expect(toggleFilter(narrowed, "file:^apps/")).toBe(
      "(cursor or offset) lang:CSS file:^apps/",
    );
  });
});

describe("hasFilter", () => {
  test("matches a whole filter, in any case", () => {
    expect(hasFilter("cursor lang:css", "lang:CSS")).toBe(true);
    expect(hasFilter("cursor -lang:css", "lang:css")).toBe(false);
  });
});
