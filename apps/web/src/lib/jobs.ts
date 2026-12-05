import "server-only";
import { queryRows, sql, type SQL } from "@jobradar/db";
import { getDb } from "./db";
import { PAGE_SIZE, SINCE, type InboxFilters, type JobStatus } from "./filters";

export interface InboxRow extends Record<string, unknown> {
  id: number;
  title: string;
  company_name: string;
  city: string | null;
  region: string | null;
  country: string | null;
  remote: "onsite" | "hybrid" | "remote" | "unknown";
  score: number | null;
  is_new_grad: boolean | null;
  first_seen_at: string;
  url: string;
  apply_url: string | null;
  source: string;
  domains: string[];
  closed_at: string | null;
  status: JobStatus;
  /** Score parts as [key, points], in breakdown order (the row's score ledger). */
  ledger: [string, number][];
}

/** The user's scores and statuses: every Inbox query is scoped to one user. */
const scoped = (userId: number) => sql`jobs j
  join job_scores sc on sc.job_id = j.id and sc.user_id = ${userId}
  left join job_status s on s.job_id = j.id and s.user_id = ${userId}`;

/** `col ilike '%v%'` for any of the values (OR-ed; served by the trigram indexes). */
const containsAny = (col: SQL, values: string[]): SQL =>
  sql`(${sql.join(
    values.map((v) => sql`${col} ilike ${`%${escapeLike(v)}%`}`),
    sql` or `,
  )})`;

/** `%` and `_` typed in a filter are literal characters, not wildcards. */
const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

const textArray = (values: string[]) =>
  sql`array[${sql.join(
    values.map((v) => sql`${v}`),
    sql`, `,
  )}]::text[]`;

/** WHERE clause of the Inbox, built only from bound parameters. */
function where(f: InboxFilters): SQL {
  const c: SQL[] = [];
  // sc.open / sc.first_seen_at: copies of the job's (triggers), served by the partial indexes.
  if (!f.closed) c.push(sql`sc.open`);
  if (f.q) c.push(sql`j.tsv @@ websearch_to_tsquery('simple', ${f.q})`);
  if (f.country.length) c.push(sql`j.country = any(${textArray(f.country)})`);
  if (f.city.length) c.push(containsAny(sql`j.city`, f.city));
  if (f.remote.length) c.push(sql`j.remote::text = any(${textArray(f.remote)})`);
  if (f.newGrad.length && f.newGrad.length < 3) {
    const ng: SQL[] = [];
    if (f.newGrad.includes("yes")) ng.push(sql`j.is_new_grad`);
    if (f.newGrad.includes("no")) ng.push(sql`j.is_new_grad = false`);
    if (f.newGrad.includes("unknown")) ng.push(sql`j.is_new_grad is null`);
    c.push(sql`(${sql.join(ng, sql` or `)})`);
  }
  // Overlap: the offer matches any of the chosen domains (GIN index).
  if (f.domain.length) c.push(sql`sc.domains && ${textArray(f.domain)}`);
  if (f.source.length)
    c.push(
      sql`exists (select 1 from job_sources js where js.job_id = j.id
        and js.source = any(${textArray(f.source)}))`,
    );
  if (f.company.length) c.push(containsAny(sql`j.company_name`, f.company));
  if (f.minScore > 0) c.push(sql`sc.score >= ${f.minScore}`);
  if (SINCE[f.since] > 0)
    c.push(sql`sc.first_seen_at >= now() - make_interval(hours => ${SINCE[f.since]})`);
  // Anti-joins rather than conditions on the left-joined row: the planner estimates them well
  // and walks the partial score index, stopping after PAGE_SIZE rows.
  const statusIs = (cond: SQL) =>
    sql`not exists (select 1 from job_status x where x.user_id = sc.user_id
      and x.job_id = sc.job_id and ${cond})`;
  if (f.status === "active") c.push(statusIs(sql`x.status = 'ignored'`));
  else if (f.status === "todo" || f.status === "new") c.push(statusIs(sql`x.status <> 'new'`));
  else if (f.status !== "all") c.push(sql`s.status = ${f.status}::job_status_kind`);
  return c.length ? sql.join(c, sql` and `) : sql`true`;
}

function orderBy(f: InboxFilters): SQL {
  // Same column order and NULLS LAST as job_scores_open_{recent,score}_idx (index-ordered scan).
  return f.sort === "recent"
    ? sql`sc.first_seen_at desc nulls last, sc.job_id desc nulls last`
    : sql`sc.score desc nulls last, sc.first_seen_at desc nulls last, sc.job_id desc nulls last`;
}

/** One slice of the Inbox (infinite scroll): `offset` rows in, at most PAGE_SIZE rows. */
export async function loadInboxRows(
  userId: number,
  f: InboxFilters,
  offset: number,
): Promise<InboxRow[]> {
  const rows = await queryRows<InboxRow>(
    getDb(),
    sql`
    select j.id, j.title, j.company_name, j.city, j.region, j.country, j.remote, sc.score,
      j.is_new_grad, j.first_seen_at, j.url, j.apply_url, j.source, sc.domains, j.closed_at,
      coalesce(s.status, 'new') as status,
      coalesce((select jsonb_agg(jsonb_build_array(p->>'key', (p->>'points')::int))
        from jsonb_array_elements(sc.score_breakdown->'parts') p), '[]'::jsonb) as ledger
    from ${scoped(userId)}
    where ${where(f)}
    order by ${orderBy(f)}
    limit ${PAGE_SIZE} offset ${Math.max(0, Math.floor(offset))}`,
  );
  return rows.map((r) => ({
    ...r,
    id: Number(r.id),
    first_seen_at: new Date(r.first_seen_at).toISOString(),
    closed_at: r.closed_at ? new Date(r.closed_at).toISOString() : null,
  }));
}

/** First slice and the total count (the page's server render). */
export async function loadInbox(
  userId: number,
  f: InboxFilters,
): Promise<{ rows: InboxRow[]; total: number }> {
  const [rows, count] = await Promise.all([
    loadInboxRows(userId, f, 0),
    queryRows<{ n: number }>(
      getDb(),
      sql`select count(*)::int as n from ${scoped(userId)} where ${where(f)}`,
    ),
  ]);
  return { rows, total: count[0]?.n ?? 0 };
}

export type SourceGroup = "ats" | "aggregators" | "feeds" | "misc";

export interface FilterOptions {
  countries: { value: string; n: number }[];
  sources: { value: string; n: number; group: SourceGroup }[];
  /** The user's profile domains, with their open offers. */
  domains: { value: string; n: number }[];
}

/** Filter options only change when the worker runs: computed at most every 10 minutes. */
const OPTIONS_TTL_MS = 10 * 60_000;

/** A promise cache with a TTL; a failed promise is not kept. */
function ttlCache<T>(ttl: number, max = 200) {
  const entries = new Map<string, { at: number; value: Promise<T> }>();
  return (key: string, compute: () => Promise<T>): Promise<T> => {
    const now = Date.now();
    const hit = entries.get(key);
    if (hit && now - hit.at <= ttl) return hit.value;
    const value = compute();
    entries.delete(key);
    entries.set(key, { at: now, value });
    if (entries.size > max) entries.delete(entries.keys().next().value!);
    value.catch(() => {
      if (entries.get(key)?.value === value) entries.delete(key);
    });
    return value;
  };
}

const globalOptions = ttlCache<
  Omit<FilterOptions, "domains" | "sources"> & {
    sources: { value: string; n: number }[];
  }
>(OPTIONS_TTL_MS, 1);
const domainCounts = ttlCache<Map<string, number>>(OPTIONS_TTL_MS, 50);

/**
 * Values for the Inbox filters (open jobs only), cached in memory: countries and sources are
 * global aggregations, domain counts are the user's (their scores).
 */
export async function loadFilterOptions(
  userId: number,
  profileDomains: string[],
  groupOf: (source: string) => SourceGroup,
): Promise<FilterOptions> {
  const [global, counts] = await Promise.all([
    globalOptions("all", computeGlobalOptions),
    domainCounts(String(userId), () => computeDomainCounts(userId)),
  ]);
  return {
    countries: global.countries,
    sources: global.sources.map((s) => ({ ...s, group: groupOf(s.value) })),
    domains: profileDomains.map((d) => ({ value: d, n: counts.get(d) ?? 0 })),
  };
}

async function computeGlobalOptions() {
  const db = getDb();
  const [countries, sources] = await Promise.all([
    queryRows<{ value: string; n: number }>(
      db,
      sql`select country as value, count(*)::int as n from jobs
          where closed_at is null and country is not null group by 1 order by 2 desc`,
    ),
    queryRows<{ value: string; n: number }>(
      db,
      sql`select source as value, count(*)::int as n from job_sources group by 1 order by 2 desc`,
    ),
  ]);
  return { countries, sources };
}

async function computeDomainCounts(userId: number): Promise<Map<string, number>> {
  const rows = await queryRows<{ value: string; n: number }>(
    getDb(),
    sql`select d as value, count(*)::int as n
        from job_scores sc, unnest(sc.domains) d
        where sc.user_id = ${userId} and sc.open group by 1`,
  );
  return new Map(rows.map((r) => [r.value, r.n]));
}

export const SUGGEST_FIELDS = ["city", "company"] as const;
export type SuggestField = (typeof SUGGEST_FIELDS)[number];

export interface Suggestion {
  value: string;
  n: number;
  /** Most frequent country of the value (cities: tells London, UK from London, Ontario). */
  country: string | null;
}

const suggestions = ttlCache<Suggestion[]>(OPTIONS_TTL_MS, 500);

/**
 * Autocomplete for the city and company filters: the most frequent values among open offers that
 * contain the typed text (trigram index), within the chosen countries if any.
 */
export function suggest(
  field: SuggestField,
  q: string,
  countries: string[],
): Promise<Suggestion[]> {
  const text = q.trim().slice(0, 80);
  const key = `${field}\n${text.toLowerCase()}\n${countries.join(",")}`;
  return suggestions(key, async () => {
    const col = field === "city" ? sql`city` : sql`company_name`;
    const cond: SQL[] = [sql`closed_at is null`, sql`${col} is not null`];
    if (text) cond.push(sql`${col} ilike ${`%${escapeLike(text)}%`}`);
    if (countries.length) cond.push(sql`country = any(${textArray(countries)})`);
    // Exact and prefix matches first, then by volume.
    const rank = text
      ? sql`case when lower(${col}) = lower(${text}) then 0
          when ${col} ilike ${`${escapeLike(text)}%`} then 1 else 2 end,`
      : sql``;
    return queryRows<Suggestion>(
      getDb(),
      sql`select ${col} as value, count(*)::int as n,
            mode() within group (order by country) as country
          from jobs where ${sql.join(cond, sql` and `)}
          group by 1 order by ${rank} 2 desc, 1 limit 12`,
    );
  });
}
