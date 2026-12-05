import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import * as schema from "@jobradar/db/schema";
import type { AnyDb } from "@jobradar/db";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { pino } from "pino";
import { loadProfile } from "../src/config";
import type { Company, FetchCtx, RawJob } from "../src/connectors/types";
import { parseEnv, type Env } from "../src/env";
import type { HttpClient, HttpRequestOptions, HttpResponse } from "../src/http/types";

export const silentLog = pino({ level: "silent" });

export const CONFIG_DIR = fileURLToPath(new URL("../../../config", import.meta.url));
/**
 * Frozen copy of the profile the scoring tests were written against (fixtures/profile/), so
 * editing the real config/profile.yaml never breaks them. score.test.ts still checks that the
 * real file loads.
 */
export const PROFILE_FIXTURE_DIR = fileURLToPath(new URL("./fixtures/profile", import.meta.url));
export const profile = loadProfile(PROFILE_FIXTURE_DIR);

/** Env with fake keys (tests never hit the network). */
export function testEnv(over: Record<string, string> = {}): Env {
  return parseEnv({
    ADZUNA_APP_ID: "test-id",
    ADZUNA_APP_KEY: "test-key",
    JOOBLE_KEY: "test-jooble",
    RAPIDAPI_KEY: "test-rapid",
    FINDWORK_KEY: "test-findwork",
    ...over,
  });
}

export function textFixture(path: string): string {
  return readFileSync(fileURLToPath(new URL(`./fixtures/${path}`, import.meta.url)), "utf8");
}

export function fixture<T = unknown>(path: string): T {
  return JSON.parse(
    readFileSync(fileURLToPath(new URL(`./fixtures/${path}`, import.meta.url)), "utf8"),
  ) as T;
}

export interface FakeCall {
  url: string;
  opts: HttpRequestOptions;
}

/** HttpClient answering from a routing function; never touches the network. */
export function fakeHttp(route: (url: string, opts: HttpRequestOptions) => unknown | "304") {
  const calls: FakeCall[] = [];
  const client: HttpClient = {
    async json<T>(url: string, opts: HttpRequestOptions = {}): Promise<HttpResponse<T>> {
      calls.push({ url, opts });
      const data = route(url, opts);
      if (data === "304") return { status: 304, notModified: true, headers: {} };
      if (data === undefined) throw new Error(`unexpected request ${url}`);
      return { status: 200, notModified: false, headers: {}, data: data as T };
    },
    async text(url, opts = {}) {
      return this.json<string>(url, opts);
    },
  };
  return { client, calls };
}

export function makeCtx(
  http: HttpClient,
  over: Partial<FetchCtx> = {},
): FetchCtx & { unchanged: boolean } {
  const ctx = {
    http,
    quota: { remaining: async () => Infinity, take: async () => true },
    log: silentLog,
    since: undefined,
    signal: new AbortController().signal,
    knownIds: new Set<string>(),
    wantDetails: () => true,
    env: testEnv(),
    profile,
    unchanged: false,
    markUnchanged() {
      ctx.unchanged = true;
    },
    ...over,
  };
  return ctx;
}

export async function collect(it: AsyncIterable<RawJob>): Promise<RawJob[]> {
  const out: RawJob[] = [];
  for await (const j of it) out.push(j);
  return out;
}

export function company(over: Partial<Company> = {}): Company {
  return {
    id: 1,
    name: "Acme",
    ats: null,
    atsKey: "acme",
    careersUrl: null,
    priority: "normal",
    ...over,
  };
}

const MIGRATIONS = fileURLToPath(new URL("../../db/migrations", import.meta.url));

/** In-process Postgres (PGlite) with all migrations applied. */
export async function testDb(): Promise<{ db: AnyDb; close: () => Promise<void> }> {
  // pg_trgm: Inbox trigram indexes (migration 0006).
  const client = new PGlite({ extensions: { pg_trgm } });
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: MIGRATIONS });
  return { db: db as unknown as AnyDb, close: () => client.close() };
}
