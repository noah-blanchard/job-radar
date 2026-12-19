import { describe, expect, it } from "vitest";
import { adzunaCountries, adzunaPlan, type AdzunaQuery } from "../src/connectors/adzuna";
import {
  nameOccurrences,
  panelSlugs,
  parseCandidates,
  pickPanelBatch,
  probeCandidate,
  sameCompany,
  seedLine,
  summarize,
  verify,
  type BoardSample,
} from "../src/discovery/panel";
import { fakeHttp, fixture, profile, testEnv } from "./helpers";

describe("parseCandidates", () => {
  it("reads exclusions (!ats:key) and merges them across duplicate lines", () => {
    expect(parseCandidates("Vinci | !ashby:vinci\nVinci | vinci, !Lever:Vinci")).toEqual([
      { name: "Vinci", slugs: [], exclude: ["ashby:vinci", "lever:vinci"] },
    ]);
  });

  it("reads names, optional slugs, comments, and drops duplicates", () => {
    const c = parseCandidates(
      "# header\nGlovo | glovo, glovoapp\n\nBack Market\nN26 GmbH  # note\nn26\nGlovo\n",
    );
    expect(c).toEqual([
      { name: "Glovo", slugs: ["glovo", "glovoapp"] },
      { name: "Back Market", slugs: [] },
      { name: "N26 GmbH", slugs: [] },
    ]);
  });
});

describe("panelSlugs", () => {
  it("tries given slugs, then joined and hyphenated forms without legal suffixes", () => {
    expect(panelSlugs({ name: "Back Market", slugs: [] })).toEqual(["backmarket", "back-market"]);
    expect(panelSlugs({ name: "Zühlke Group AG", slugs: ["zuehlke"] })).toEqual([
      "zuehlke",
      "zuhlke",
    ]);
    expect(panelSlugs({ name: "Ace & Tate", slugs: [] })).toEqual(["aceandtate", "ace-and-tate"]);
  });
});

describe("name checks", () => {
  it.each([
    ["N26", "N26 GmbH", true],
    ["Glovo", "Glovoapp", true],
    ["Back Market", "BackMarket", true],
    ["Metro", "Metrolinx", false],
    ["Bolt", "Bolt Threads", false],
    ["Zühlke", "Zuhlke Engineering AG", true],
    ["Stripe", "Stripe Lab Services", false],
  ])("%s ~ %s = %s", (a, b, same) => {
    expect(sameCompany(a, b)).toBe(same);
  });

  it("counts whole-word, accent-insensitive occurrences", () => {
    expect(nameOccurrences("Doctolib", "At Doctolib, we... join doctolib's team. Doctolibre")).toBe(
      2,
    );
    expect(nameOccurrences("Zühlke", "Zuhlke and Zühlke")).toBe(2);
  });
});

const sample = (over: Partial<BoardSample> = {}): BoardSample => ({
  ats: "lever",
  atsKey: "acme",
  jobs: 3,
  text: "",
  places: [],
  ...over,
});

describe("verify and summarize", () => {
  it("rejects an API name of another company and boards without jobs", () => {
    expect(verify("Metro", sample({ ats: "greenhouse", apiName: "Metrolinx" }))).toBeNull();
    expect(verify("Acme", sample({ jobs: 0, apiName: "Acme" }))).toBeNull();
  });

  it("needs the name twice in the descriptions when the API has none", () => {
    expect(verify("Acme", sample({ text: "Acme is hiring." }))).toBeNull();
    const hit = verify("Acme", sample({ text: "Acme is hiring. Join Acme." }));
    expect(hit?.check).toBe("text");
  });

  it("sets the priority from the job places: Canada, then Europe or remote, else low", () => {
    const p = (raw: string, extra = {}) => ({ raw, ...extra });
    expect(summarize(sample({ places: [p("Toronto, ON"), p("Berlin")] })).priority).toBe("high");
    const eu = summarize(sample({ places: [p("Madrid, Spain"), p("Amsterdam"), p("Zurich")] }));
    expect(eu.priority).toBe("normal");
    expect(eu.countries).toEqual({ ES: 1, NL: 1, CH: 1 });
    expect(summarize(sample({ places: [p("Remote - EMEA")] })).regions.EU).toBe(1);
    expect(summarize(sample({ places: [p("Anywhere", { remote: true })] })).priority).toBe(
      "normal",
    );
    expect(summarize(sample({ places: [p("Austin, TX")] })).priority).toBe("low");
  });

  it("writes a seed line", () => {
    const hit = verify("Acme", sample({ apiName: "Acme", places: [{ raw: "Madrid, Spain" }] }))!;
    expect(seedLine(hit)).toBe(
      '  - { name: "Acme", priority: normal, ats: lever, ats_key: "acme" } # 3 offres (ES 1)',
    );
  });
});

describe("probeCandidate", () => {
  it("keeps the board whose API name matches, ignores homonyms and 404s", async () => {
    const gh = fixture("greenhouse/stripe.jobs.json");
    const { client } = fakeHttp((url) => {
      if (url === "https://boards-api.greenhouse.io/v1/boards/stripe/jobs") return gh;
      if (url.startsWith("https://api.smartrecruiters.com/v1/companies/stripe/"))
        return { totalFound: 2, content: [{ company: { name: "Stripe Lab Services" } }, {}] };
      throw new Error("HTTP 404");
    });
    const r = await probeCandidate(client, { name: "Stripe", slugs: [] }, [
      "greenhouse",
      "smartrecruiters",
      "lever",
    ]);
    expect(r.hits.map((h) => [h.ats, h.atsKey, h.check])).toEqual([
      ["greenhouse", "stripe", "api-name"],
    ]);
    expect(r.rejected.map((s) => s.ats)).toEqual(["smartrecruiters"]);
    const ex = await probeCandidate(
      client,
      { name: "Stripe", slugs: [], exclude: ["greenhouse:stripe"] },
      ["greenhouse"],
    );
    expect(ex.hits).toEqual([]);
  });
});

describe("pickPanelBatch", () => {
  const cands = parseCandidates("A1\nB2\nC3\nD4");
  const now = new Date("2026-12-19T00:00:00Z");
  it("takes never-probed names first, then probes older than the re-probe delay", () => {
    const probed = {
      a1: "2026-12-18T00:00:00Z",
      b2: "2026-09-01T00:00:00Z",
      c3: "2026-08-01T00:00:00Z",
    };
    expect(pickPanelBatch(cands, probed, 10, 60, now).map((c) => c.name)).toEqual([
      "D4",
      "C3",
      "B2",
    ]);
    expect(pickPanelBatch(cands, probed, 2, 60, now).map((c) => c.name)).toEqual(["D4", "C3"]);
  });
});

describe("adzuna plan", () => {
  it("adds the profile countries Adzuna covers after ADZUNA_COUNTRIES", () => {
    const eu = {
      ...profile,
      locations: [
        ...profile.locations,
        { country: "ES", weight: 20 },
        { country: "SE", weight: 20 },
      ],
    } as typeof profile;
    expect(adzunaCountries({ env: testEnv({ ADZUNA_COUNTRIES: "ca,fr" }), profile: eu })).toEqual([
      "ca",
      "fr",
      "us",
      "es",
    ]);
  });

  it("interleaves countries and moves its start every day when over the quota", () => {
    const q = (country: string, i: number): AdzunaQuery => ({
      country,
      titleOnly: `t${i}`,
      whatOr: "x",
    });
    const qs = [q("ca", 0), q("ca", 1), q("ca", 2), q("es", 0), q("es", 1), q("es", 2)];
    const day0 = new Date(0);
    expect(adzunaPlan(qs, 10, day0).map((x) => `${x.country}${x.titleOnly}`)).toEqual([
      "cat0",
      "est0",
      "cat1",
      "est1",
      "cat2",
      "est2",
    ]);
    const day1 = new Date(86_400_000);
    expect(adzunaPlan(qs, 2, day1).map((x) => `${x.country}${x.titleOnly}`)).toEqual([
      "cat1",
      "est1",
      "cat2",
      "est2",
      "cat0",
      "est0",
    ]);
  });
});
