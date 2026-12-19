import {
  candidateKey,
  findConfigDir,
  loadPanelCandidates,
  PANEL_SAMPLERS,
  pickPanelBatch,
  PoliteHttpClient,
  probeCandidate,
  registerCompany,
  type PanelCandidate,
} from "@jobradar/core";
import { kvGet, kvSet } from "@jobradar/db";
import type { Runtime } from "./runtime";

/** kv key: candidate key -> ISO date of its last probe. */
const STATE_KEY = "panel_probed";
/** Candidates probed at the same time (each one hits every ATS with 2-3 slugs). */
const PARALLEL = 6;

export interface PanelRunResult {
  candidates: number;
  probed: number;
  verified: number;
  created: number;
  remaining: number;
  ms: number;
}

/**
 * Employer panel: probes a batch of candidate names (config/panel/*.txt) on every ATS sampler,
 * registers each verified board as a discovered company (swept at the next ATS run). Runs on the
 * server, where per-company hosts (Personio, Recruitee, Teamtailor, Breezy, Pinpoint) answer.
 */
export async function runPanel(
  rt: Runtime,
  opts: { batch?: number; ats?: readonly string[]; dryRun?: boolean } = {},
): Promise<PanelRunResult> {
  const t0 = Date.now();
  const batchSize = opts.batch ?? rt.env.PANEL_BATCH;
  const candidates = loadPanelCandidates(findConfigDir());
  const probed = { ...((await kvGet<Record<string, string>>(rt.db, STATE_KEY)) ?? {}) };
  const batch = pickPanelBatch(candidates, probed, batchSize, rt.env.PANEL_REPROBE_DAYS);
  // Workable answers 429 after a few probes; its companies come through workable_search anyway.
  const ats = opts.ats ?? Object.keys(PANEL_SAMPLERS).filter((a) => a !== "workable");
  const http = new PoliteHttpClient(rt.http);
  const result: PanelRunResult = {
    candidates: candidates.length,
    probed: 0,
    verified: 0,
    created: 0,
    remaining: 0,
    ms: 0,
  };

  const queue = [...batch];
  const worker = async () => {
    for (let c: PanelCandidate | undefined; (c = queue.shift());) {
      const { hits } = await probeCandidate(http, c, ats);
      result.probed++;
      const best = hits[0];
      if (best) {
        result.verified++;
        if (opts.dryRun) {
          rt.log.info({ ...best }, "panel: verified board (dry run)");
        } else {
          const r = await registerCompany(rt.db, {
            name: c.name,
            ats: best.ats,
            atsKey: best.atsKey,
            origin: "discovered",
            priority: best.priority,
          });
          if (r.created || r.updated) {
            result.created++;
            rt.log.info(
              { candidate: c.name, ats: best.ats, atsKey: best.atsKey, jobs: best.jobs },
              "panel: company added",
            );
          }
        }
      }
      probed[candidateKey(c)] = new Date().toISOString();
      // Saved as it goes: a restart mid-run does not probe the same names again.
      if (!opts.dryRun && result.probed % 25 === 0) await kvSet(rt.db, STATE_KEY, probed);
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  if (!opts.dryRun) await kvSet(rt.db, STATE_KEY, probed);
  result.remaining = pickPanelBatch(
    candidates,
    probed,
    Number.MAX_SAFE_INTEGER,
    rt.env.PANEL_REPROBE_DAYS,
  ).length;
  result.ms = Date.now() - t0;
  return result;
}
