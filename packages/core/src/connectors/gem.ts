import { z } from "zod";
import { parseItems } from "./parse";
import { ConnectorError, requireCompany, type Connector, type RawJob } from "./types";

// Verified 2026-12-05: GET api.gem.com/job_board/v0/{board}/job_posts/ -> 200, a JSON array of
// posts (Greenhouse-like fields: absolute_url, content HTML, location.name, location_type,
// first_published_at). Boards live at jobs.gem.com/{board}. No company name in the payload.
const JobSchema = z.object({
  id: z.string(),
  title: z.string(),
  absolute_url: z.string(),
  content: z.string().nullish(),
  employment_type: z.string().nullish(),
  first_published_at: z.string().nullish(),
  updated_at: z.string().nullish(),
  location: z.object({ name: z.string().nullish() }).nullish(),
  location_type: z.string().nullish(),
});

const WORKPLACE: Record<string, RawJob["remoteHint"]> = {
  remote: "remote",
  hybrid: "hybrid",
  in_office: "onsite",
  onsite: "onsite",
  on_site: "onsite",
};

export const gem: Connector = {
  id: "gem",
  kind: "ats",
  needsCompany: true,
  async *fetch(ctx, company) {
    const c = requireCompany("gem", company);
    const url = `https://api.gem.com/job_board/v0/${encodeURIComponent(c.atsKey)}/job_posts/`;
    const res = await ctx.http.json(url, { cacheKey: `gem:${c.atsKey}` });
    if (res.notModified) return ctx.markUnchanged();
    if (!Array.isArray(res.data))
      throw new ConnectorError(`gem: unexpected payload for ${c.atsKey}`);

    for (const j of parseItems(JobSchema, res.data, ctx.log, "gem")) {
      const posted = j.first_published_at ?? j.updated_at;
      yield {
        source: "gem",
        sourceJobId: j.id,
        companyName: c.name,
        title: j.title.trim(),
        url: j.absolute_url,
        applyUrl: j.absolute_url,
        locationRaw: j.location?.name ?? undefined,
        remoteHint: WORKPLACE[j.location_type ?? ""],
        employmentType: j.employment_type?.replace(/_/g, " ") ?? undefined,
        postedAt: posted ? new Date(posted) : undefined,
        descriptionHtml: j.content ?? undefined,
      };
    }
  },
};
