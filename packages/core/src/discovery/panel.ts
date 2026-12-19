import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { HttpClient } from "../http/types";
import { countryCode, parseLocation } from "../normalize/location";
import { normKey, stripAccents } from "../normalize/text";

/**
 * Employer panel: probes a list of company NAMES on the public ATS board APIs (the endpoints the
 * connectors use) and keeps only boards whose name is verified, so homonyms ("Metro", "Garage")
 * never reach the seed. Output = seed lines with a priority from where the jobs are.
 *
 * Name check, in order:
 *  - name returned by the API (Greenhouse company_name, SmartRecruiters company.name, Workable
 *    account name, Recruitee company_name, Personio subcompany, Teamtailor channel title);
 *  - otherwise (Lever, Ashby, Gem, Breezy, Pinpoint) the exact name at least twice in the job
 *    descriptions.
 */

export interface PanelCandidate {
  name: string;
  /** Slugs given on the candidate line, tried before the derived ones. */
  slugs: string[];
  /** Boards checked by hand and rejected (homonyms), as "ats:key": `Vinci | !ashby:vinci`. */
  exclude?: string[];
}

export interface BoardSample {
  ats: string;
  atsKey: string;
  jobs: number;
  /** Company name from the API, when it returns one. */
  apiName?: string;
  /** Description text (for the name check when the API returns no name). */
  text: string;
  /** Raw location strings (with structured country hints) of the jobs. */
  places: { raw: string; country?: string | null; remote?: boolean }[];
}

export type Region = "CA" | "EU" | "REMOTE" | "OTHER";

export interface PanelHit {
  candidate: string;
  ats: string;
  atsKey: string;
  jobs: number;
  apiName?: string;
  /** How the name was verified. */
  check: "api-name" | "text";
  countries: Record<string, number>;
  regions: Record<Region, number>;
  priority: "high" | "normal" | "low";
}

const LEGAL =
  /\b(gmbh|ag|sa|sas|sasu|sarl|sl|slu|spa|srl|bv|nv|ab|as|asa|oy|oyj|aps|a s|ltd|limited|inc|llc|plc|se|kg|kgaa|co|corp|group|groupe|grupo|gruppe|holding|holdings|international|the)\b/g;

/** Name used for matching: accents, punctuation and legal suffixes removed. */
export function panelKey(name: string): string {
  return normKey(name.replace(/\([^)]*\)/g, " "))
    .replace(LEGAL, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** "Glovo" -> ["glovo"]; "Back Market" -> ["backmarket", "back-market"]; "N26" -> ["n26"]. */
export function panelSlugs(c: PanelCandidate): string[] {
  const key = panelKey(c.name) || normKey(c.name);
  const words = key.split(" ").filter(Boolean);
  const derived = [words.join(""), words.join("-")];
  return [...new Set([...c.slugs.map((s) => s.toLowerCase()), ...derived])].filter(
    (s) => s.length >= 2,
  );
}

/**
 * Candidate file: one company per line, `Name` or `Name | slug1, slug2, !ats:key`. A `!` entry is
 * a board rejected by hand (homonym). `#` starts a comment; blank lines are ignored. Duplicate
 * names (same key) are merged.
 */
export function parseCandidates(text: string): PanelCandidate[] {
  const out = new Map<string, PanelCandidate>();
  for (const line of text.split(/\r?\n/)) {
    const clean = line.replace(/#.*$/, "").trim();
    if (!clean) continue;
    const [name, slugs] = clean.split("|").map((x) => x.trim());
    if (!name) continue;
    const key = panelKey(name) || normKey(name);
    if (!key) continue;
    const tokens = (slugs ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const exclude = tokens.filter((t) => t.startsWith("!")).map((t) => t.slice(1).toLowerCase());
    const prev = out.get(key);
    if (prev) {
      // Same company listed twice (two country files): exclusions of every line apply.
      if (exclude.length) prev.exclude = [...new Set([...(prev.exclude ?? []), ...exclude])];
      continue;
    }
    out.set(key, {
      name,
      slugs: tokens.filter((t) => !t.startsWith("!")),
      ...(exclude.length ? { exclude } : {}),
    });
  }
  return [...out.values()];
}

/** Words a board name may add to the company name ("Glovoapp", "Zuhlke Engineering"). */
const NOISE_TAIL =
  /^(app|apps|hq|io|ai|tech|technology|technologies|software|digital|labs?|engineering|solutions|systems|services|careers|jobs|team|global|europe|official|online|platform|company|studios?|games|bank|energy|health|group)$/;

/**
 * API name and candidate name are the same company ("N26 GmbH" ~ "N26", "Glovoapp" ~ "Glovo"):
 * equal once legal suffixes are gone, or the longer one adds a single generic word.
 */
export function sameCompany(candidate: string, apiName: string): boolean {
  const a = panelKey(candidate).replace(/ /g, "");
  const b = panelKey(apiName).replace(/ /g, "");
  if (!a || !b) return false;
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return short.length >= 3 && long.startsWith(short) && NOISE_TAIL.test(long.slice(short.length));
}

/** Whole-word, case- and accent-insensitive occurrences of the name in the text. */
export function nameOccurrences(name: string, text: string): number {
  const n = stripAccents(name).trim();
  if (n.length < 2) return 0;
  const esc = n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
  const re = new RegExp(`(?<![\\p{L}\\p{N}])${esc}(?![\\p{L}\\p{N}])`, "giu");
  return (stripAccents(text).match(re) ?? []).length;
}

const EUROPE = new Set([
  "AT",
  "BE",
  "BG",
  "CH",
  "CY",
  "CZ",
  "DE",
  "DK",
  "EE",
  "ES",
  "FI",
  "FR",
  "GB",
  "GR",
  "HR",
  "HU",
  "IE",
  "IS",
  "IT",
  "LI",
  "LT",
  "LU",
  "LV",
  "MC",
  "MT",
  "NL",
  "NO",
  "PL",
  "PT",
  "RO",
  "RS",
  "SE",
  "SI",
  "SK",
  "UA",
  "AD",
]);
const EUROPE_RE = /\b(europe|emea|eu|european union|union europeenne|dach|benelux|nordics?)\b/;

/** Region of one job place. */
export function placeRegion(p: BoardSample["places"][number]): {
  region: Region;
  cc: string | null;
} {
  const loc = parseLocation(p.raw, { country: p.country ?? null });
  const cc = loc.country ?? countryCode(p.country ?? null);
  if (cc === "CA") return { region: "CA", cc };
  if (cc && EUROPE.has(cc)) return { region: "EU", cc };
  const k = normKey(p.raw);
  if (!cc && EUROPE_RE.test(k)) return { region: "EU", cc: null };
  if (!cc && (p.remote || loc.remote === "remote")) return { region: "REMOTE", cc: null };
  return { region: "OTHER", cc };
}

/** Same rule as the 2026-12-05 panel: Canada = high, Europe or remote = normal, else low. */
export function summarize(
  sample: BoardSample,
): Pick<PanelHit, "countries" | "regions" | "priority"> {
  const regions: Record<Region, number> = { CA: 0, EU: 0, REMOTE: 0, OTHER: 0 };
  const countries: Record<string, number> = {};
  for (const p of sample.places) {
    const { region, cc } = placeRegion(p);
    regions[region]++;
    if (cc) countries[cc] = (countries[cc] ?? 0) + 1;
  }
  const priority = regions.CA > 0 ? "high" : regions.EU + regions.REMOTE > 0 ? "normal" : "low";
  return { countries, regions, priority };
}

/** Verified board, or null (no jobs, or the name does not match). */
export function verify(candidate: string, s: BoardSample): PanelHit | null {
  if (s.jobs <= 0) return null;
  let check: PanelHit["check"];
  if (s.apiName !== undefined && s.apiName.trim()) {
    if (!sameCompany(candidate, s.apiName)) return null;
    check = "api-name";
  } else {
    if (nameOccurrences(candidate, s.text) < 2) return null;
    check = "text";
  }
  return {
    candidate,
    ats: s.ats,
    atsKey: s.atsKey,
    jobs: s.jobs,
    apiName: s.apiName,
    check,
    ...summarize(s),
  };
}

// ---------- Board samplers (one per ATS) ----------

type Sampler = (http: HttpClient, slug: string) => Promise<BoardSample | null>;
type J = Record<string, unknown>;

const MAX_TEXT_JOBS = 40;
const arr = (x: unknown): J[] => (Array.isArray(x) ? (x as J[]) : []);
const str = (x: unknown): string => (typeof x === "string" ? x : "");

async function getJson(http: HttpClient, url: string): Promise<unknown> {
  const r = await http.json(url);
  return r.notModified ? undefined : r.data;
}

function textOf(jobs: J[], fields: string[]): string {
  return jobs
    .slice(0, MAX_TEXT_JOBS)
    .map((j) => fields.map((f) => str(j[f])).join(" "))
    .join("\n");
}

const lever =
  (eu: boolean): Sampler =>
  async (http, s) => {
    const host = eu ? "api.eu.lever.co" : "api.lever.co";
    const d = arr(await getJson(http, `https://${host}/v0/postings/${s}?mode=json`));
    if (!d.length) return null;
    return {
      ats: "lever",
      atsKey: eu ? `eu:${s}` : s,
      jobs: d.length,
      text: textOf(d, [
        "descriptionPlain",
        "additionalPlain",
        "openingPlain",
        "descriptionBodyPlain",
      ]),
      places: d.map((j) => {
        const cat = (j.categories ?? {}) as J;
        return {
          raw: str(cat.location) || arr(cat.allLocations).map(str).join(", "),
          country: str(j.country) || null,
          remote: j.workplaceType === "remote",
        };
      }),
    };
  };

export const PANEL_SAMPLERS: Record<string, Sampler> = {
  greenhouse: async (http, s) => {
    const d = (await getJson(http, `https://boards-api.greenhouse.io/v1/boards/${s}/jobs`)) as
      { jobs?: J[] } | undefined;
    const jobs = arr(d?.jobs);
    if (!jobs.length) return null;
    return {
      ats: "greenhouse",
      atsKey: s,
      jobs: jobs.length,
      apiName: str(jobs[0]!.company_name) || undefined,
      text: "",
      places: jobs.map((j) => ({ raw: str((j.location as J | undefined)?.name) })),
    };
  },
  lever: lever(false),
  lever_eu: lever(true),
  ashby: async (http, s) => {
    const d = (await getJson(http, `https://api.ashbyhq.com/posting-api/job-board/${s}`)) as
      { jobs?: J[] } | undefined;
    const jobs = arr(d?.jobs);
    if (!jobs.length) return null;
    return {
      ats: "ashby",
      atsKey: s,
      jobs: jobs.length,
      text: textOf(jobs, ["descriptionPlain"]),
      places: jobs.map((j) => {
        const addr = ((j.address as J | undefined)?.postalAddress ?? {}) as J;
        return {
          raw: str(j.location),
          country: str(addr.addressCountry) || null,
          remote: j.isRemote === true,
        };
      }),
    };
  },
  smartrecruiters: async (http, s) => {
    const d = (await getJson(
      http,
      `https://api.smartrecruiters.com/v1/companies/${s}/postings?limit=100`,
    )) as { totalFound?: number; content?: J[] } | undefined;
    const jobs = arr(d?.content);
    if (!d?.totalFound || !jobs.length) return null;
    return {
      ats: "smartrecruiters",
      atsKey: s,
      jobs: d.totalFound,
      apiName: str((jobs[0]!.company as J | undefined)?.name) || undefined,
      text: "",
      places: jobs.map((j) => {
        const l = (j.location ?? {}) as J;
        return {
          raw: [str(l.city), str(l.region), str(l.country)].filter(Boolean).join(", "),
          country: str(l.country) || null,
          remote: l.remote === true,
        };
      }),
    };
  },
  workable: async (http, s) => {
    const d = (await getJson(http, `https://apply.workable.com/api/v1/widget/accounts/${s}`)) as
      { name?: string; jobs?: J[] } | undefined;
    const jobs = arr(d?.jobs);
    if (!jobs.length) return null;
    return {
      ats: "workable",
      atsKey: s,
      jobs: jobs.length,
      apiName: d?.name || undefined,
      text: "",
      places: jobs.map((j) => ({
        raw: [str(j.city), str(j.country)].filter(Boolean).join(", "),
        country: str(j.country) || null,
        remote: j.telecommuting === true,
      })),
    };
  },
  gem: async (http, s) => {
    const jobs = arr(await getJson(http, `https://api.gem.com/job_board/v0/${s}/job_posts/`));
    if (!jobs.length) return null;
    return {
      ats: "gem",
      atsKey: s,
      jobs: jobs.length,
      text: textOf(jobs, ["content"]),
      places: jobs.map((j) => ({
        raw: str((j.location as J | undefined)?.name),
        remote: j.location_type === "remote",
      })),
    };
  },
  recruitee: async (http, s) => {
    const d = (await getJson(http, `https://${s}.recruitee.com/api/offers/`)) as
      { offers?: J[] } | undefined;
    const jobs = arr(d?.offers);
    if (!jobs.length) return null;
    return {
      ats: "recruitee",
      atsKey: s,
      jobs: jobs.length,
      apiName: str(jobs[0]!.company_name) || undefined,
      text: "",
      places: jobs.map((j) => ({
        raw: str(j.location),
        country: str(j.country_code) || null,
        remote: j.remote === true,
      })),
    };
  },
  personio: async (http, s) => {
    const r = await http.text(`https://${s}.jobs.personio.de/xml`);
    if (r.notModified || !r.data.includes("<workzag-jobs")) return null;
    const positions = r.data.split("<position>").slice(1);
    if (!positions.length) return null;
    const tag = (p: string, t: string) =>
      p.match(new RegExp(`<${t}>([\\s\\S]*?)</${t}>`))?.[1]?.trim() ?? "";
    return {
      ats: "personio",
      atsKey: s,
      jobs: positions.length,
      apiName: tag(positions[0]!, "subcompany").replace(/&amp;/g, "&") || undefined,
      text: positions.slice(0, MAX_TEXT_JOBS).join("\n"),
      places: positions.map((p) => ({ raw: tag(p, "office") })),
    };
  },
  teamtailor: async (http, s) => {
    const host = `${s}.teamtailor.com`;
    const r = await http.text(`https://${host}/jobs.rss`);
    if (r.notModified || !r.data.includes("<rss")) return null;
    const items = r.data.split("<item>").slice(1);
    if (!items.length) return null;
    const title = r.data.match(/<channel>\s*<title>([\s\S]*?)<\/title>/)?.[1]?.trim() ?? "";
    return {
      ats: "teamtailor",
      atsKey: host,
      jobs: items.length,
      apiName: title.replace(/^jobs? (at|bei|chez|hos|på)\s+/i, "") || undefined,
      text: "",
      places: items.map((it) => {
        const city = it.match(/<tt:city>([\s\S]*?)<\/tt:city>/)?.[1] ?? "";
        const country = it.match(/<tt:country>([\s\S]*?)<\/tt:country>/)?.[1] ?? "";
        return {
          raw: [city, country].filter(Boolean).join(", "),
          country: country || null,
          remote: /<remoteStatus>\s*fully/i.test(it),
        };
      }),
    };
  },
  breezy: async (http, s) => {
    const jobs = arr(await getJson(http, `https://${s}.breezy.hr/json`));
    if (!jobs.length) return null;
    return {
      ats: "breezy",
      atsKey: s,
      jobs: jobs.length,
      apiName: str((jobs[0]!.company as J | undefined)?.name) || undefined,
      text: textOf(jobs, ["description"]),
      places: jobs.map((j) => {
        const l = (j.location ?? {}) as J;
        return {
          raw: str(l.name),
          country: str((l.country as J | undefined)?.id) || null,
          remote: l.is_remote === true,
        };
      }),
    };
  },
  pinpoint: async (http, s) => {
    const d = (await getJson(http, `https://${s}.pinpointhq.com/postings.json`)) as
      { data?: J[] } | undefined;
    const jobs = arr(d?.data);
    if (!jobs.length) return null;
    return {
      ats: "pinpoint",
      atsKey: s,
      jobs: jobs.length,
      text: textOf(jobs, ["description", "key_responsibilities", "skills_knowledge_expertise"]),
      places: jobs.map((j) => {
        const l = (j.location ?? {}) as J;
        return {
          raw: [str(l.city), str(l.name)].filter(Boolean).join(", "),
          remote: j.workplace_type === "remote",
        };
      }),
    };
  },
};

/** ATS reached through one shared API host (an exact host to allow), vs one host per company. */
export const PANEL_SHARED_HOST_ATS = [
  "greenhouse",
  "lever",
  "lever_eu",
  "ashby",
  "smartrecruiters",
  "gem",
  "workable",
];

/**
 * Probes one candidate on the given ATS with each slug. Returns every verified board, best
 * first (most jobs); `samples` counts boards that answered with jobs (verified or not).
 */
export async function probeCandidate(
  http: HttpClient,
  c: PanelCandidate,
  atsList: readonly string[],
): Promise<{ hits: PanelHit[]; rejected: BoardSample[] }> {
  const hits: PanelHit[] = [];
  const rejected: BoardSample[] = [];
  const seen = new Set<string>();
  const tasks: Promise<void>[] = [];
  for (const slug of panelSlugs(c)) {
    for (const ats of atsList) {
      const sampler = PANEL_SAMPLERS[ats];
      if (!sampler) continue;
      tasks.push(
        sampler(http, encodeURIComponent(slug))
          .catch(() => null)
          .then((s) => {
            if (!s) return;
            const id = `${s.ats}:${s.atsKey}`;
            if (seen.has(id) || c.exclude?.includes(id.toLowerCase())) return;
            seen.add(id);
            const v = verify(c.name, s);
            if (v) hits.push(v);
            else if (s.jobs > 0) rejected.push(s);
          }),
      );
    }
  }
  await Promise.all(tasks);
  hits.sort((a, b) => b.jobs - a.jobs);
  return { hits, rejected };
}

/** One seed line, the format of config/companies.seed.yaml. */
export function seedLine(h: PanelHit, name = h.candidate): string {
  const top = Object.entries(h.countries)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([cc, n]) => `${cc} ${n}`)
    .join(", ");
  return `  - { name: ${JSON.stringify(name)}, priority: ${h.priority}, ats: ${h.ats}, ats_key: ${JSON.stringify(h.atsKey)} } # ${h.jobs} offres${top ? ` (${top})` : ""}`;
}

// ---------- Candidate files and batches ----------

/** Every `config/panel/*.txt` file, merged (a name in two files is kept once). */
export function loadPanelCandidates(dir: string): PanelCandidate[] {
  const panelDir = join(dir, "panel");
  if (!existsSync(panelDir)) return [];
  const text = readdirSync(panelDir)
    .filter((f) => f.endsWith(".txt"))
    .sort()
    .map((f) => readFileSync(join(panelDir, f), "utf8"))
    .join("\n");
  return parseCandidates(text);
}

/** Key of a candidate in the probe state (kv `panel_probed`: key -> ISO date of the last probe). */
export const candidateKey = (c: PanelCandidate) => panelKey(c.name) || normKey(c.name);

/** Candidates never probed first (file order), then the oldest probes older than `reprobeDays`. */
export function pickPanelBatch(
  candidates: readonly PanelCandidate[],
  probed: Readonly<Record<string, string>>,
  batch: number,
  reprobeDays: number,
  now = new Date(),
): PanelCandidate[] {
  const cutoff = now.getTime() - reprobeDays * 86_400_000;
  const fresh: PanelCandidate[] = [];
  const stale: { c: PanelCandidate; at: number }[] = [];
  for (const c of candidates) {
    const at = probed[candidateKey(c)];
    if (!at) fresh.push(c);
    else if (Date.parse(at) < cutoff) stale.push({ c, at: Date.parse(at) });
  }
  stale.sort((a, b) => a.at - b.at);
  return [...fresh, ...stale.map((s) => s.c)].slice(0, batch);
}
