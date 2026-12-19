import { createServer } from "node:http";
import { ensureOwner, loadCompanySeed, syncCompanySeed } from "@jobradar/core";
import { kvGet, kvSet, sql } from "@jobradar/db";
import { Cron } from "croner";

import { createAlerts } from "./alerts";
import { createHealthHandler } from "./health";
import { runPanel } from "./panel";
import { processRequests } from "./requests";
import { ensureProfileScores, refreshExpiredFreshness } from "./scoring";
import { createRuntime } from "./runtime";
import { runSweep, type Schedule } from "./sweep";

const rt = createRuntime("worker");
const { env, log, db } = rt;
const TZ = env.TZ;
/** Random start delay per source, to spread load. */
const JITTER_MS: Record<Schedule, number> = {
  ats: 10 * 60_000,
  aggregators: 2 * 60_000,
  feeds: 5 * 60_000,
};

const alerts = createAlerts(rt);
const startedAt = new Date();
let lastTick: Date | undefined;

async function heartbeat(): Promise<void> {
  const now = new Date();
  await kvSet(db, "worker_last_tick", now.toISOString());
  lastTick = now;
  log.debug({ at: now.toISOString() }, "heartbeat");
  // Dashboard requests ("lancer maintenant", priority changes), picked up within a minute.
  await processRequests(rt, alerts);
  // A profile saved in the dashboard (or a new account): rescore that user within a minute.
  // Not awaited: a full rescore takes about a minute per user and must not delay the tick.
  void ensureProfileScores(rt).catch((err: unknown) => log.error({ err }, "rescore failed"));
}

function sweep(schedule: Schedule) {
  return async (): Promise<void> => {
    const t0 = Date.now();
    // A profile edited since its scores were computed? Full rescore of that user first.
    await ensureProfileScores(rt);
    const { runs, deferred } = await runSweep(rt, {
      schedules: [schedule],
      maxJitterMs: JITTER_MS[schedule],
      deadline: schedule === "ats" ? t0 + env.ATS_SWEEP_MAX_MINUTES * 60_000 : undefined,
      // Instant alerts right after each run that found new jobs (ATS sweeps last hours).
      onRun: (r) => {
        if (r.nbNew > 0) void alerts.instant();
      },
    });
    log.info(
      {
        schedule,
        runs: runs.length,
        errors: runs.filter((r) => r.status === "error").length,
        fetched: runs.reduce((a, r) => a + r.fetched, 0),
        nbNew: runs.reduce((a, r) => a + r.nbNew, 0),
        discovered: runs.reduce((a, r) => a + r.discovered, 0),
        deferred,
        ms: Date.now() - t0,
      },
      "sweep done",
    );
    await refreshExpiredFreshness(rt);
  };
}

const guard = (name: string, fn: () => Promise<void>) => () =>
  fn().catch((err: unknown) => log.error({ err, job: name }, "scheduled job failed"));

const jobs: Cron[] = [
  new Cron(
    "* * * * *",
    { name: "heartbeat", timezone: TZ, protect: true },
    guard("heartbeat", heartbeat),
  ),
  new Cron(env.ATS_CRON, { name: "ats", timezone: TZ, protect: true }, guard("ats", sweep("ats"))),
  new Cron(
    env.AGGREGATORS_CRON,
    { name: "aggregators", timezone: TZ, protect: true },
    guard("aggregators", sweep("aggregators")),
  ),
  new Cron(
    env.DIGEST_CRON,
    { name: "digest", timezone: TZ, protect: true },
    guard("digest", async () => {
      await alerts.digest();
    }),
  ),
  // Health checks, plus retries of instant alerts / today digest that failed on a channel.
  new Cron(
    "*/15 * * * *",
    { name: "alerts", timezone: TZ, protect: true },
    guard("alerts", async () => {
      await alerts.health();
      await alerts.instant();
      await alerts.catchUpDigest();
    }),
  ),
  new Cron(
    env.FEEDS_CRON,
    { name: "feeds", timezone: TZ, protect: true },
    guard("feeds", sweep("feeds")),
  ),
  // Employer panel: a batch of candidate names probed on every ATS, verified boards added.
  new Cron(
    env.PANEL_CRON,
    { name: "panel", timezone: TZ, protect: true },
    guard("panel", async () => {
      if (env.PANEL_BATCH <= 0) return;
      log.info(await runPanel(rt), "panel done");
    }),
  ),
];

const server = createServer(
  createHealthHandler({
    startedAt,
    getLastTick: () => lastTick,
    pingDb: async () => {
      await db.execute(sql`select 1`);
    },
    getFailingSources: async () => {
      const rows = await db.execute<{ source: string }>(sql`
        select source from (
          select distinct on (source) source, status
          from source_runs
          order by source, started_at desc
        ) latest
        where status = 'error'
        order by source`);
      return rows.map((r) => r.source);
    },
  }),
);

async function start(): Promise<void> {
  const owner = await ensureOwner(db, env);
  if (owner.changed.length > 0) log.info(owner, "owner account bootstrapped");
  await rt.reloadProfiles();
  const seeded = await syncCompanySeed(db, loadCompanySeed());
  log.info(seeded, "company seed synced");
  // Heartbeat of the previous process, read before ours overwrites it (worker silence alert).
  const previous = await kvGet<string>(db, "worker_last_tick");
  const previousTick = previous ? new Date(previous) : undefined;
  // Not awaited: a full rescore (~1 min on 100k jobs) must not delay the health endpoint.
  void ensureProfileScores(rt).catch((err: unknown) =>
    log.error({ err }, "startup profile rescore failed"),
  );
  await heartbeat();
  void alerts.health(previousTick);
  void alerts.catchUpDigest();
  server.listen(env.WORKER_HEALTH_PORT, () => {
    log.info(
      {
        port: env.WORKER_HEALTH_PORT,
        tz: TZ,
        jobs: jobs.map((j) => ({ name: j.name, next: j.nextRun()?.toISOString() })),
        enabled: rt.sources.filter((s) => s.enabled).map((s) => s.id),
        alertChannels: alerts.channels,
      },
      "worker started",
    );
  });
}

start().catch((err: unknown) => {
  log.fatal({ err }, "worker failed to start");
  process.exit(1);
});

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  log.info({ signal }, "shutting down");
  for (const j of jobs) j.stop();
  server.close();
  await rt.close();
  process.exit(0);
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("unhandledRejection", (err) => log.error({ err }, "unhandled rejection"));
