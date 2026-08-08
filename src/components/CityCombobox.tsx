"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { searchCities, type CityOption } from "@/lib/cities";

/**
 * 可搜索、可选择的城市输入框。
 *
 * ★ 允许自由输入。列表只是常见目的地的快捷入口——配了高德 Key 后
 *   任何能被地理编码的城市都成立，把它做成白名单会平白挡掉合法输入。
 * 支持中文、拼音、缩写搜索（北京 / beijing / bj）。
 */
export function CityCombobox({
  value,
  onChange,
  placeholder,
  ariaLabel,
}: {
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
  ariaLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState(value);
  const [active, setActive] = useState(0);
  const wrapRef = useRef<HTMLDivElement>(null);
  const listId = useId();

  // 外部值变化时同步（例如「采用建议顺序」整体重排）
  useEffect(() => { setQuery(value); }, [value]);

  const matches = useMemo<CityOption[]>(
    () => searchCities(open ? query : "", 10),
    [query, open],
  );

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) {
        setOpen(false);
        setQuery(value); // 未选择就收起时，恢复成已确认的值
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open, value]);

  function commit(next: string) {
    onChange(next.trim());
    setQuery(next.trim());
    setOpen(false);
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (!open && (e.key === "ArrowDown" || e.key === "Enter")) { setOpen(true); return; }
    if (!open) return;
    if (e.key === "ArrowDown") { e.preventDefault(); setActive((i) => Math.min(i + 1, matches.length - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((i) => Math.max(i - 1, 0)); }
    else if (e.key === "Enter") {
      e.preventDefault();
      commit(matches[active]?.name ?? query); // 无匹配时接受自由输入
    } else if (e.key === "Escape") { setOpen(false); setQuery(value); }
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
        onChange={(e) => { setQuery(e.target.value); setOpen(true); setActive(0); }}
        onFocus={() => setOpen(true)}
        onBlur={() => onChange(query.trim())}  // 自由输入也要生效
        onKeyDown={onKeyDown}
      />
      {open && matches.length > 0 && (
        <ul id={listId} role="listbox" className="combobox-list">
          {matches.map((city, i) => (
            <li
              key={city.name}
              role="option"
              aria-selected={i === active}
              className={`combobox-option ${i === active ? "is-active" : ""}`}
              onMouseEnter={() => setActive(i)}
              onPointerDown={(e) => { e.preventDefault(); commit(city.name); }}
            >
              <span>{city.name}</span>
              <span className="muted text-xs">{city.region}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
