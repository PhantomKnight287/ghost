import { DOCS_URL } from "@/lib/env";

/** What a code search can be narrowed by, and where to read the rest. */
export function CodeSearchHint() {
  return (
    <>
      Narrow it with <code>file:</code> or <code>lang:</code>, exclude with{" "}
      <code>-</code>, or use a regular expression such as{" "}
      <code>read(File|Dir)</code>.{" "}
      <a href={`${DOCS_URL}/search/code`}>Code search syntax</a>
    </>
  );
}
