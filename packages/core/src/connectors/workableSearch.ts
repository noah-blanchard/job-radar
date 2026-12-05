import { z } from "zod";
import { parseItems } from "./parse";
import { profileCountries, profileWantsRemote, searchTitles } from "./queries";
import { ConnectorError, type Connector, type FetchCtx, type RawJob } from "./types";

/**
 * Workable's public job search (jobs.workable.com), across every company hosted on Workable.
 * Verified 2026-12-05: GET jobs.workable.com/api/v1/jobs?location={country}&day_range={days}
 * -> 200 {totalSize, nextPageToken, jobs (20/page)}, newest first without a query. Canada gave
 * 276 jobs posted in the last day, France 24; `pageToken` pages on; `workplace=remote` with a
 * `query` searches remote jobs (13 035 for "data"). The job URL is jobs.workable.com/view/...,
 * not the apply.workable.com board, so it feeds no ATS discovery.
 */
const API = "https://jobs.workable.com/api/v1/jobs";

/** day_range values the search accepts (checked: 1, 2, 7, 14, 30). */
const DAY_RANGES = [1, 2, 7, 14, 30] as const;
/** Pages per country (20 jobs each): Canada needs ~14 for one day. */
export const WORKABLE_MAX_PAGES = 30;
/** Pages per remote search term. */
export const WORKABLE_REMOTE_PAGES = 3;

/** ISO2 -> English country name as the search expects it. */
export const WORKABLE_COUNTRIES: Record<string, string> = {
  CA: "Canada",
  FR: "France",
  US: "United States",
  GB: "United Kingdom",
  IE: "Ireland",
  NL: "Netherlands",
  DE: "Germany",
  BE: "Belgium",
  LU: "Luxembourg",
  CH: "Switzerland",
  ES: "Spain",
  PT: "Portugal",
  IT: "Italy",
  AT: "Austria",
  DK: "Denmark",
  SE: "Sweden",
  NO: "Norway",
  FI: "Finland",
  PL: "Poland",
  CZ: "Czechia",
  EE: "Estonia",
};

const Job = z.object({
  id: z.string(),
  title: z.string(),
  url: z.string(),
  description: z.string().nullish(),
  employmentType: z.string().nullish(),
  locations: z.array(z.string()).nullish(),
  created: z.string().nullish(),
  workplace: z.string().nullish(),
  company: z.object({ title: z.string() }),
});
const Page = z.object({ jobs: z.array(z.unknown()), nextPageToken: z.string().nullish() });

const WORKPLACE: Record<string, RawJob["remoteHint"]> = {
  remote: "remote",
  hybrid: "hybrid",
  on_site: "onsite",
};

/** Smallest accepted day_range covering the time since the last run (plus a day of margin). */
export function workableDayRange(since: Date | undefined, now = new Date()): number {
  if (!since) return 7;
  const days = Math.ceil((now.getTime() - since.getTime()) / 86_400_000) + 1;
  return DAY_RANGES.find((d) => d >= days) ?? 30;
}

export interface WorkableSearch {
  params: Record<string, string>;
  maxPages: number;
}

/** Every profile country by name, then remote searches for the profiles' search titles. */
export function workableSearches(ctx: Pick<FetchCtx, "profile" | "since">): WorkableSearch[] {
  const day_range = String(workableDayRange(ctx.since));
  const out: WorkableSearch[] = profileCountries(ctx.profile)
    .map((c) => WORKABLE_COUNTRIES[c])
    .filter((x): x is string => !!x)
    .map((location) => ({ params: { location, day_range }, maxPages: WORKABLE_MAX_PAGES }));
  if (profileWantsRemote(ctx.profile)) {
    for (const query of searchTitles(ctx.profile)) {
      out.push({
        params: { query, workplace: "remote", day_range },
        maxPages: WORKABLE_REMOTE_PAGES,
      });
    }
  }
  return out;
}

export const workableSearch: Connector = {
  id: "workable_search",
  kind: "feed",
  needsCompany: false,
  async *fetch(ctx) {
    const seen = new Set<string>();
    for (const search of workableSearches(ctx)) {
      let token: string | undefined;
      for (let page = 0; page < search.maxPages; page++) {
        const params = new URLSearchParams(search.params);
        if (token) params.set("pageToken", token);
        const res = await ctx.http.json(`${API}?${params}`);
        if (res.notModified) break;
        const body = Page.safeParse(res.data);
        if (!body.success) throw new ConnectorError("workable_search: unexpected payload");
        for (const j of parseItems(Job, body.data.jobs, ctx.log, "workable_search")) {
          if (seen.has(j.id)) continue;
          seen.add(j.id);
          const remote = WORKPLACE[j.workplace ?? ""];
          const where = (j.locations ?? []).filter((l) => l !== "TELECOMMUTE").join("; ");
          yield {
            source: "workable_search",
            sourceJobId: j.id,
            companyName: j.company.title.trim(),
            title: j.title.trim(),
            url: j.url,
            locationRaw: remote === "remote" ? (where ? `Remote - ${where}` : "Remote") : where,
            remoteHint: remote,
            employmentType: j.employmentType ?? undefined,
            postedAt: j.created ? new Date(j.created) : undefined,
            descriptionHtml: j.description ?? undefined,
          };
        }
        token = body.data.nextPageToken ?? undefined;
        if (!token || body.data.jobs.length === 0) break;
      }
    }
  },
};
