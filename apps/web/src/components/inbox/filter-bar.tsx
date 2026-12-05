"use client";

import { ChevronDown, Search, SlidersHorizontal, X } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Input } from "@/components/ui/input";
import { Kbd } from "@/components/ui/kbd";
import { Segmented } from "@/components/ui/segmented";
import { useFormat, useT } from "@/i18n/client";
import {
  activeFilterCount,
  applyView,
  clearFilters,
  currentView,
  DEFAULT_FILTERS,
  domainLabel,
  inboxHref,
  VIEWS,
  type InboxFilters,
  type ViewId,
} from "@/lib/filters";
import { cn, isTyping } from "@/lib/utils";
import { fieldId, FilterPanel, statusFilterLabel, type FilterOptions } from "./filter-panel";

export type { FilterOptions };

const OPEN_KEY = "jobradar:filters-open";
const OPEN_EVENT = "jobradar:filters-open";
const PANEL_ID = "inbox-filters";
const TOGGLE_ID = "inbox-filters-toggle";

// Whether the panel is unfolded: remembered per browser (in memory when storage is blocked),
// folded on the server render.
let openState: boolean | undefined;
function readOpen(): boolean {
  if (openState === undefined) {
    try {
      openState = localStorage.getItem(OPEN_KEY) === "1";
    } catch {
      openState = false;
    }
  }
  return openState;
}
function subscribeOpen(onChange: () => void) {
  window.addEventListener(OPEN_EVENT, onChange);
  return () => window.removeEventListener(OPEN_EVENT, onChange);
}
/** Unfolds or folds the panel; `focusField` moves into one of its fields once it is shown. */
function setPanelOpen(open: boolean, focusField?: string) {
  openState = open;
  try {
    localStorage.setItem(OPEN_KEY, open ? "1" : "0");
  } catch {
    // storage blocked: remembered until the page is reloaded
  }
  window.dispatchEvent(new Event(OPEN_EVENT));
  requestAnimationFrame(() => {
    const el = document.getElementById(focusField ? fieldId(focusField) : TOGGLE_ID);
    // A chip group's id is its heading: move to its first control.
    const target = el?.matches("input, button")
      ? el
      : el?.closest("div")?.parentElement?.querySelector<HTMLElement>("input, button");
    target?.focus();
  });
}

/**
 * Views, search and the filter panel. The panel unfolds under the bar (it pushes the list down,
 * nothing floats over it); folded, the active filters stay visible as chips. Every change
 * rewrites the URL (page reset to 1); `navigate` runs inside the Inbox's transition.
 */
export function FilterBar({
  filters,
  options,
  counts,
  dayThreshold,
  navigate,
}: {
  filters: InboxFilters;
  options: FilterOptions;
  counts: Partial<Record<ViewId, number>>;
  dayThreshold: number;
  navigate: (f: InboxFilters) => void;
}) {
  const t = useT();
  const format = useFormat();
  const search = useRef<HTMLInputElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const open = useSyncExternalStore(subscribeOpen, readOpen, () => false);

  // The filters as last chosen here, ahead of the URL: picks made while a navigation is in
  // flight build on each other. URLs this bar pushed are skipped; any other URL (back/forward,
  // the sort, a link) resets the draft.
  const [draft, setDraft] = useState(filters);
  const [pushed, setPushed] = useState<string[]>([]);
  const urlKey = inboxHref({ ...filters, page: 1 });
  const [seen, setSeen] = useState(urlKey);
  if (seen !== urlKey) {
    setSeen(urlKey);
    const i = pushed.indexOf(urlKey);
    if (i >= 0) setPushed(pushed.slice(i + 1));
    else {
      setPushed([]);
      setDraft(filters);
    }
  }
  const latest = useRef(draft);
  useEffect(() => {
    latest.current = draft;
  });

  const commit = (next: InboxFilters) => {
    clearTimeout(timer.current);
    const f = { ...next, page: 1 };
    setDraft(f);
    setPushed((p) => [...p, inboxHref(f)]);
    navigate(f);
  };
  const set = (patch: Partial<InboxFilters>) => commit({ ...draft, ...patch, q: draft.q.trim() });
  const typed = (q: string) => {
    setDraft((d) => ({ ...d, q }));
    clearTimeout(timer.current);
    timer.current = setTimeout(() => commit({ ...latest.current, q: q.trim() }), 450);
  };

  // `/` focuses the search, Shift+F opens or folds the filters (and moves into them).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target)) return;
      if (e.key === "/") {
        e.preventDefault();
        search.current?.focus();
        search.current?.select();
      } else if (e.key === "F" && e.shiftKey) {
        e.preventDefault();
        if (readOpen()) setPanelOpen(false);
        else setPanelOpen(true, "country");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const view = currentView(draft);
  const nFilters = activeFilterCount({ ...draft, q: "" });

  // Folded summary: one chip per filter, its values joined.
  const joined = (labels: string[]) =>
    labels.length > 2
      ? `${labels.slice(0, 2).join(", ")} ${t("filters.more", { count: labels.length - 2 })}`
      : labels.join(", ");
  const chips: { key: string; label: string; clear: Partial<InboxFilters> }[] = [];
  if (!view)
    chips.push({
      key: "status",
      label: `${statusFilterLabel(t, draft.status)}${draft.since !== "all" ? ` · ${t(`filters.sinceValue.${draft.since}`)}` : ""}`,
      clear: { status: DEFAULT_FILTERS.status, since: "all" },
    });
  if (draft.country.length)
    chips.push({
      key: "country",
      label: joined(draft.country.map(format.region)),
      clear: { country: [] },
    });
  if (draft.city.length)
    chips.push({ key: "city", label: joined(draft.city), clear: { city: [] } });
  if (draft.remote.length)
    chips.push({
      key: "remote",
      label: joined(draft.remote.map((r) => t(`filters.remote.${r}`))),
      clear: { remote: [] },
    });
  if (draft.domain.length)
    chips.push({
      key: "domain",
      label: joined(draft.domain.map(domainLabel)),
      clear: { domain: [] },
    });
  if (draft.newGrad.length)
    chips.push({
      key: "ng",
      label: joined(draft.newGrad.map((v) => t(`filters.ng.${v}`))),
      clear: { newGrad: [] },
    });
  if (draft.minScore)
    chips.push({
      key: "min",
      label: t("filters.scoreChip", { min: draft.minScore }),
      clear: { minScore: 0 },
    });
  if (draft.company.length)
    chips.push({ key: "company", label: joined(draft.company), clear: { company: [] } });
  if (draft.source.length)
    chips.push({ key: "source", label: joined(draft.source), clear: { source: [] } });
  if (draft.closed)
    chips.push({ key: "closed", label: t("filters.closedChip"), clear: { closed: false } });

  return (
    <div className="shrink-0 border-b">
      <div className="flex flex-wrap items-center gap-2 px-4 py-2.5 md:px-6">
        <Segmented
          label={t("filters.view")}
          value={view}
          options={VIEWS.map((v) => ({
            value: v.id,
            label: t(`views.${v.id}`),
            count: counts[v.id],
          }))}
          onChange={(id) => commit(applyView({ ...draft, q: draft.q.trim() }, id))}
          className="max-w-full overflow-x-auto"
        />

        <div className="relative min-w-44 flex-1 basis-56 md:max-w-md">
          <Search
            className="text-muted-foreground pointer-events-none absolute top-2 left-2.5 size-4"
            aria-hidden
          />
          <Input
            ref={search}
            type="search"
            value={draft.q}
            onChange={(e) => typed(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") set({});
              if (e.key === "Escape") (e.target as HTMLInputElement).blur();
            }}
            placeholder={t("filters.searchPlaceholder")}
            className="pr-8 pl-8"
            aria-label={t("filters.searchLabel")}
          />
          {!draft.q ? (
            <Kbd className="pointer-events-none absolute top-[7px] right-2 hidden md:inline-flex">
              /
            </Kbd>
          ) : null}
        </div>

        <button
          id={TOGGLE_ID}
          type="button"
          aria-expanded={open}
          aria-controls={PANEL_ID}
          title={t("filters.toggle")}
          onClick={() => setPanelOpen(!open)}
          className={cn(
            "inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-[13px] transition-colors duration-[var(--dur-fast)]",
            open ? "bg-raised border-input text-foreground" : "border-input hover:bg-secondary",
            !open && !nFilters && "text-muted-foreground hover:text-foreground",
          )}
        >
          <SlidersHorizontal className="size-3.5" aria-hidden />
          {t("filters.filters")}
          {nFilters ? <span className="text-primary tabular-nums">{nFilters}</span> : null}
          <ChevronDown
            className={cn(
              "text-muted-foreground size-3.5 transition-transform duration-[var(--dur-fast)]",
              open && "rotate-180",
            )}
            aria-hidden
          />
          <Kbd className="ml-0.5 hidden md:inline-flex">⇧F</Kbd>
        </button>
      </div>

      {!open && chips.length ? (
        <div className="-mt-1 flex flex-wrap items-center gap-1.5 px-4 pb-2.5 md:px-6">
          {chips.map((c) => (
            <span
              key={c.key}
              className="border-input inline-flex h-7 max-w-64 items-center rounded-full border text-xs"
            >
              <button
                type="button"
                onClick={() => setPanelOpen(true, c.key)}
                title={t("filters.editFilter")}
                className="hover:text-foreground min-w-0 truncate rounded-l-full py-1 pr-1 pl-2.5"
              >
                {c.label}
              </button>
              <button
                type="button"
                onClick={() => set(c.clear)}
                aria-label={`${t("filters.removeFilter")} : ${c.label}`}
                title={t("filters.removeFilter")}
                className="text-muted-foreground hover:text-foreground hover:bg-secondary mr-0.5 grid size-6 shrink-0 place-items-center rounded-full"
              >
                <X className="size-3.5" aria-hidden />
              </button>
            </span>
          ))}
          {chips.length > 1 ? (
            <button
              type="button"
              onClick={() => commit({ ...clearFilters(draft), status: "todo", since: "all" })}
              className="text-muted-foreground hover:text-foreground text-xs"
            >
              {t("filters.clearAll")}
            </button>
          ) : null}
        </div>
      ) : null}

      {open ? (
        <FilterPanel
          id={PANEL_ID}
          filters={draft}
          options={options}
          dayThreshold={dayThreshold}
          set={set}
          activeCount={nFilters}
          onClear={() => commit({ ...clearFilters(draft), q: draft.q.trim() })}
          onClose={() => setPanelOpen(false)}
        />
      ) : null}
    </div>
  );
}
