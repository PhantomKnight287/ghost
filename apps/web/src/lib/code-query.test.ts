import { describe, expect, test } from "bun:test";

import {
  hasFilter,
  languageFilter,
  pathFilter,
  repositoryFilter,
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
      "file:^my\\x{20}dir\\x{20}\\(x\\)/a\\+b/",
    );
    expect(pathFilter("my\u2003dir")).toBe("file:^my\\x{2003}dir/");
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

describe("a query with groups", () => {
  test("keeps a group whole, and narrows beside it", () => {
    expect(toggleFilter("cursor (lang:css or lang:python)", "lang:CSS")).toBe(
      "cursor (lang:css or lang:python) lang:CSS",
    );
  });

  test("narrows every side of an or, brackets or not", () => {
    expect(toggleFilter("(cursor or offset) or another", "lang:CSS")).toBe(
      "((cursor or offset) or another) lang:CSS",
    );
    expect(toggleFilter("cursor or offset lang:css", "lang:Go")).toBe(
      "(cursor or offset lang:css) lang:Go",
    );
  });

  test("reads a bracket after a backslash, and an or inside a word, as text", () => {
    expect(toggleFilter("read\\( or write", "lang:Go")).toBe(
      "(read\\( or write) lang:Go",
    );
    expect(toggleFilter("read(a or b) x", "lang:Go")).toBe(
      "read(a or b) x lang:Go",
    );
  });
});

describe("hasFilter", () => {
  test("tells directories apart by case, and ignores one side of an or", () => {
    expect(hasFilter("x file:^src/", "file:^Src/")).toBe(false);
    expect(toggleFilter("x file:^src/", "file:^Src/")).toBe("x file:^Src/");
    expect(hasFilter("a or b lang:css", "lang:css")).toBe(false);
  });

  test("matches a whole filter, in any case", () => {
    expect(hasFilter("cursor lang:css", "lang:CSS")).toBe(true);
    expect(hasFilter("cursor -lang:css", "lang:css")).toBe(false);
  });
});

describe("the repository filter", () => {
  test("takes the place of another, and comes off again", () => {
    const tools = repositoryFilter("ada/tools");
    expect(toggleFilter("cursor repo:ada/web lang:go", tools)).toBe(
      "cursor lang:go repo:ada/tools",
    );
    expect(hasFilter("cursor repo:Ada/Tools", tools)).toBe(true);
    expect(toggleFilter("cursor repo:ada/tools", tools)).toBe("cursor");
    expect(toggleFilter("cursor REPO:Ada/Tools", tools)).toBe("cursor");
  });
});
