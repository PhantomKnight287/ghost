import { describe, expect, it, mock } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// bun's module mocks are process-wide, so keep every other export the real one.
const navigation = await import("next/navigation");
let search = "";
mock.module("next/navigation", () => ({
  ...navigation,
  useRouter: () => ({ push() {}, replace() {} }),
  usePathname: () => "/auth/sign-up",
  useSearchParams: () => new URLSearchParams(search),
}));

const { Providers } = await import("@/components/providers");
const { Auth } = await import("./auth");

describe("Auth", () => {
  it("renders sign-up, whose username field needs the plugin's renderer", () => {
    const html = renderToStaticMarkup(
      createElement(Providers, null, createElement(Auth, { path: "sign-up" })),
    );
    expect(html).toContain('name="additionalFields.username"');
  });

  const signUpLink = (redirectTo: string) => {
    search = new URLSearchParams({ redirectTo }).toString();
    const html = renderToStaticMarkup(
      createElement(Providers, null, createElement(Auth, { path: "sign-in" })),
    );
    search = "";
    const href = /href="(\/auth\/sign-up[^"]*)"/.exec(html)![1]!;
    return new URL(href, "http://localhost").searchParams.get("redirectTo");
  };

  it("keeps an app's authorization request when the visitor signs up instead", () => {
    const request = "/login/oauth/authorize?client_id=x&state=a%2Bb&sig=c%3D";
    expect(signUpLink(request)).toBe(request);
  });

  it("never leads off this site", () => {
    expect(signUpLink("https://evil.example/")).toBe("/");
    expect(signUpLink("//evil.example")).toBe("/");
  });
});
