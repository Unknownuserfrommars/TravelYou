"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { countyAdminTypeLabel, type AreaOption, type CityOption } from "@/lib/cities";

export function DistrictPickerDialog({
  city,
  value,
  onConfirm,
  onCancel,
}: {
  city: CityOption;
  value: AreaOption | null;
  onConfirm: (area: AreaOption | null) => void;
  onCancel: () => void;
}) {
  // null 是仅用于首次挂载的哨兵值。随后 layout effect 必然从 null 跳到真实值，
  // 强制 React 覆盖浏览器擅自恢复的旧 radio.checked 状态。
  const [selectedCode, setSelectedCode] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);

  // 浏览器会尝试恢复同一页面先前的 radio 状态；在绘制前用受控值重新同步，
  // 避免新城市误继承上一次弹窗里同位置的区县（例如杭州误选西湖区）。
  useLayoutEffect(() => {
    setSelectedCode(value?.code ?? "");
    setQuery("");
  }, [city.code, value?.code]);

  useEffect(() => {
    const timer = window.setTimeout(() => searchRef.current?.focus(), 0);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCancel();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => { window.clearTimeout(timer); document.removeEventListener("keydown", onKeyDown); };
  }, [city.code, onCancel]);

  const areas = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    if (!keyword) return city.areas;
    return city.areas.filter((candidate) =>
      candidate.name.toLowerCase().includes(keyword)
      || candidate.code.toLowerCase().includes(keyword));
  }, [city.areas, query]);

  const selected = city.areas.find((candidate) => candidate.code === selectedCode) ?? null;

  return (
    <div
      className="district-dialog-backdrop"
      role="presentation"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onCancel();
      }}
    >
      <section
        className="district-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="district-dialog-title"
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 id="district-dialog-title" className="text-lg font-semibold">
              选择 {city.officialName} 的县级行政区
            </h2>
            <p className="muted mt-1 text-sm">
              包含市辖区、县、县级市等；“区”只是行政建制，不代表位于主城区。
            </p>
          </div>
          <button type="button" className="icon-btn" aria-label="关闭区县选择" onClick={onCancel}>×</button>
        </div>

        <label className="district-option mt-4">
          <input
            type="radio"
            name={`district-${city.code}`}
            value=""
            autoComplete="off"
            checked={selectedCode === ""}
            onChange={() => setSelectedCode("")}
          />
          <span>
            <strong>全市（默认）</strong>
            <span className="muted block text-xs">不限定任何区/县</span>
          </span>
        </label>

        {city.areas.length > 0 ? (
          <>
            <input
              ref={searchRef}
              className="field mt-3"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索区、县、县级市或行政区划代码"
              aria-label={`${city.officialName}区县搜索`}
            />
            <div className="district-options mt-3">
              {areas.map((candidate) => (
                <label key={candidate.code} className="district-option">
                  <input
                    type="radio"
                    name={`district-${city.code}`}
                    value={candidate.code}
                    autoComplete="off"
                    checked={selectedCode === candidate.code}
                    onChange={() => setSelectedCode(candidate.code)}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{candidate.name}</span>
                    <span className="muted block text-xs">{countyAdminTypeLabel(candidate)}</span>
                  </span>
                  {candidate.officialCode && (
                    <span className="muted text-xs tabular-nums">{candidate.code}</span>
                  )}
                </label>
              ))}
              {areas.length === 0 && <p className="muted p-3 text-sm">没有匹配的区县</p>}
            </div>
          </>
        ) : (
          <p className="muted mt-3 rounded-lg border border-[var(--border)] p-3 text-sm">
            该地级行政区没有可用的县级行政区数据。
          </p>
        )}

        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className="btn btn-ghost" onClick={onCancel}>取消</button>
          <button type="button" className="btn btn-primary" onClick={() => onConfirm(selected)}>确定</button>
        </div>
      </section>
    </div>
  );
}
