import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SafeHtml } from "../src/components/safe-html";
import {
  DEFAULT_FILTERS,
  domainLabel,
  filtersToParams,
  fold,
  inboxHref,
  MAX_VALUES,
  parseFilters,
  type InboxFilters,
} from "../src/lib/filters";

describe("Inbox filters in the URL", () => {
  it("round-trips every filter, multi-value ones included", () => {
    const f: InboxFilters = {
      ...DEFAULT_FILTERS,
      q: "react native",
      country: ["CA", "FR"],
      city: ["Montréal", "Paris"],
      remote: ["remote", "hybrid"],
      newGrad: ["yes", "unknown"],
      domain: ["fullstack_web", "audio_dsp"],
      source: ["greenhouse"],
      company: ["Stripe", "Shopify"],
      minScore: 50,
      since: "24h",
      status: "saved",
      closed: true,
      sort: "recent",
      page: 3,
    };
    expect(parseFilters(filtersToParams(f))).toEqual(f);
  });

  it("keeps default values out of the URL and repeats multi-value params", () => {
    expect(inboxHref(DEFAULT_FILTERS)).toBe("/");
    expect(
      inboxHref({ ...DEFAULT_FILTERS, country: ["CA", "US"], minScore: 50, since: "24h" }),
    ).toBe("/?country=CA&country=US&min=50&since=24h");
  });

  it("reads the single-value links of earlier versions", () => {
    const f = parseFilters(
      new URLSearchParams("country=ca&city=Montr%C3%A9al&ng=yes&remote=remote"),
    );
    expect(f).toMatchObject({
      country: ["CA"],
      city: ["Montréal"],
      newGrad: ["yes"],
      remote: ["remote"],
    });
  });

  it("parses the server page's search params (arrays for repeated keys)", () => {
    const f = parseFilters({ country: ["CA", "FR", "CA"], company: ["  Stripe ", ""] });
    expect(f.country).toEqual(["CA", "FR"]);
    expect(f.company).toEqual(["Stripe"]);
  });

  it("rejects invalid values", () => {
    const f = parseFilters({
      min: "500",
      page: "-2",
      since: "1y",
      status: "drop table",
      ng: ["maybe", "no"],
      remote: "moon",
      country: ["canada", "fr", "C4"],
    });
    expect(f).toMatchObject({
      minScore: 100,
      page: 1,
      since: "all",
      status: "todo",
      newGrad: ["no"],
      remote: [],
      country: ["CA", "FR"],
    });
  });

  it("bounds the number of values per filter", () => {
    const sp = new URLSearchParams();
    for (let i = 0; i < 50; i++) sp.append("company", `c${i}`);
    expect(parseFilters(sp).company).toHaveLength(MAX_VALUES);
  });
});

describe("Filter labels", () => {
  it("turns profile domain keys into labels", () => {
    expect(domainLabel("audio_dsp")).toBe("Audio DSP");
    expect(domainLabel("backend_dotnet")).toBe("Backend .NET");
    expect(domainLabel("ml_recsys")).toBe("ML RecSys");
    expect(domainLabel("fullstack_web")).toBe("Full stack web");
    expect(domainLabel("cpp_systems")).toBe("C++ systems");
    expect(domainLabel("gamedev")).toBe("Gamedev");
  });

  it("matches typed text without case or accents", () => {
    expect(fold("Montréal")).toBe("montreal");
    expect(fold("ZÜRICH")).toBe("zurich");
  });
});

describe("SafeHtml", () => {
  const html = (s: string) => renderToStaticMarkup(createElement(SafeHtml, { html: s }));

  it("keeps the structure of a description", () => {
    expect(
      html('<h2 class="x">About</h2><p style="color:red">Hi <b>there</b></p><ul><li>a</li></ul>'),
    ).toBe("<div><h3>About</h3><p>Hi <strong>there</strong></p><ul><li>a</li></ul></div>");
  });

  it("drops scripts, event handlers, images, iframes and unsafe links", () => {
    const out = html(
      '<p onclick="steal()">x</p><script>alert(1)</script><img src=x onerror=alert(1)><iframe src="https://evil"></iframe><a href="javascript:alert(1)">bad</a><a href="https://ok.example/job">ok</a><style>p{}</style>',
    );
    expect(out).not.toMatch(/script|onclick|onerror|iframe|javascript:|<img|<style/i);
    expect(out).toContain(
      '<a href="https://ok.example/job" target="_blank" rel="noopener noreferrer nofollow ugc">ok</a>',
    );
    expect(out).toContain("bad");
  });

  it("escapes text and unwraps unknown tags", () => {
    expect(html("<div><span>a &lt;b&gt;</span><custom>c</custom></div>")).toBe(
      "<div>a &lt;b&gt;c</div>",
    );
  });
});
