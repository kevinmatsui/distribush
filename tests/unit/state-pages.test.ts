import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import RouteError from "@/app/(app)/error";
import Loading from "@/app/(app)/loading";
import GlobalError from "@/app/global-error";

const SECRET = "SECRET_INTERNAL_DETAIL db password=hunter2";

function makeError(digest?: string) {
  return Object.assign(new Error(SECRET), digest ? { digest } : {});
}

describe("route error state (app/(app)/error.tsx)", () => {
  it("renders an alert with a Try again button and the digest, never the error message", () => {
    const html = renderToStaticMarkup(createElement(RouteError, { error: makeError("abc123"), reset: () => {} }));
    expect(html).toContain('role="alert"');
    expect(html).toContain("Try again");
    expect(html).toContain("Reference: abc123.");
    expect(html).not.toContain("SECRET_INTERNAL_DETAIL");
    expect(html).not.toContain("hunter2");
  });
});

describe("global error page (app/global-error.tsx)", () => {
  it("renders a full 500 document with Try again and the digest, never the error message", () => {
    const html = renderToStaticMarkup(createElement(GlobalError, { error: makeError("d1g35t"), reset: () => {} }));
    expect(html).toContain('<html lang="en">');
    expect(html).toContain("500");
    expect(html).toContain("Something went wrong");
    expect(html).toContain("Try again");
    expect(html).toContain("Reference: d1g35t.");
    expect(html).not.toContain("SECRET_INTERNAL_DETAIL");
  });

  it("omits the reference when there is no digest", () => {
    const html = renderToStaticMarkup(createElement(GlobalError, { error: makeError(), reset: () => {} }));
    expect(html).not.toContain("Reference:");
  });
});

describe("loading state (app/(app)/loading.tsx)", () => {
  it("renders a labelled live status region with skeletons", () => {
    const html = renderToStaticMarkup(createElement(Loading));
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-label="Loading"');
    expect(html).toContain('data-slot="skeleton"');
  });
});
