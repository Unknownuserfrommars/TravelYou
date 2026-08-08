"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  countyAdminTypeLabel, findAdministrativeCity, findCity, searchAdministrativeCities,
  searchCities, type CityOption,
} from "@/lib/cities";

/**
 * 基于官方行政区划快照的可搜索城市选择框。
 * 未知自由文本不会被提交，避免把错别字或不存在的城市送进 12306 / 地理编码。
 */
export function CityCombobox({
  value,
  onChange,
  placeholder,
  ariaLabel,
  allowEmpty = false,
  includeAreaMatches = false,
  administrativeHierarchy = false,
}: {
  value: string;
  onChange: (next: string, selected?: CityOption) => void;
  placeholder?: string;
  ariaLabel?: string;
  allowEmpty?: boolean;
  includeAreaMatches?: boolean;
  /** 目的地模式：一级只列地级行政区，县级行政区通过二级菜单选择。 */
  administrativeHierarchy?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState(value);
  const [active, setActive] = useState(0);
  const wrapRef = useRef<HTMLDivElement>(null);
  const listId = useId();

  useEffect(() => { setQuery(value); }, [value]);

  const matches = useMemo<CityOption[]>(
    () => administrativeHierarchy
      // 搜索县级行政区时仍返回它的地级父项，并通过 matchedArea 预选二级菜单。
      ? searchAdministrativeCities(open ? query : value, 15, true)
      : searchCities(open ? query : value, 15, includeAreaMatches),
    [query, value, open, includeAreaMatches, administrativeHierarchy],
  );

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) {
        setOpen(false);
        setQuery(value);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open, value]);

  function commit(city: CityOption) {
    onChange(city.name, city);
    setQuery(city.name);
    setOpen(false);
  }

  function commitTypedValue() {
    const trimmed = query.trim();
    if (!trimmed && allowEmpty) {
      onChange("");
      setQuery("");
      setOpen(false);
      return;
    }
    const exact = administrativeHierarchy
      ? findAdministrativeCity(trimmed)
      : findCity(trimmed);
    if (exact) commit(exact);
    else setQuery(value);
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (!open && (event.key === "ArrowDown" || event.key === "Enter")) {
      event.preventDefault();
      setOpen(true);
      return;
    }
    if (!open) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((index) => Math.min(index + 1, matches.length - 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((index) => Math.max(index - 1, 0));
    } else if (event.key === "Enter") {
      event.preventDefault();
      const selected = matches[active];
      if (selected) commit(selected);
      else commitTypedValue();
    } else if (event.key === "Escape") {
      setOpen(false);
      setQuery(value);
    }
  }

  return (
    <div ref={wrapRef} className="relative">
      <input
        className="field"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-label={ariaLabel}
        placeholder={placeholder}
        value={query}
        onChange={(event) => { setQuery(event.target.value); setOpen(true); setActive(0); }}
        onFocus={() => setOpen(true)}
        onBlur={commitTypedValue}
        onKeyDown={onKeyDown}
      />
      {open && (
        <ul id={listId} role="listbox" className="combobox-list">
          {matches.map((city, index) => (
            <li
              key={city.code}
              role="option"
              aria-selected={index === active}
              className={`combobox-option ${index === active ? "is-active" : ""}`}
              onMouseEnter={() => setActive(index)}
              // pointerdown 只用于阻止输入框先 blur；等完整 click 结束后再打开
              // 区县弹窗，避免 pointerup 穿透到刚出现的弹窗并误选同位置的区县。
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => commit(city)}
            >
              <span className="min-w-0">
                <span className="block truncate">
                  {city.matchedArea
                    ? `${city.officialName} → ${city.matchedArea.name}`
                    : city.officialName}
                </span>
                <span className={`block text-xs ${city.matchedArea ? "text-[var(--accent)]" : "muted"}`}>
                  {city.matchedArea
                    ? `${city.provinceName} · ${countyAdminTypeLabel(city.matchedArea)} · 行政区划代码 ${city.matchedArea.code}`
                    : `${city.region} · 行政区划代码 ${city.code}`}
                </span>
              </span>
              {city.matchedArea && (
                <span className="muted shrink-0 text-xs">地级代码 {city.code}</span>
              )}
            </li>
          ))}
          {matches.length === 0 && (
            <li className="muted px-3 py-2 text-sm">未找到官方行政区划中的城市</li>
          )}
        </ul>
      )}
    </div>
  );
}
