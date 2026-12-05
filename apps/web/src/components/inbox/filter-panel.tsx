"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { FilterOptions, SourceGroup, Suggestion } from "@/lib/jobs";
import { Segmented } from "@/components/ui/segmented";
import { TokenCombobox, type ComboOption } from "@/components/ui/token-combobox";
import { useFormat, useT } from "@/i18n/client";
import type { T } from "@/i18n/messages";
import {
  domainLabel,
  NEW_GRAD,
  REMOTES,
  SINCE,
  STATUS_FILTERS,
  type InboxFilters,
  type Since,
  type StatusFilter,
} from "@/lib/filters";
import { cn } from "@/lib/utils";

export type { FilterOptions };

const GROUP_ORDER: SourceGroup[] = ["ats", "aggregators", "feeds", "misc"];

const STATUS_DOT: Partial<Record<StatusFilter, string>> = {
  saved: "bg-st-saved",
  applied: "bg-st-applied",
  interview: "bg-st-interview",
  rejected: "bg-st-rejected",
  ignored: "bg-st-ignored",
};

export const statusFilterLabel = (t: T, s: StatusFilter): string =>
  s === "todo" || s === "active" || s === "all"
    ? t(`filters.statusChip.${s}`)
    : capitalize(t(`status.${s}`));

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Field ids, so a summary chip can open the panel on its field. */
export const fieldId = (key: string) => `inbox-filter-${key}`;

/**
 * Every Inbox filter, laid out as a four-column record under the search bar (not a floating
 * layer): Place, Fit, Origin, Tracking. Each change applies at once (`set`).
 */
export function FilterPanel({
  id,
  filters,
  options,
  dayThreshold,
  set,
  onClear,
  onClose,
  activeCount,
}: {
  id: string;
  filters: InboxFilters;
  options: FilterOptions;
  dayThreshold: number;
  set: (patch: Partial<InboxFilters>) => void;
  onClear: () => void;
  onClose: () => void;
  activeCount: number;
}) {
  const t = useT();
  const format = useFormat();

  const countries: ComboOption[] = options.countries.map((c) => ({
    value: c.value,
    label: format.region(c.value),
    keywords: c.value,
    n: c.n,
  }));
  const sources: ComboOption[] = [...options.sources]
    .sort((a, b) => GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group) || b.n - a.n)
    .map((s) => ({ value: s.value, label: s.value, n: s.n, group: s.group }));

  // The country list, not its array identity, is what the suggestions depend on.
  const countryKey = filters.country.join(",");
  const suggest = useCallback(
    async (field: "city" | "company", q: string, signal: AbortSignal) => {
      const qs = new URLSearchParams({ field, q });
      for (const c of countryKey.split(",").filter(Boolean)) qs.append("country", c);
      const r = await fetch(`/api/inbox/suggest?${qs}`, { signal });
      if (!r.ok) return [];
      const rows = (await r.json()) as Suggestion[];
      return rows.map<ComboOption>((s) => ({
        value: s.value,
        label: s.value,
        n: s.n,
        hint: field === "city" && s.country ? format.region(s.country) : undefined,
      }));
    },
    [countryKey, format],
  );
  const loadCities = useCallback(
    (q: string, signal: AbortSignal) => suggest("city", q, signal),
    [suggest],
  );
  const loadCompanies = useCallback(
    (q: string, signal: AbortSignal) => suggest("company", q, signal),
    [suggest],
  );

  return (
    <section
      id={id}
      aria-label={t("filters.panel")}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.defaultPrevented) {
          e.preventDefault();
          onClose();
        }
      }}
      className="border-border-soft animate-in fade-in-0 slide-in-from-top-1 border-t duration-150"
    >
      <div className="bg-border-soft grid gap-px md:grid-cols-2 xl:grid-cols-[1fr_1.45fr_1fr_1fr]">
        <Column title={t("filters.group.place")}>
          <Field label={t("filters.country")} htmlFor={fieldId("country")}>
            <TokenCombobox
              id={fieldId("country")}
              label={t("filters.country")}
              values={filters.country}
              onChange={(country) => set({ country })}
              options={countries}
              labelOf={format.region}
              placeholder={t("filters.countryPlaceholder")}
            />
          </Field>
          <Field label={t("filters.city")} htmlFor={fieldId("city")}>
            <TokenCombobox
              id={fieldId("city")}
              label={t("filters.city")}
              values={filters.city}
              onChange={(city) => set({ city })}
              load={loadCities}
              allowFree
              placeholder={t("filters.cityPlaceholder")}
            />
          </Field>
          <Field label={t("filters.workMode")} id={fieldId("remote")}>
            <ToggleChips
              label={t("filters.workMode")}
              labelledBy={fieldId("remote")}
              values={filters.remote}
              onChange={(remote) => set({ remote })}
              options={REMOTES.map((v) => ({
                value: v,
                label: v === "unknown" ? t("filters.unknown") : t(`filters.remote.${v}`),
              }))}
            />
          </Field>
        </Column>

        <Column title={t("filters.group.fit")}>
          <Field label={t("filters.domain")} id={fieldId("domain")}>
            {options.domains.length ? (
              <ToggleChips
                label={t("filters.domain")}
                labelledBy={fieldId("domain")}
                values={filters.domain}
                onChange={(domain) => set({ domain })}
                options={options.domains.map((d) => ({
                  value: d.value,
                  label: domainLabel(d.value),
                  n: d.n,
                  title: d.value,
                }))}
              />
            ) : (
              <p className="text-muted-foreground text-xs">{t("filters.noDomains")}</p>
            )}
          </Field>
          <Field label={t("filters.newGrad")} id={fieldId("ng")}>
            <ToggleChips
              label={t("filters.newGrad")}
              labelledBy={fieldId("ng")}
              values={filters.newGrad}
              onChange={(newGrad) => set({ newGrad })}
              options={NEW_GRAD.map((v) => ({ value: v, label: t(`filters.${v}`) }))}
            />
          </Field>
          <ScoreRange
            value={filters.minScore}
            dayThreshold={dayThreshold}
            onCommit={(minScore) => set({ minScore })}
          />
        </Column>

        <Column title={t("filters.group.origin")}>
          <Field label={t("filters.company")} htmlFor={fieldId("company")}>
            <TokenCombobox
              id={fieldId("company")}
              label={t("filters.company")}
              values={filters.company}
              onChange={(company) => set({ company })}
              load={loadCompanies}
              allowFree
              placeholder={t("filters.companyPlaceholder")}
            />
          </Field>
          <Field label={t("filters.source")} htmlFor={fieldId("source")}>
            <TokenCombobox
              id={fieldId("source")}
              label={t("filters.source")}
              values={filters.source}
              onChange={(source) => set({ source })}
              options={sources}
              groupLabel={(g) => t(`filters.sourceGroup.${g as SourceGroup}`)}
              placeholder={t("filters.sourcePlaceholder")}
            />
          </Field>
          <Field label={t("filters.since")} id={fieldId("since")}>
            <Segmented
              size="sm"
              label={t("filters.since")}
              value={filters.since}
              onChange={(since: Since) => set({ since })}
              options={(Object.keys(SINCE) as Since[]).map((s) => ({
                value: s,
                label: t(`filters.sinceValue.${s}`),
              }))}
              className="max-w-full overflow-x-auto"
            />
          </Field>
        </Column>

        <Column title={t("filters.group.tracking")}>
          <Field label={t("filters.status")} id={fieldId("status")}>
            <ToggleChips
              single
              label={t("filters.status")}
              labelledBy={fieldId("status")}
              values={[filters.status]}
              onChange={([status]) => status && set({ status })}
              options={STATUS_FILTERS.map((s) => ({
                value: s,
                label: statusFilterLabel(t, s),
                dot: STATUS_DOT[s],
              }))}
            />
          </Field>
          <label className="flex w-fit cursor-pointer items-center gap-2 text-[13px]">
            <input
              id={fieldId("closed")}
              type="checkbox"
              checked={filters.closed}
              onChange={(e) => set({ closed: e.target.checked })}
              className="size-3.5 accent-[var(--primary)]"
            />
            {t("filters.includeClosed")}
          </label>
        </Column>
      </div>

      <div className="border-border-soft flex h-11 items-center gap-3 border-t px-4 text-xs md:px-6">
        <span className="text-muted-foreground tabular-nums">
          {activeCount ? t("filters.active", { count: activeCount }) : t("filters.none")}
        </span>
        <span className="flex-1" />
        {activeCount ? (
          <button
            type="button"
            onClick={onClear}
            className="text-muted-foreground hover:text-foreground hover:bg-secondary h-7 rounded-md px-2.5"
          >
            {t("filters.clearAll")}
          </button>
        ) : null}
        <button
          type="button"
          onClick={onClose}
          className="border-input hover:bg-secondary inline-flex h-7 items-center gap-2 rounded-md border px-2.5"
        >
          {t("filters.close")}
          <kbd className="text-muted-foreground font-sans text-[11px]">Esc</kbd>
        </button>
      </div>
    </section>
  );
}

function Column({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="bg-background flex min-w-0 flex-col gap-4 px-4 pt-3.5 pb-5 md:px-6">
      <h3 className="text-muted-foreground text-[11px] leading-4 font-medium tracking-[0.06em] uppercase">
        {title}
      </h3>
      {children}
    </div>
  );
}

/** A labelled field: a <label> for one input, a group heading (`id`) for chips. */
function Field({
  label,
  htmlFor,
  id,
  aside,
  children,
}: {
  label: string;
  htmlFor?: string;
  id?: string;
  aside?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-2">
        {htmlFor ? (
          <label htmlFor={htmlFor} className="text-muted-foreground text-xs">
            {label}
          </label>
        ) : (
          <span id={id} className="text-muted-foreground text-xs">
            {label}
          </span>
        )}
        {aside}
      </div>
      {children}
    </div>
  );
}

interface ChipOption<V extends string> {
  value: V;
  label: string;
  n?: number;
  title?: string;
  /** A status colour class for a 6px dot (status values only). */
  dot?: string;
}

/**
 * Toggle chips: every value visible, any number pressed (or exactly one with `single`).
 * Pressed chips take the raised ground and an accent border, like the chosen ink.
 */
function ToggleChips<V extends string>({
  labelledBy,
  values,
  onChange,
  options,
  single,
}: {
  /** Visible name of the group (screen readers use `labelledBy`). */
  label: string;
  labelledBy: string;
  values: V[];
  onChange: (values: V[]) => void;
  options: ChipOption<V>[];
  single?: boolean;
}) {
  const format = useFormat();
  return (
    <div role="group" aria-labelledby={labelledBy} className="flex flex-wrap gap-1.5">
      {options.map((o) => {
        const on = values.includes(o.value);
        return (
          <button
            key={o.value}
            type="button"
            aria-pressed={on}
            title={o.title}
            onClick={() =>
              onChange(
                single
                  ? [o.value]
                  : on
                    ? values.filter((v) => v !== o.value)
                    : [...values, o.value],
              )
            }
            className={cn(
              "inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-xs whitespace-nowrap",
              "transition-colors duration-[var(--dur-fast)]",
              on
                ? "bg-raised text-foreground border-primary/60"
                : "border-input text-muted-foreground hover:bg-secondary hover:text-foreground",
            )}
          >
            {o.dot ? <span className={cn("size-1.5 rounded-full", o.dot)} aria-hidden /> : null}
            {o.label}
            {o.n !== undefined ? (
              <span className={cn("tabular-nums", on ? "text-primary" : "text-muted-foreground")}>
                {format.number(o.n)}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

/**
 * Minimum score on the ledger's own 100-point scale: the kept range (score ≥ value) is drawn in
 * the ledger ramp, the threshold is an accent needle. Commits after a short pause.
 */
function ScoreRange({
  value,
  dayThreshold,
  onCommit,
}: {
  value: number;
  dayThreshold: number;
  onCommit: (v: number) => void;
}) {
  const t = useT();
  const [local, setLocal] = useState(value);
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    setSeen(value);
    setLocal(value);
  }
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const change = (v: number) => {
    setLocal(v);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => onCommit(v), 280);
  };

  return (
    <Field
      label={t("filters.minScore")}
      htmlFor={fieldId("min")}
      aside={
        <span
          className={cn(
            "text-xs tabular-nums",
            local ? "text-foreground" : "text-muted-foreground",
          )}
        >
          {local ? t("filters.atLeast", { min: local }) : t("filters.noMin")}
        </span>
      }
    >
      <input
        id={fieldId("min")}
        type="range"
        min={0}
        max={100}
        step={5}
        value={local}
        onChange={(e) => change(Number(e.target.value))}
        className="score-range"
        data-empty={local === 0 ? "" : undefined}
        style={{ "--v": `${local}%` } as React.CSSProperties}
      />
      <div className="text-muted-foreground flex items-center justify-between text-[11px] tabular-nums">
        <span>0</span>
        <span>50</span>
        <span>100</span>
      </div>
      {dayThreshold > 0 && local !== dayThreshold ? (
        <button
          type="button"
          onClick={() => change(dayThreshold)}
          className="text-muted-foreground hover:text-foreground w-fit text-xs underline-offset-2 hover:underline"
        >
          {t("filters.dayThreshold", { min: dayThreshold })}
        </button>
      ) : null}
    </Field>
  );
}
