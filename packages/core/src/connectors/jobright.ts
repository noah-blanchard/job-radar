import type { Connector, RawJob } from "./types";

/**
 * Jobright "New Grad" lists on GitHub: one README per field, a Markdown table refreshed daily.
 * Verified 2026-12-05 (raw.githubusercontent.com/jobright-ai/2026-{field}-New-Grad/master/README.md):
 * Marketing 1 085 rows, Software Engineer 730, Data Analysis 468, Consultant 297, Product
 * Management 121, Business Analyst 84, most posted in the last 3 days. The Sales table (22 479
 * rows, mostly retail and insurance sales reps) is left out on purpose.
 * Row: | **[Company](site)** | **[Title](https://jobright.ai/jobs/info/{id}?...)** | Location |
 * Work Model | Mon DD |. "↳" in the company cell repeats the previous company. Links go to
 * jobright.ai (no ATS discovery); duplicates of ATS postings merge by fingerprint.
 */
export const JOBRIGHT_FIELDS = [
  "Marketing",
  "Data-Analysis",
  "Business-Analyst",
  "Consultant",
  "Product-Management",
  "Software-Engineer",
] as const;

/** Rows older than this are skipped (a few old rows stay pinned at the top of some tables). */
export const JOBRIGHT_MAX_AGE_DAYS = 45;

const jobrightUrl = (field: string) =>
  `https://raw.githubusercontent.com/jobright-ai/2026-${field}-New-Grad/master/README.md`;

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** "Dec 04" -> the latest such date not after `now` (the table carries no year). */
export function jobrightDate(raw: string, now = new Date()): Date | undefined {
  const m = raw.trim().match(/^([A-Za-z]{3})\w*\s+(\d{1,2})$/);
  if (!m) return undefined;
  const month = MONTHS.indexOf(m[1]!.toLowerCase());
  if (month < 0) return undefined;
  const day = Number(m[2]);
  let d = new Date(Date.UTC(now.getUTCFullYear(), month, day, 12));
  if (d.getTime() > now.getTime() + 2 * 86_400_000)
    d = new Date(Date.UTC(now.getUTCFullYear() - 1, month, day, 12));
  return d;
}

/** "**[Text](url)**" -> {text, url}; plain cells give the text alone. */
function cellLink(cell: string): { text: string; url?: string } {
  const m = cell.match(/\[([^\]]+)\]\(([^)\s]+)\)/);
  if (m) return { text: m[1]!.trim(), url: m[2] };
  return { text: cell.replace(/\*\*/g, "").trim() };
}

const WORK_MODEL: Record<string, RawJob["remoteHint"]> = {
  remote: "remote",
  hybrid: "hybrid",
  "on site": "onsite",
  onsite: "onsite",
};

/** Rows of one README table as raw jobs. */
export function parseJobrightTable(md: string, now = new Date()): RawJob[] {
  const out: RawJob[] = [];
  const oldest = now.getTime() - JOBRIGHT_MAX_AGE_DAYS * 86_400_000;
  let company: string | undefined;
  for (const line of md.split("\n")) {
    if (!line.startsWith("|")) continue;
    const cells = line
      .split("|")
      .slice(1, -1)
      .map((c) => c.trim());
    if (cells.length < 5) continue;
    const [companyCell, titleCell, location, workModel, posted] = cells as [
      string,
      string,
      string,
      string,
      string,
    ];
    if (/^-+$/.test(companyCell) || companyCell.toLowerCase() === "company") continue;
    if (companyCell !== "↳") company = cellLink(companyCell).text;
    const title = cellLink(titleCell);
    if (!company || !title.text || !title.url) continue;
    const id = title.url.match(/\/jobs\/info\/([a-z0-9]+)/i)?.[1];
    if (!id) continue;
    let url: string;
    try {
      const u = new URL(title.url);
      u.search = "";
      url = u.toString();
    } catch {
      continue;
    }
    const postedAt = jobrightDate(posted, now);
    if (postedAt && postedAt.getTime() < oldest) continue;
    out.push({
      source: "github_jobright",
      sourceJobId: id,
      companyName: company,
      title: title.text,
      url,
      applyUrl: url,
      locationRaw: location || undefined,
      remoteHint: WORK_MODEL[workModel.toLowerCase()],
      postedAt,
      // Curated new-grad lists.
      seniorityHint: "entry",
    });
  }
  return out;
}

export const githubJobright: Connector = {
  id: "github_jobright",
  kind: "feed",
  needsCompany: false,
  async *fetch(ctx) {
    const seen = new Set<string>();
    let unchanged = 0;
    for (const field of JOBRIGHT_FIELDS) {
      // raw.githubusercontent.com needs no token (and must never receive one).
      const res = await ctx.http.text(jobrightUrl(field), { cacheKey: `github_jobright:${field}` });
      if (res.notModified) {
        unchanged++;
        continue;
      }
      const rows = parseJobrightTable(res.data);
      if (rows.length === 0) ctx.log.warn({ source: "github_jobright", field }, "empty table");
      for (const job of rows) {
        if (seen.has(job.sourceJobId)) continue;
        seen.add(job.sourceJobId);
        yield job;
      }
    }
    if (unchanged === JOBRIGHT_FIELDS.length) ctx.markUnchanged();
  },
};
