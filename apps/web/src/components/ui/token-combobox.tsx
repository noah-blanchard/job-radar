"use client";

import { Check, X } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useFormat, useT } from "@/i18n/client";
import { fold } from "@/lib/filters";
import { cn } from "@/lib/utils";

export interface ComboOption {
  value: string;
  label: string;
  /** Searched too: an ISO code, a raw key. */
  keywords?: string;
  /** Metadata shown after the label (a country for a city). */
  hint?: string;
  n?: number;
  group?: string;
}

const MAX_SHOWN = 60;

/**
 * Multi-value field with autocomplete: chosen values are tokens inside the field, typing filters
 * a listbox under it (WAI-ARIA combobox). Options are a static list (filtered here) or loaded
 * per keystroke (`load`). With `allowFree`, the typed text itself can be added as a value.
 */
export function TokenCombobox({
  id,
  label,
  values,
  onChange,
  options,
  load,
  labelOf,
  allowFree,
  placeholder,
  groupLabel,
}: {
  id?: string;
  label: string;
  values: string[];
  onChange: (values: string[]) => void;
  options?: ComboOption[];
  load?: (q: string, signal: AbortSignal) => Promise<ComboOption[]>;
  labelOf?: (value: string) => string;
  allowFree?: boolean;
  placeholder?: string;
  groupLabel?: (group: string) => string;
}) {
  const t = useT();
  const format = useFormat();
  const auto = useId();
  const inputId = id ?? `${auto}-input`;
  const listId = `${auto}-list`;
  const input = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [loaded, setLoaded] = useState<{ q: string; items: ComboOption[] } | null>(null);
  const [loading, setLoading] = useState(false);

  // Async options: debounced, the stale request is cancelled.
  useEffect(() => {
    if (!load || !open) return;
    const ctrl = new AbortController();
    const q = query.trim();
    const timer = setTimeout(
      () => {
        setLoading(true);
        load(q, ctrl.signal)
          .then((items) => {
            if (!ctrl.signal.aborted) setLoaded({ q, items });
          })
          .catch(() => {})
          .finally(() => !ctrl.signal.aborted && setLoading(false));
      },
      q ? 160 : 0,
    );
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [load, open, query]);

  const items = useMemo(() => {
    const q = fold(query.trim());
    let list: ComboOption[];
    if (load) list = loaded?.items ?? [];
    else
      list = (options ?? []).filter(
        (o) => !q || fold(`${o.label} ${o.keywords ?? ""} ${o.value}`).includes(q),
      );
    list = list.slice(0, MAX_SHOWN);
    const typed = query.trim();
    // The typed text as a value of its own ("contains"), unless an option already is exactly it.
    if (allowFree && typed && !list.some((o) => fold(o.value) === fold(typed)))
      list = [
        { value: typed, label: t("filters.contains", { text: typed }), hint: "free" },
        ...list,
      ];
    return list;
  }, [options, load, loaded, query, allowFree, t]);

  const activeIndex = Math.min(active, Math.max(0, items.length - 1));
  const display = (v: string) => labelOf?.(v) ?? options?.find((o) => o.value === v)?.label ?? v;

  // The list folds after each pick so it never hides the next field; typing, a click or
  // an arrow key opens it again.
  const toggle = (value: string) => {
    onChange(values.includes(value) ? values.filter((v) => v !== value) : [...values, value]);
    setQuery("");
    setActive(0);
    setOpen(false);
  };

  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>(`[data-index="${activeIndex}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, open]);

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) return setOpen(true);
      const step = e.key === "ArrowDown" ? 1 : -1;
      setActive((activeIndex + step + items.length) % Math.max(1, items.length));
    } else if (e.key === "Enter") {
      if (!open || !items[activeIndex]) return;
      e.preventDefault();
      toggle(items[activeIndex].value);
    } else if (e.key === "Escape") {
      if (open) {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
      } else if (query) {
        e.preventDefault();
        e.stopPropagation();
        setQuery("");
      }
    } else if (e.key === "Backspace" && !query && values.length) {
      onChange(values.slice(0, -1));
    }
  };

  const showList = open && (items.length > 0 || loading || query.trim() !== "");

  return (
    <div className="relative">
      <div
        onMouseDown={(e) => {
          // A click anywhere in the field (between tokens) focuses the input.
          if (e.target === e.currentTarget) {
            e.preventDefault();
            input.current?.focus();
          }
        }}
        className={cn(
          "border-input bg-field flex min-h-8 w-full cursor-text flex-wrap items-center gap-1 rounded-md border px-1 py-[3px]",
          "hover:border-input-hover transition-[border-color,background-color] duration-[var(--dur-fast)]",
          "focus-within:border-primary/70 focus-within:bg-background",
        )}
      >
        {values.map((v) => (
          <span
            key={v}
            className="bg-secondary text-foreground inline-flex h-6 max-w-full items-center gap-0.5 rounded-sm pr-0.5 pl-1.5 text-xs"
          >
            <span className="truncate">{display(v)}</span>
            <button
              type="button"
              tabIndex={-1}
              onClick={() => onChange(values.filter((x) => x !== v))}
              aria-label={t("filters.removeValue", { value: display(v) })}
              className="text-muted-foreground hover:text-foreground hover:bg-secondary-hover grid size-5 place-items-center rounded-sm"
            >
              <X className="size-3" aria-hidden />
            </button>
          </span>
        ))}
        <input
          ref={input}
          id={inputId}
          role="combobox"
          aria-label={label}
          aria-expanded={showList}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={
            showList && items[activeIndex] ? `${listId}-${activeIndex}` : undefined
          }
          autoComplete="off"
          spellCheck={false}
          value={query}
          placeholder={values.length ? "" : placeholder}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onClick={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onKeyDown={onKeyDown}
          className="placeholder:text-muted-foreground h-6 min-w-12 flex-1 bg-transparent px-1.5 text-[13px] outline-none"
        />
      </div>

      {showList ? (
        <ul
          ref={listRef}
          id={listId}
          role="listbox"
          aria-label={label}
          aria-multiselectable
          // Keep the focus in the input while picking.
          onMouseDown={(e) => e.preventDefault()}
          className="bg-surface border-input absolute top-full right-0 left-0 z-40 mt-1 max-h-72 overflow-y-auto rounded-lg border py-1"
        >
          {items.length === 0 ? (
            <li className="text-muted-foreground px-2.5 py-1.5 text-[13px]">
              {loading ? t("filters.searching") : t("filters.noResults")}
            </li>
          ) : null}
          {items.map((o, i) => {
            const selected = values.includes(o.value);
            const head =
              o.group !== undefined && o.group !== items[i - 1]?.group ? o.group : undefined;
            return (
              <li key={`${o.hint === "free" ? "free:" : ""}${o.value}`} role="presentation">
                {head !== undefined ? (
                  <div
                    role="presentation"
                    className="text-muted-foreground px-2.5 pt-2 pb-1 text-[11px] font-medium tracking-[0.06em] uppercase"
                  >
                    {groupLabel?.(head) ?? head}
                  </div>
                ) : null}
                <div
                  id={`${listId}-${i}`}
                  data-index={i}
                  role="option"
                  aria-selected={selected}
                  title={o.hint === "free" ? t("filters.containsHint") : undefined}
                  onMouseMove={() => i !== activeIndex && setActive(i)}
                  onClick={() => toggle(o.value)}
                  className={cn(
                    "flex h-8 cursor-default items-center gap-2 px-2.5 text-[13px]",
                    i === activeIndex && "bg-raised",
                  )}
                >
                  <Check
                    className={cn("text-primary size-3.5 shrink-0", !selected && "invisible")}
                    aria-hidden
                  />
                  <span className="min-w-0 flex-1 truncate">{o.label}</span>
                  {o.hint && o.hint !== "free" ? (
                    <span className="text-muted-foreground shrink-0 truncate text-xs">
                      {o.hint}
                    </span>
                  ) : null}
                  {o.n !== undefined ? (
                    <span className="text-muted-foreground w-12 shrink-0 text-right text-xs tabular-nums">
                      {format.number(o.n)}
                    </span>
                  ) : null}
                </div>
              </li>
            );
          })}
          {loading && items.length > 0 ? (
            <li className="text-muted-foreground px-2.5 py-1 text-xs">{t("filters.searching")}</li>
          ) : null}
        </ul>
      ) : null}
    </div>
  );
}
