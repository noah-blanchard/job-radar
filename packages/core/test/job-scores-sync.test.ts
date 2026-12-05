import { queryRows, sql, users } from "@jobradar/db";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AnyDb } from "@jobradar/db";
import { testDb } from "./helpers";

/** Migration 0007: job_scores.open / first_seen_at follow the job through triggers. */
describe("job_scores copies of the job (triggers)", () => {
  let db: AnyDb;
  let close: () => Promise<void>;
  beforeEach(async () => {
    ({ db, close } = await testDb());
  });
  afterEach(async () => {
    await close();
  });

  const state = async () =>
    (
      await queryRows<{ open: boolean; first_seen_at: Date | string }>(
        db,
        sql`select open, first_seen_at from job_scores`,
      )
    )[0]!;

  it("fills on insert and follows closing, reopening and first_seen_at", async () => {
    const [u] = await db.insert(users).values({ email: "t@example.com" }).returning();
    const [job] = await queryRows<{ id: number }>(
      db,
      sql`insert into jobs (fingerprint, source, source_job_id, company_name, title, url, first_seen_at)
          values ('fp', 'greenhouse', '1', 'Acme', 'Dev', 'https://x', '2026-12-01T00:00:00Z')
          returning id`,
    );
    await db.execute(
      sql`insert into job_scores (user_id, job_id, score, score_breakdown)
          values (${u!.id}, ${job!.id}, 50, '{}'::jsonb)`,
    );
    let s = await state();
    expect(s.open).toBe(true);
    expect(new Date(s.first_seen_at).toISOString()).toBe("2026-12-01T00:00:00.000Z");

    await db.execute(sql`update jobs set closed_at = now() where id = ${job!.id}`);
    expect((await state()).open).toBe(false);

    await db.execute(
      sql`update jobs set closed_at = null, first_seen_at = '2026-12-03T00:00:00Z' where id = ${job!.id}`,
    );
    s = await state();
    expect(s.open).toBe(true);
    expect(new Date(s.first_seen_at).toISOString()).toBe("2026-12-03T00:00:00.000Z");
  });
});
