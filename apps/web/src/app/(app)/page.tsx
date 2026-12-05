import { loadSourcesConfig } from "@jobradar/core/config";
import type { Metadata } from "next";
import { getT } from "@/i18n/server";
import { Inbox } from "@/components/inbox/inbox";
import { TodayStrip } from "@/components/inbox/today-strip";
import { currentUser } from "@/lib/auth";
import { DEFAULT_FILTERS, inboxHref, parseFilters } from "@/lib/filters";
import { loadFilterOptions, loadInbox, type SourceGroup } from "@/lib/jobs";
import { profileDomains } from "@/lib/profile";
import { loadToday } from "@/lib/today";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())("nav.triage") };
}
export const dynamic = "force-dynamic";

export default async function InboxPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const filters = parseFilters(sp);
  const job = Number(Array.isArray(sp.job) ? sp.job[0] : sp.job);
  const user = await currentUser();
  const [{ rows, total }, options, today] = await Promise.all([
    loadInbox(user.id, filters),
    profileDomains(user.id).then((domains) => loadFilterOptions(user.id, domains, sourceGroups())),
    loadToday(),
  ]);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <TodayStrip
        today={today}
        triageHref={inboxHref({ ...DEFAULT_FILTERS, minScore: today.minScore })}
      />
      <Inbox
        rows={rows}
        total={total}
        filters={filters}
        options={options}
        counts={{}}
        minScore={today.minScore}
        initialJob={Number.isSafeInteger(job) && job > 0 ? job : null}
      />
    </div>
  );
}

/** Source -> its schedule in sources.yaml (the source filter's groups). */
function sourceGroups(): (source: string) => SourceGroup {
  let schedules = new Map<string, string>();
  try {
    schedules = new Map(loadSourcesConfig().map((s) => [s.id, s.schedule]));
  } catch {
    // sources.yaml unreadable: /sources shows it, the filter lists the sources ungrouped.
  }
  return (source) => {
    const g = schedules.get(source);
    return g === "ats" || g === "aggregators" || g === "feeds" ? g : "misc";
  };
}
