/**
 * Inbox filters <-> URL search params. Shared by the server page (query) and the client filter
 * bar (URL updates): every filter lives in the URL.
 *
 * Multi-value filters (countries, cities, companies, domains, sources, work modes, new grad) are
 * repeated params (`?country=CA&country=FR`): values of one filter are OR-ed, filters are AND-ed.
 */

export const STATUSES = ["new", "saved", "applied", "interview", "rejected", "ignored"] as const;
export type JobStatus = (typeof STATUSES)[number];
export const PIPELINE_STATUSES = ["saved", "applied", "interview", "rejected"] as const;

export const SINCE = { "24h": 24, "3d": 72, "7d": 168, all: 0 } as const;
export type Since = keyof typeof SINCE;

/** "todo" = never triaged (default); "active" = everything but ignored. */
export type StatusFilter = "active" | "todo" | "all" | JobStatus;
export const STATUS_FILTERS = ["todo", "active", "all", ...STATUSES.slice(1)] as const;

export const REMOTES = ["remote", "hybrid", "onsite", "unknown"] as const;
export type RemoteKind = (typeof REMOTES)[number];

export const NEW_GRAD = ["yes", "unknown", "no"] as const;
export type NewGradValue = (typeof NEW_GRAD)[number];

export type SortKey = "score" | "recent";

export interface InboxFilters {
  q: string;
  /** ISO 3166-1 alpha-2 codes. */
  country: string[];
  /** Case-insensitive "contains" matches. */
  city: string[];
  remote: RemoteKind[];
  newGrad: NewGradValue[];
  /** Profile domain keys: an offer matches when it has any of them. */
  domain: string[];
  source: string[];
  /** Case-insensitive "contains" matches. */
  company: string[];
  minScore: number;
  since: Since;
  status: StatusFilter;
  closed: boolean;
  sort: SortKey;
  page: number;
}

export const DEFAULT_FILTERS: InboxFilters = {
  q: "",
  country: [],
  city: [],
  remote: [],
  newGrad: [],
  domain: [],
  source: [],
  company: [],
  minScore: 0,
  since: "all",
  status: "todo",
  closed: false,
  sort: "score",
  page: 1,
};

/** The multi-value filters, with their URL param names. */
export const LIST_KEYS = {
  country: "country",
  city: "city",
  remote: "remote",
  newGrad: "ng",
  domain: "domain",
  source: "source",
  company: "company",
} as const satisfies Partial<Record<keyof InboxFilters, string>>;
export type ListKey = keyof typeof LIST_KEYS;

export const PAGE_SIZE = 50;
/** At most this many values per multi-value filter (bounded SQL). */
export const MAX_VALUES = 20;

type Params = Record<string, string | string[] | undefined> | URLSearchParams;

function getAll(p: Params, k: string): string[] {
  const v = p instanceof URLSearchParams ? p.getAll(k) : p[k];
  return (Array.isArray(v) ? v : v === undefined ? [] : [v]).map((s) => s.trim());
}

const get = (p: Params, k: string): string => getAll(p, k)[0] ?? "";

const oneOf = <T extends string>(v: string, allowed: readonly T[], def: T): T =>
  (allowed as readonly string[]).includes(v) ? (v as T) : def;

/** Distinct, non-empty, bounded values. */
function list(values: string[], max: number, map: (s: string) => string = (s) => s): string[] {
  const out: string[] = [];
  for (const raw of values) {
    const v = map(raw).slice(0, max);
    if (v && !out.includes(v)) out.push(v);
    if (out.length === MAX_VALUES) break;
  }
  return out;
}

const enumList = <T extends string>(values: string[], allowed: readonly T[]): T[] =>
  allowed.filter((a) => values.includes(a));

export function parseFilters(p: Params): InboxFilters {
  const minScore = Math.round(Number(get(p, "min")));
  const page = Math.floor(Number(get(p, "page")));
  return {
    q: get(p, "q").slice(0, 200),
    country: list(getAll(p, "country"), 2, (s) => s.toUpperCase()).filter((c) =>
      /^[A-Z]{2}$/.test(c),
    ),
    city: list(getAll(p, "city"), 80),
    remote: enumList(getAll(p, "remote"), REMOTES),
    newGrad: enumList(getAll(p, "ng"), NEW_GRAD),
    domain: list(getAll(p, "domain"), 60),
    source: list(getAll(p, "source"), 60),
    company: list(getAll(p, "company"), 120),
    minScore: Number.isFinite(minScore) ? Math.max(0, Math.min(100, minScore)) : 0,
    since: oneOf(get(p, "since"), Object.keys(SINCE) as Since[], "all"),
    status: oneOf(get(p, "status"), STATUS_FILTERS, "todo"),
    closed: get(p, "closed") === "1",
    sort: oneOf(get(p, "sort"), ["score", "recent"], "score"),
    page: Number.isFinite(page) && page > 0 ? Math.min(page, 10_000) : 1,
  };
}

/** Only non-default values go to the URL (short, shareable links). */
export function filtersToParams(f: InboxFilters): URLSearchParams {
  const out = new URLSearchParams();
  const d = DEFAULT_FILTERS;
  if (f.q) out.set("q", f.q);
  for (const [key, param] of Object.entries(LIST_KEYS) as [ListKey, string][])
    for (const v of f[key]) out.append(param, v);
  if (f.minScore > 0) out.set("min", String(f.minScore));
  if (f.since !== d.since) out.set("since", f.since);
  if (f.status !== d.status) out.set("status", f.status);
  if (f.closed) out.set("closed", "1");
  if (f.sort !== d.sort) out.set("sort", f.sort);
  if (f.page > 1) out.set("page", String(f.page));
  return out;
}

export function inboxHref(f: InboxFilters): string {
  const qs = filtersToParams(f).toString();
  return qs ? `/?${qs}` : "/";
}

/**
 * One-click views over the filters: they set status + since and keep every other filter.
 * Labels: `views.<id>` (statuses: `status.<status>`) in the interface dictionaries.
 */
export const VIEWS = [
  { id: "todo", status: "todo", since: "all" },
  { id: "fresh", status: "todo", since: "24h" },
  { id: "saved", status: "saved", since: "all" },
  { id: "all", status: "active", since: "all" },
] as const satisfies readonly { id: string; status: StatusFilter; since: Since }[];
export type ViewId = (typeof VIEWS)[number]["id"];

export function currentView(f: InboxFilters): ViewId | null {
  return VIEWS.find((v) => v.status === f.status && v.since === f.since)?.id ?? null;
}

export function applyView(f: InboxFilters, id: ViewId): InboxFilters {
  const v = VIEWS.find((x) => x.id === id)!;
  return { ...f, status: v.status, since: v.since, page: 1 };
}

/** Filters beyond the view (status/since) and sort: one per filter, whatever its value count. */
export function activeFilterCount(f: InboxFilters): number {
  return [
    f.q !== "",
    ...Object.keys(LIST_KEYS).map((k) => f[k as ListKey].length > 0),
    f.minScore > 0,
    f.closed,
  ].filter(Boolean).length;
}

/** Filters back to their defaults, keeping the view and the sort. */
export function clearFilters(f: InboxFilters): InboxFilters {
  return { ...DEFAULT_FILTERS, status: f.status, since: f.since, sort: f.sort };
}

/** Whether a job with this status belongs to the list for this status filter. */
export function matchesStatus(status: JobStatus, filter: StatusFilter): boolean {
  if (filter === "all") return true;
  if (filter === "active") return status !== "ignored";
  if (filter === "todo") return status === "new";
  return status === filter;
}

const ACRONYMS: Record<string, string> = {
  ai: "AI",
  ml: "ML",
  dsp: "DSP",
  qa: "QA",
  ui: "UI",
  ux: "UX",
  api: "API",
  bi: "BI",
  gpu: "GPU",
  ios: "iOS",
  os: "OS",
  sre: "SRE",
  ar: "AR",
  vr: "VR",
  "3d": "3D",
  hpc: "HPC",
  nlp: "NLP",
  llm: "LLM",
  cpp: "C++",
  dotnet: ".NET",
  recsys: "RecSys",
  devops: "DevOps",
  gamedev: "Gamedev",
  fullstack: "Full stack",
};

/** A profile domain key as a label: "audio_dsp" -> "Audio DSP", "backend_dotnet" -> "Backend .NET". */
export function domainLabel(key: string): string {
  const words = key.split(/[_\s-]+/).filter(Boolean);
  return words
    .map((w, i) => {
      const lower = w.toLowerCase();
      if (ACRONYMS[lower]) return i > 0 && lower === "fullstack" ? "full stack" : ACRONYMS[lower];
      return i === 0 ? lower.charAt(0).toUpperCase() + lower.slice(1) : lower;
    })
    .join(" ");
}

/** Accent- and case-insensitive form, for matching typed text against option labels. */
export function fold(s: string): string {
  return s
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();
}
