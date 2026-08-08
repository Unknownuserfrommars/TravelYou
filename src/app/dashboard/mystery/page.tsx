"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { InfoHint } from "@/components/InfoHint";
import { CityCombobox } from "@/components/CityCombobox";
import { DistrictPickerDialog } from "@/components/DistrictPickerDialog";
import {
  findAdministrativeLevelOne,
  type AreaOption,
  type CityOption,
} from "@/lib/cities";

/**
 * 我的盲盒。
 *
 * ★ 这一页只列「有哪些盲盒行程、开到第几个了」——
 *   任何盒子的内容都不在这里，遮蔽由服务端保证（见 mystery/store.ts）。
 */

interface TripRow {
  id: string;
  itineraryId: string;
  status: string;
  createdAt: string;
  total: number;
  opened: number;
  confirmedAt: string | null;
  trial?: boolean;
  originCity?: string;
  returnCity?: string;
  startDate?: string;
  endDate?: string;
}

interface PlaceChoice {
  cityName: string;
  cityCode?: string;
  areaName?: string;
  areaCode?: string;
}

const STATUS_LABEL: Record<string, string> = {
  draft: "待确认交通",
  active: "进行中",
  completed: "已结束",
  abandoned: "已放弃",
};

function today(offset: number): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date(Date.now() + offset * 86_400_000));
}

function defaultPlace(name: string): PlaceChoice {
  const city = findAdministrativeLevelOne(name);
  return city ? { cityName: city.name, cityCode: city.code } : { cityName: name };
}

export default function MysteryListPage() {
  const [trips, setTrips] = useState<TripRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [origin, setOrigin] = useState<PlaceChoice>(defaultPlace("上海"));
  const [returnPlace, setReturnPlace] = useState<PlaceChoice>({ cityName: "" });
  const [departDate, setDepartDate] = useState(today(7));
  const [returnDate, setReturnDate] = useState(today(10));
  const [budgetYuan, setBudgetYuan] = useState(5_000);
  const [creating, setCreating] = useState(false);
  const [picker, setPicker] = useState<{
    target: "origin" | "return";
    city: CityOption;
    value: AreaOption | null;
  } | null>(null);

  const loadTrips = useCallback(() => {
    fetch("/api/mystery")
      .then(async (r) => {
        const d = await r.json();
        if (!r.ok) throw new Error(d.error?.message ?? "加载失败");
        setTrips(d.trips ?? []);
      })
      .catch((e) => setError((e as Error).message));
  }, []);

  useEffect(() => { loadTrips(); }, [loadTrips]);

  const scopedName = (place: PlaceChoice) => place.areaName || place.cityName;
  const activeTrip = trips?.find((trip) =>
    trip.status === "active" && (Boolean(trip.confirmedAt) || trip.opened > 0));

  async function createTrial() {
    if (!origin.cityName || returnDate < departDate || budgetYuan <= 0) return;
    setCreating(true);
    setError(null);
    try {
      const destination = returnPlace.cityName ? returnPlace : origin;
      const response = await fetch("/api/mystery/trials", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          origin,
          returnPlace: destination,
          departDate,
          returnDate,
          budgetCents: Math.round(budgetYuan * 100),
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error?.message ?? "创建交通盲盒失败");
      window.location.href = `/dashboard/mystery/${data.trip.id}`;
    } catch (createError) {
      setError(createError instanceof Error ? createError.message : "创建交通盲盒失败");
      setCreating(false);
    }
  }

  function openArea(target: "origin" | "return", place: PlaceChoice) {
    const city = findAdministrativeLevelOne(place.cityName);
    if (!city) return;
    setPicker({
      target,
      city,
      value: place.areaName && place.areaCode
        ? { name: place.areaName, code: place.areaCode, officialCode: /^\d{6}$/u.test(place.areaCode) }
        : null,
    });
  }

  return (
    <main>
      <div className="mb-6">
        <h1 className="text-xl font-semibold tracking-tight">
          我的盲盒
          <InfoHint text={
            "知道去哪，不知道会遇见什么。跨城交通你自己订（所以看得到），"
            + "到了之后的一切按时间一个一个揭晓。"
          } />
        </h1>
        <p className="muted mt-1 text-sm">确定性负责安全，不确定性负责惊喜。</p>
      </div>

      <section className="panel mb-6 space-y-4 p-5">
        <div>
          <h2 className="font-medium">测试一次交通盲盒</h2>
          <p className="muted mt-1 text-xs">
            不先选目的地：系统从真实可用的火车与航班中混合抽取；重新提交会重置尚未确认的测试草稿。
          </p>
        </div>

        {activeTrip && (
          <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
            当前已有一趟未结束的盲盒行程，结束前不能更换。
            <Link className="ml-1 underline" href={`/dashboard/mystery/${activeTrip.id}`}>继续当前行程 →</Link>
          </div>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="label">出发地</label>
            <CityCombobox
              value={origin.cityName}
              administrativeHierarchy
              placeholder="先选地级行政区，再选县级行政区"
              ariaLabel="盲盒出发地"
              onChange={(next, selected) => {
                const value = selected
                  ? { cityName: selected.name, cityCode: selected.code }
                  : { cityName: next };
                setOrigin(value);
                if (selected) setPicker({
                  target: "origin", city: selected, value: selected.matchedArea ?? null,
                });
              }}
            />
            {origin.cityName && (
              <button type="button" className="mt-1 text-xs text-[var(--accent)] hover:underline"
                onClick={() => openArea("origin", origin)}>
                {origin.areaName ? `已选：${origin.areaName}（修改）` : "区/县：全市（可选）"}
              </button>
            )}
          </div>
          <div>
            <label className="label">返程地</label>
            <CityCombobox
              value={returnPlace.cityName}
              administrativeHierarchy
              allowEmpty
              placeholder={`默认回到出发地（${scopedName(origin) || "—"}）`}
              ariaLabel="盲盒返程地"
              onChange={(next, selected) => {
                const value = selected
                  ? { cityName: selected.name, cityCode: selected.code }
                  : { cityName: next };
                setReturnPlace(value);
                if (selected) setPicker({
                  target: "return", city: selected, value: selected.matchedArea ?? null,
                });
              }}
            />
            {returnPlace.cityName && (
              <button type="button" className="mt-1 text-xs text-[var(--accent)] hover:underline"
                onClick={() => openArea("return", returnPlace)}>
                {returnPlace.areaName ? `已选：${returnPlace.areaName}（修改）` : "区/县：全市（可选）"}
              </button>
            )}
          </div>
          <div>
            <label className="label">出发日期</label>
            <input className="field" type="date" min={today(1)} value={departDate}
              onChange={(event) => {
                setDepartDate(event.target.value);
                if (returnDate < event.target.value) setReturnDate(event.target.value);
              }} />
          </div>
          <div>
            <label className="label">返程日期</label>
            <input className="field" type="date" min={departDate} value={returnDate}
              onChange={(event) => setReturnDate(event.target.value)} />
          </div>
          <div>
            <label className="label">大致行程总预算</label>
            <div className="flex items-center gap-2">
              <span className="muted text-sm">¥</span>
              <input className="field" type="number" min={500} step={100} value={budgetYuan}
                onChange={(event) => setBudgetYuan(Math.max(1, Number(event.target.value) || 1))} />
            </div>
            <p className="muted mt-1 text-xs">按 1 人全程预算测试；它会影响候选档位，不等同于只买票的钱。</p>
          </div>
        </div>

        <button type="button" className="btn btn-primary"
          disabled={creating || Boolean(activeTrip) || !origin.cityName || returnDate < departDate}
          onClick={() => void createTrial()}>
          {creating ? "正在查询真实车次与航班…" : "开始 / 重置测试抽取"}
        </button>
      </section>

      {error && <p className="text-sm" style={{ color: "var(--danger, #dc2626)" }}>{error}</p>}
      {!trips && !error && <p className="muted text-sm">加载中…</p>}

      {trips?.length === 0 && (
        <div className="panel p-4 text-sm">
          还没有盲盒行程。
          <Link href="/dashboard/trips" className="mx-1 underline">挑一份已生成的行程</Link>
          ，点「🎁 变成盲盒」就行 —— 不用重新规划。
        </div>
      )}

      <div className="space-y-3">
        {trips?.map((t) => (
          <Link key={t.id} href={`/dashboard/mystery/${t.id}`}
            className="panel block p-4 hover:underline">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium">
                {t.trial ? "🎫 交通盲盒测试" : "🎁 盲盒行程"}
                <span className="muted ml-2 text-xs">
                  {t.status === "active" && !t.confirmedAt
                    ? "待确认交通"
                    : STATUS_LABEL[t.status] ?? t.status}
                </span>
              </span>
              <span className="muted text-sm">
                已开 {t.opened} / {t.total}
              </span>
            </div>
            <p className="muted mt-1 text-xs">
              {t.trial && t.startDate && t.endDate
                ? `${t.originCity} · ${t.startDate} → ${t.endDate} · 返回 ${t.returnCity} · `
                : ""}
              {new Date(t.createdAt).toLocaleString("zh-CN")}
            </p>
          </Link>
        ))}
      </div>

      {picker && (
        <DistrictPickerDialog
          key={`${picker.target}-${picker.city.code}-${picker.value?.code ?? "all"}`}
          city={picker.city}
          value={picker.value}
          onCancel={() => setPicker(null)}
          onConfirm={(area) => {
            const next: PlaceChoice = {
              cityName: picker.city.name,
              cityCode: picker.city.code,
              ...(area ? { areaName: area.name, areaCode: area.code } : {}),
            };
            if (picker.target === "origin") setOrigin(next);
            else setReturnPlace(next);
            setPicker(null);
          }}
        />
      )}
    </main>
  );
}
