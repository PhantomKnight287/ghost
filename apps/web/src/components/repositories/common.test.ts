import { describe, expect, it } from "bun:test";

import { newRepositorySchema } from "./common";

const nameOf = (name: string) =>
  newRepositorySchema.safeParse({
    owner: "nora",
    name,
    visibility: "public",
    source: "",
    readme: false,
    gitignoreTemplate: "",
    licenseTemplate: "",
  }).data?.name;

describe("newRepositorySchema", () => {
  it("joins the words of a name with hyphens", () => {
    expect(nameOf(" my first  project ")).toBe("my-first-project");
  });

  it("refuses an empty name and characters a URL cannot hold", () => {
    expect(nameOf("   ")).toBeUndefined();
    expect(nameOf("a/b")).toBeUndefined();
  });
});
