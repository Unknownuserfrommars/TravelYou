"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { AUTH_DISABLED } from "@/lib/auth/config";
import { CityCombobox } from "@/components/CityCombobox";
import { DistrictPickerDialog } from "@/components/DistrictPickerDialog";
import { FieldLabel, InfoHint } from "@/components/InfoHint";
import {
  findAdministrativeCity, findAdministrativeLevelOne, findCity, getCityByCode,
  type AreaOption, type CityOption,
} from "@/lib/cities";
import {
  isQuoteUsable,
  parsePlanDraft,
  PLAN_DRAFT_STORAGE_KEY,
  serializePlanDraft,
  type PlanDestinationChoice,
  type PlanGroupType,
  type PlanProgress,
  type PlanQuote,
  type PlanSuggestion,
} from "@/lib/plan-draft";

const INTERESTS = ["历史", "人文", "自然", "美食", "购物", "摄影", "亲子", "夜生活"];
const MODE_LABELS: Record<string, string> = {
  flight: "飞机", highspeed_rail: "高铁", train: "普通火车", bus: "长途汽车", car: "自驾",
};
const PACES = [{ v: "relaxed", l: "轻松" }, { v: "balanced", l: "适中" }, { v: "intensive", l: "紧凑" }];
const MODES = [{ v: "budget", l: "穷游" }, { v: "balanced", l: "均衡" }, { v: "comfortable", l: "舒适" }];

/** 同行类型决定需要填哪些人数。 */
const GROUP_TYPES = [
  { v: "solo", l: "独自", hint: "固定 1 人" },
  { v: "couple", l: "情侣", hint: "固定 2 人" },
  { v: "friends", l: "朋友", hint: "2 人及以上" },
  { v: "family", l: "亲子", hint: "需填成人与儿童人数" },
  { v: "with_elderly", l: "带老人", hint: "需填成人与老人人数" },
] as const;

type GroupType = PlanGroupType;

const UNKNOWN_BUDGET = -1;

const HINTS = {
  originCity:
    "行程的起点城市，也就是你出发时所在的城市。系统会据此查询去程的火车或航班，"
    + "并把出发当天的交通时间预留出来。",
  returnCity:
    "行程结束后返回的城市。多数情况与出发城市相同，留空即按出发城市处理；"
    + "如果你打算从别的城市回家（例如去程北京、回程从上海走），在这里填实际的返程城市。",
  budget:
    "整趟行程的全包预算，含往返大交通、住宿、当地交通、餐饮和门票。"
    + "填「不确定」则不做超支判断，系统仍会按所选风格给出完整的花费预估。",
  cities: "第一级选择地级行政区，第二级选择所属县级行政区；县级行政区可以不选，默认按全市规划。",
  interests: "可多选，用来筛选景点类型。至少选一项效果更好。",
} as const;

interface Plan { id: string; displayName: string; modelId: string; thinking: boolean; baseCredits: number }
type Quote = PlanQuote;
type Suggestion = PlanSuggestion;
type DestinationChoice = PlanDestinationChoice;

function destination(cityName: string): DestinationChoice {
  const city = findCity(cityName);
  return city ? { cityName: city.name, cityCode: city.code } : { cityName };
}

function destinationFromPrefill(value: string): DestinationChoice | null {
  const city = findAdministrativeCity(value);
  if (!city) return null;
  return {
    cityName: city.name,
    cityCode: city.code,
    ...(city.matchedArea
      ? { areaName: city.matchedArea.name, areaCode: city.matchedArea.code }
      : {}),
  };
}

function today(offset = 0) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date(Date.now() + offset * 86_400_000));
}

export default function PlanPage() {
  const router = useRouter();
  const [authed, setAuthed] = useState<boolean | null>(AUTH_DISABLED ? true : null);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [placeData, setPlaceData] = useState<"amap" | "seed">("seed");
  /** 哪些字段是画像预填的——要让用户看得见，否则表单会莫名其妙自己变了 */
  const [prefilled, setPrefilled] = useState<string[]>([]);
  /** 画像里的硬性要求：表单上没有对应控件，但生成时确实会生效，必须显式告知 */
  const [avoidModes, setAvoidModes] = useState<string[]>([]);
  /** 首次使用且画像为空时，引导用户先和 AI 聊聊；加载失败时不误报。 */
  const [profileEmpty, setProfileEmpty] = useState(false);

  const [originSelection, setOriginSelection] = useState<DestinationChoice>(destination("上海"));
  const [returnSelection, setReturnSelection] = useState<DestinationChoice>({ cityName: "" });
  const originCity = originSelection.cityName;
  const returnCity = returnSelection.cityName;
  const [startDate, setStartDate] = useState(today(7));
  const [endDate, setEndDate] = useState(today(10));
  const [cities, setCities] = useState<DestinationChoice[]>([
    destination("北京"), destination("天津"),
  ]);
  const [districtPicker, setDistrictPicker] = useState<{
    target: "origin" | "return" | "destination";
    index?: number;
    city: CityOption;
    value: AreaOption | null;
  } | null>(null);

  // 默认 1 人独自 —— 不预设用户是情侣出行
  const [groupType, setGroupType] = useState<GroupType>("solo");
  const [friendsCount, setFriendsCount] = useState(3);
  const [adults, setAdults] = useState(2);
  const [children, setChildren] = useState(1);
  const [elderly, setElderly] = useState(1);

  const [budgetKnown, setBudgetKnown] = useState(false);
  const [budgetYuan, setBudgetYuan] = useState(6000);
  const [interests, setInterests] = useState<string[]>(["历史", "美食"]);
  const [pace, setPace] = useState("balanced");
  const [budgetMode, setBudgetMode] = useState("balanced");
  const [special, setSpecial] = useState("");
  const [allowNearbyCityExpansion, setAllowNearbyCityExpansion] = useState(false);

  const [planId, setPlanId] = useState("quick");
  const [suggestion, setSuggestion] = useState<Suggestion | null>(null);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [progress, setProgress] = useState<PlanProgress | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draftReady, setDraftReady] = useState(false);

  useEffect(() => {
    // 页面间导航会卸载规划页。先同步恢复会话草稿，再加载画像；
    // 有草稿时画像只继续提供硬约束，不能覆盖用户已经改过的表单。
    let rawDraft: string | null = null;
    try {
      rawDraft = window.sessionStorage.getItem(PLAN_DRAFT_STORAGE_KEY);
    } catch {
      // 某些隐私模式会禁用 Storage；这种情况下继续使用内存状态即可。
    }
    const restoredDraft = parsePlanDraft(rawDraft);
    if (rawDraft && !restoredDraft) {
      try { window.sessionStorage.removeItem(PLAN_DRAFT_STORAGE_KEY); } catch { /* 同上 */ }
    }
    if (restoredDraft) {
      const form = restoredDraft.form;
      setOriginSelection(form.originSelection ?? destination(form.originCity));
      setReturnSelection(form.returnSelection ?? destination(form.returnCity));
      setStartDate(form.startDate);
      setEndDate(form.endDate);
      setCities(form.cities);
      setGroupType(form.groupType);
      setFriendsCount(form.friendsCount);
      setAdults(form.adults);
      setChildren(form.children);
      setElderly(form.elderly);
      setBudgetKnown(form.budgetKnown);
      setBudgetYuan(form.budgetYuan);
      setInterests(form.interests);
      setPace(form.pace);
      setBudgetMode(form.budgetMode);
      setSpecial(form.special);
      setAllowNearbyCityExpansion(form.allowNearbyCityExpansion);
      setPlanId(form.planId);
      setSuggestion(restoredDraft.runtime.suggestion);
      setQuote(isQuoteUsable(restoredDraft.runtime.quote) ? restoredDraft.runtime.quote : null);
      setJobId(restoredDraft.runtime.jobId);
      setProgress(restoredDraft.runtime.progress);
      setBusy(Boolean(restoredDraft.runtime.jobId));
    }
    setDraftReady(true);

    if (!AUTH_DISABLED) {
      fetch("/api/me").then((r) => r.json()).then((d) => setAuthed(Boolean(d.user))).catch(() => setAuthed(false));
    }
    fetch("/api/model-plans").then((r) => r.json()).then((d) => {
      setPlans(d.plans ?? []);
      setPlaceData(d.placeData ?? "seed");
    }).catch(() => { /* 档位加载失败不阻塞表单 */ });

    // ── 用旅行基因预填 ──
    // ★ 只填、不锁：填完之后这些字段和用户自己选的完全一样，可以随便改。
    //   画像影响的是默认值，不是最终请求——所以下面还会把预填这件事明确写出来。
    fetch("/api/profile").then((r) => r.json()).then((d) => {
      setProfileEmpty(d?.empty === true);
      if (!d?.prefill || d.empty) return;
      const p = d.prefill as {
        interests?: string[]; pace?: string | null;
        budgetMode?: string | null; groupType?: string | null;
        avoidModes?: string[];
        originCity?: string; returnCity?: string; destinations?: string[];
        startDate?: string; endDate?: string; budgetYuan?: number;
        travelers?: { count?: number; adults?: number; children?: number; elderly?: number };
        specialRequirements?: string;
      };
      if (p.avoidModes?.length) setAvoidModes(p.avoidModes);
      if (restoredDraft) return;
      const filled: string[] = [];
      if (p.interests?.length) { setInterests(p.interests); filled.push("兴趣"); }
      if (p.pace) { setPace(p.pace); filled.push("节奏"); }
      if (p.budgetMode) { setBudgetMode(p.budgetMode); filled.push("预算档"); }
      // 同行类型只填类型本身；具体人数构成仍由用户在下面选，
      // 猜错人数比猜错节奏难发现得多
      if (p.groupType) {
        const nextGroup = p.groupType as GroupType;
        setGroupType(nextGroup);
        filled.push("同行类型");
        if (nextGroup === "friends" && p.travelers?.count) setFriendsCount(p.travelers.count);
        if (nextGroup === "family") {
          if (p.travelers?.adults != null) setAdults(Math.max(1, p.travelers.adults));
          if (p.travelers?.children != null) setChildren(Math.max(1, p.travelers.children));
        }
        if (nextGroup === "with_elderly") {
          if (p.travelers?.adults != null) setAdults(Math.max(1, p.travelers.adults));
          if (p.travelers?.elderly != null) setElderly(Math.max(1, p.travelers.elderly));
        }
        if (p.travelers?.count) filled.push("人数");
      }
      const prefillOrigin = p.originCity ? findAdministrativeCity(p.originCity) : undefined;
      if (prefillOrigin) {
        setOriginSelection({
          cityName: prefillOrigin.name,
          cityCode: prefillOrigin.code,
          ...(prefillOrigin.matchedArea
            ? { areaName: prefillOrigin.matchedArea.name, areaCode: prefillOrigin.matchedArea.code }
            : {}),
        });
        filled.push("出发地");
      }
      const prefillReturn = p.returnCity ? findAdministrativeCity(p.returnCity) : undefined;
      if (prefillReturn) {
        setReturnSelection({
          cityName: prefillReturn.name,
          cityCode: prefillReturn.code,
          ...(prefillReturn.matchedArea
            ? { areaName: prefillReturn.matchedArea.name, areaCode: prefillReturn.matchedArea.code }
            : {}),
        });
        filled.push("返程地");
      }
      if (p.destinations?.length) {
        const resolved = p.destinations
          .map(destinationFromPrefill)
          .filter((choice): choice is DestinationChoice => choice !== null);
        if (resolved.length) { setCities(resolved); filled.push("目的地"); }
      }
      if (p.startDate) { setStartDate(p.startDate); filled.push("出发日期"); }
      if (p.endDate) { setEndDate(p.endDate); filled.push("结束日期"); }
      if (p.budgetYuan) {
        setBudgetKnown(true);
        setBudgetYuan(p.budgetYuan);
        filled.push("预算");
      }
      if (p.specialRequirements) {
        setSpecial(p.specialRequirements);
        filled.push("特殊要求");
      }
      if (filled.length) setPrefilled(filled);
    }).catch(() => { /* 没有画像就用默认值，不是错误 */ });
  }, []);

  useEffect(() => {
    if (!draftReady) return;
    try {
      window.sessionStorage.setItem(PLAN_DRAFT_STORAGE_KEY, serializePlanDraft({
        form: {
          originCity,
          returnCity,
          originSelection,
          returnSelection,
          startDate,
          endDate,
          cities,
          groupType,
          friendsCount,
          adults,
          children,
          elderly,
          budgetKnown,
          budgetYuan,
          interests,
          pace,
          budgetMode,
          special,
          allowNearbyCityExpansion,
          planId,
        },
        runtime: {
          suggestion,
          quote: isQuoteUsable(quote) ? quote : null,
          jobId,
          progress,
        },
      }));
    } catch {
      // 草稿保存失败不应阻断规划和生成。
    }
  }, [
    draftReady, originCity, returnCity, originSelection, returnSelection, startDate, endDate, cities,
    groupType, friendsCount, adults, children, elderly, budgetKnown, budgetYuan,
    interests, pace, budgetMode, special, allowNearbyCityExpansion, planId,
    suggestion, quote, jobId, progress,
  ]);

  useEffect(() => {
    if (!jobId) return;
    const timer = setInterval(async () => {
      const res = await fetch(`/api/generations/${jobId}`);
      const d = await res.json();
      if (!res.ok) return;
      setProgress({ stageLabel: d.stageLabel, progress: d.progress });
      if (d.status === "succeeded" && d.itineraryId) {
        clearInterval(timer);
        try { window.sessionStorage.removeItem(PLAN_DRAFT_STORAGE_KEY); } catch { /* 无可用 Storage */ }
        setJobId(null);
        setProgress(null);
        setBusy(false);
        router.push(`/dashboard/trips/${d.itineraryId}`);
      }
      if (d.status === "failed") {
        clearInterval(timer);
        setJobId(null);
        setProgress(null);
        setQuote(null);
        setBusy(false);
        setError(`${d.error?.message ?? "生成失败"}${d.error?.refunded ? "（Credits 已退回）" : ""}`);
      }
    }, 1500);
    return () => clearInterval(timer);
  }, [jobId, router]);

  // ── 人数由同行类型推导 ──
  const travelers = useMemo(() => {
    switch (groupType) {
      case "solo": return { count: 1, adults: 1, children: 0, elderly: 0, groupType };
      case "couple": return { count: 2, adults: 2, children: 0, elderly: 0, groupType };
      case "friends": return { count: friendsCount, adults: friendsCount, children: 0, elderly: 0, groupType };
      case "family": return { count: adults + children, adults, children, elderly: 0, groupType };
      case "with_elderly": return { count: adults + elderly, adults, children: 0, elderly, groupType };
    }
  }, [groupType, friendsCount, adults, children, elderly]);

  const totalDays = Math.max(
    1,
    Math.round((Date.parse(`${endDate}T00:00:00Z`) - Date.parse(`${startDate}T00:00:00Z`)) / 86_400_000) + 1,
  );
  const cleanDestinations = cities.filter((city) => city.cityName.trim());
  const cleanCities = cleanDestinations.map((city) => city.cityName.trim());
  const cleanPlaceNames = cleanDestinations.map((city) =>
    (city.areaName || city.cityName).trim());
  const expansionAvailable = cleanCities.length === 1 && totalDays >= 5;
  const tooManyCities = cleanCities.length > totalDays;
  const badDates = endDate < startDate;

  const formIssue =
    badDates ? "结束日期不能早于开始日期"
    : tooManyCities ? `城市数（${cleanCities.length}）不能超过行程天数（${totalDays}），每城至少一天`
    : !cleanCities.length ? "请至少添加一个目的地城市"
    : !originCity.trim() ? "请填写出发城市"
    : travelers.count < 1 ? "出行人数至少 1 人"
    : groupType === "friends" && friendsCount < 2 ? "「朋友」至少 2 人"
    : groupType === "family" && children < 1 ? "「亲子」至少 1 名儿童"
    : groupType === "with_elderly" && elderly < 1 ? "「带老人」至少 1 位老人"
    : budgetKnown && budgetYuan <= 0 ? "预算需为正数，或选择「不确定」"
    : null;

  const selectedPlaceName = (choice: DestinationChoice) =>
    (choice.areaName || choice.cityName).trim();
  const requestOriginCity = selectedPlaceName(originSelection);
  const requestReturnCity = returnSelection.cityName.trim()
    ? selectedPlaceName(returnSelection)
    : requestOriginCity;

  function buildRequest() {
    return {
      originCity: requestOriginCity,
      returnCity: requestReturnCity,
      startDate,
      endDate,
      cities: cleanDestinations.map((city, i) => ({
        name: city.cityName.trim(),
        order: i,
        ...(city.cityCode ? { cityCode: city.cityCode } : {}),
        ...(city.areaName ? { areaName: city.areaName, areaCode: city.areaCode } : {}),
      })),
      travelers,
      totalBudget: {
        amountCents: budgetKnown ? Math.round(budgetYuan * 100) : UNKNOWN_BUDGET,
        currency: "CNY",
      },
      interests,
      pace,
      budgetMode,
      allowNearbyCityExpansion: expansionAvailable && allowNearbyCityExpansion,
      ...(special.trim() ? { specialRequirements: special.trim() } : {}),
    };
  }

  function moveCity(from: number, to: number) {
    if (to < 0 || to >= cities.length) return;
    const next = [...cities];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    setCities(next);
    setSuggestion(null);
    setQuote(null);
  }

  function applySuggestedOrder(order: string[]) {
    const remaining = [...cities];
    const reordered: DestinationChoice[] = [];
    for (const name of order) {
      const index = remaining.findIndex((city) =>
        city.cityName === name || (city.areaName || city.cityName) === name);
      if (index >= 0) reordered.push(remaining.splice(index, 1)[0]);
    }
    setCities([...reordered, ...remaining]);
    setSuggestion(null);
    setQuote(null);
  }

  async function call<T>(url: string, body: unknown): Promise<T> {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json?.error?.message ?? `请求失败（${res.status}）`);
    return json as T;
  }

  async function doSuggest() {
    setBusy(true); setError(null);
    try {
      setSuggestion(await call<Suggestion>("/api/routes/suggest", {
        originCity: requestOriginCity,
        returnCity: requestReturnCity,
        cities: cleanPlaceNames,
      }));
    } catch (e) { setError((e as Error).message); }
    setBusy(false);
  }

  async function doQuote() {
    setBusy(true); setError(null); setQuote(null);
    try {
      setQuote(await call<Quote>("/api/generation-quotes", {
        request: buildRequest(), modelPlanId: planId,
      }));
    } catch (e) { setError((e as Error).message); }
    setBusy(false);
  }

  async function doGenerate() {
    if (!quote) return;
    setBusy(true); setError(null);
    try {
      const d = await call<{ jobId: string }>("/api/generations", {
        quoteId: quote.quoteId,
        request: buildRequest(),
        idempotencyKey: crypto.randomUUID(),
      });
      setJobId(d.jobId);
      setProgress({ stageLabel: "排队中", progress: 0 });
    } catch (e) { setError((e as Error).message); setBusy(false); }
  }

  if (!draftReady) {
    return <p className="muted text-sm">正在恢复规划草稿…</p>;
  }

  if (authed === false) {
    return (
      <div className="panel p-6 text-center">
        <p className="mb-4">请先登录后使用。</p>
        <Link href="/signin" className="btn btn-primary inline-block">去登录</Link>
      </div>
    );
  }

  if (jobId) {
    return (
      <div className="panel mx-auto max-w-md p-6 text-center">
        <h2 className="mb-2 text-lg font-semibold">正在生成行程</h2>
        <p className="muted mb-5 text-sm">{progress?.stageLabel ?? "准备中"}…</p>
        <div className="h-2 w-full overflow-hidden rounded-full" style={{ background: "var(--border)" }}>
          <div className="h-full transition-all duration-500"
            style={{ width: `${progress?.progress ?? 0}%`, background: "var(--accent)" }} />
        </div>
        <p className="muted mt-4 text-xs">生成失败会自动退回已冻结的 Credits，可以放心等待。</p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-semibold">规划一次多城旅行</h1>
        <p className="muted mt-1 text-sm">
          景点来源：{placeData === "amap" ? "高德实时 POI" : "内置离线数据集（未配置高德 Key）"}
          　·　跨城交通按门到门时间自动在火车与飞机之间选择
        </p>
        <p className="muted mt-1 text-xs">当前规划会自动保存，切换到盲盒等页面后回来仍会保留。</p>
      </div>

      {profileEmpty && (
        <div className="panel p-3 text-sm" role="status">
          第一次来？可以先去
          <Link href="/dashboard/profile" className="mx-1 underline">旅行基因</Link>
          和 AI 聊一聊，让它更了解你，之后的路线推荐会更贴合你的喜好。
        </div>
      )}

      {/* 表单被画像动过就明说，并给一条回到访谈页的路 */}
      {(prefilled.length > 0 || avoidModes.length > 0) && (
        <div className="panel space-y-1 p-3 text-sm">
          {prefilled.length > 0 && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span>
                已根据你的<Link href="/dashboard/profile" className="underline">旅行基因</Link>
                预填：{prefilled.join("、")}。可以直接改。
              </span>
              <button type="button" className="btn btn-ghost text-xs"
                onClick={() => setPrefilled([])}>知道了</button>
            </div>
          )}
          {avoidModes.length > 0 && (
            // 这条不给「知道了」：它会实际改变生成结果，每次都该看见
            <p>
              <strong>硬性要求生效中</strong>：不安排
              {avoidModes.map((m) => MODE_LABELS[m] ?? m).join("、")}。
              要取消请到<Link href="/dashboard/profile" className="underline">旅行基因</Link>修改。
            </p>
          )}
        </div>
      )}

      <section className="panel space-y-4 p-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <FieldLabel hint={HINTS.originCity}>出发城市</FieldLabel>
            <CityCombobox
              value={originCity}
              ariaLabel="出发城市"
              placeholder="先选地级行政区，再选县级行政区"
              administrativeHierarchy
              onChange={(next, selected) => {
                setOriginSelection(selected
                  ? { cityName: selected.name, cityCode: selected.code }
                  : { cityName: next });
                setSuggestion(null); setQuote(null);
                if (selected) {
                  setDistrictPicker({
                    target: "origin", city: selected,
                    value: selected.matchedArea ?? null,
                  });
                }
              }}
            />
            {originCity && (
              <button type="button" className="mt-1 text-xs text-[var(--accent)] hover:underline"
                onClick={() => {
                  const selected = (originSelection.cityCode
                    ? getCityByCode(originSelection.cityCode) : undefined)
                    ?? findAdministrativeLevelOne(originCity);
                  if (!selected) return;
                  setDistrictPicker({
                    target: "origin", city: selected,
                    value: originSelection.areaName && originSelection.areaCode
                      ? { name: originSelection.areaName, code: originSelection.areaCode,
                        officialCode: /^\d{6}$/u.test(originSelection.areaCode) }
                      : null,
                  });
                }}>
                {originSelection.areaName
                  ? `已选：${originSelection.areaName}（修改）`
                  : "区/县：全市（可选）"}
              </button>
            )}
          </div>
          <div>
            <FieldLabel hint={HINTS.returnCity}>返程城市</FieldLabel>
            <CityCombobox
              value={returnCity}
              onChange={(next, selected) => {
                setReturnSelection(selected
                  ? { cityName: selected.name, cityCode: selected.code }
                  : { cityName: next });
                setSuggestion(null); setQuote(null);
                if (selected) {
                  setDistrictPicker({
                    target: "return", city: selected,
                    value: selected.matchedArea ?? null,
                  });
                }
              }}
              allowEmpty
              administrativeHierarchy
              placeholder={`默认同出发地（${originSelection.areaName || originCity || "—"}）`}
              ariaLabel="返程城市"
            />
            {returnCity && (
              <button type="button" className="mt-1 text-xs text-[var(--accent)] hover:underline"
                onClick={() => {
                  const selected = (returnSelection.cityCode
                    ? getCityByCode(returnSelection.cityCode) : undefined)
                    ?? findAdministrativeLevelOne(returnCity);
                  if (!selected) return;
                  setDistrictPicker({
                    target: "return", city: selected,
                    value: returnSelection.areaName && returnSelection.areaCode
                      ? { name: returnSelection.areaName, code: returnSelection.areaCode,
                        officialCode: /^\d{6}$/u.test(returnSelection.areaCode) }
                      : null,
                  });
                }}>
                {returnSelection.areaName
                  ? `已选：${returnSelection.areaName}（修改）`
                  : "区/县：全市（可选）"}
              </button>
            )}
          </div>
          <div>
            <label className="label">出发日期</label>
            <input className="field" type="date" value={startDate}
              onChange={(e) => { setStartDate(e.target.value); setQuote(null); }} />
          </div>
          <div>
            <label className="label">结束日期</label>
            <input className="field" type="date" value={endDate}
              onChange={(e) => { setEndDate(e.target.value); setQuote(null); }} />
          </div>
        </div>

        <div>
          <div className="mb-2 flex items-center justify-between">
            <FieldLabel hint={HINTS.cities}>目的地城市（共 {totalDays} 天）</FieldLabel>
            <button type="button" className="btn btn-ghost"
              onClick={() => {
                setCities([...cities, { cityName: "" }]);
                setSuggestion(null);
                setQuote(null);
              }}>+ 添加</button>
          </div>
          <div className="space-y-2">
            {cities.map((city, i) => (
              <div key={i} className="city-row">
                <span className="muted w-5 shrink-0 text-center text-xs">{i + 1}</span>
                <div className="min-w-0 flex-1 space-y-1">
                  <CityCombobox
                    value={city.cityName}
                    ariaLabel={`第 ${i + 1} 个目的地`}
                    placeholder="先选地级行政区，再选县级行政区"
                    allowEmpty
                    administrativeHierarchy
                    onChange={(next, selected) => {
                      const nextChoice: DestinationChoice = selected
                        ? { cityName: selected.name, cityCode: selected.code }
                        : { cityName: next };
                      setCities(cities.map((candidate, k) => (k === i ? nextChoice : candidate)));
                      setSuggestion(null); setQuote(null);
                      if (selected) {
                        setDistrictPicker({
                          target: "destination",
                          index: i,
                          city: selected,
                          value: selected.matchedArea ?? null,
                        });
                      }
                    }}
                  />
                  {city.cityName && (
                    <button
                      type="button"
                      className="text-xs text-[var(--accent)] hover:underline"
                      onClick={() => {
                        const selected = (city.cityCode ? getCityByCode(city.cityCode) : undefined)
                          ?? findCity(city.cityName);
                        if (!selected) return;
                        setDistrictPicker({
                          target: "destination",
                          index: i,
                          city: selected,
                          value: city.areaName && city.areaCode
                            ? { name: city.areaName, code: city.areaCode, officialCode: /^\d{6}$/u.test(city.areaCode) }
                            : null,
                        });
                      }}
                    >
                      {city.areaName ? `已选：${city.areaName}（修改）` : "区/县：全市（可选）"}
                    </button>
                  )}
                </div>
                <button type="button" className="icon-btn" title="上移" aria-label={`把第 ${i + 1} 个城市上移`}
                  disabled={i === 0} onClick={() => moveCity(i, i - 1)}>↑</button>
                <button type="button" className="icon-btn" title="下移" aria-label={`把第 ${i + 1} 个城市下移`}
                  disabled={i === cities.length - 1} onClick={() => moveCity(i, i + 1)}>↓</button>
                <button type="button" className="icon-btn" title="删除" aria-label={`删除第 ${i + 1} 个城市`}
                  disabled={cities.length === 1}
                  onClick={() => { setCities(cities.filter((_, k) => k !== i)); setSuggestion(null); setQuote(null); }}>
                  ×
                </button>
              </div>
            ))}
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-3">
            <button type="button" className="btn btn-ghost"
              disabled={busy || cleanCities.length < 2} onClick={doSuggest}>
              看看更顺路的顺序
            </button>
            {suggestion && (
              <span className="text-sm">
                {suggestion.changed ? (
                  <>
                    建议：{suggestion.suggestedOrder.join(" → ")}
                    <span className="muted">
                      （省约 {Math.max(0, Math.round(suggestion.savedMinutes / 60))} 小时
                      {suggestion.estimated ? "，估算" : ""}）
                    </span>
                    <button type="button" className="btn btn-ghost ml-2"
                      onClick={() => applySuggestedOrder(suggestion.suggestedOrder)}>
                      采用
                    </button>
                  </>
                ) : (
                  <span className="muted">当前顺序已是较优顺序</span>
                )}
              </span>
            )}
          </div>
          <label className={`mt-3 flex items-start gap-2 text-sm ${expansionAvailable ? "" : "muted"}`}>
            <input
              className="mt-1"
              type="checkbox"
              checked={expansionAvailable && allowNearbyCityExpansion}
              disabled={!expansionAvailable || busy}
              onChange={(event) => {
                setAllowNearbyCityExpansion(event.target.checked);
                setSuggestion(null);
                setQuote(null);
              }}
            />
            <span>
              允许 AI 扩展到周边城市
              <span className="muted block text-xs">
                仅在一个目的地且行程至少 5 天时生效；建议城市仍须通过官方城市库、
                地理编码和 350km 距离核验。
              </span>
            </span>
          </label>
        </div>

        {/* ── 同行人 ── */}
        <div>
          <label className="label">同行类型</label>
          <div className="flex flex-wrap gap-2">
            {GROUP_TYPES.map((g) => (
              <button key={g.v} type="button" title={g.hint}
                className={`btn ${groupType === g.v ? "btn-primary" : "btn-ghost"}`}
                onClick={() => { setGroupType(g.v); setQuote(null); }}>
                {g.l}
              </button>
            ))}
          </div>

          <div className="mt-3 flex flex-wrap items-end gap-3">
            {groupType === "solo" && <p className="muted text-sm">共 1 人出行。</p>}
            {groupType === "couple" && <p className="muted text-sm">共 2 人出行。</p>}

            {groupType === "friends" && (
              <div>
                <label className="label">总人数</label>
                <input className="field w-28" type="number" min={2} max={20} value={friendsCount}
                  onChange={(e) => { setFriendsCount(Math.max(2, Math.min(20, Number(e.target.value) || 2))); setQuote(null); }} />
              </div>
            )}

            {(groupType === "family" || groupType === "with_elderly") && (
              <>
                <div>
                  <label className="label">成人</label>
                  <input className="field w-24" type="number" min={1} max={19} value={adults}
                    onChange={(e) => { setAdults(Math.max(1, Math.min(19, Number(e.target.value) || 1))); setQuote(null); }} />
                </div>
                <div>
                  <FieldLabel hint={groupType === "family"
                    ? "12 岁以下按儿童计。系统会降低当日强度、缩短单点停留时间。"
                    : "系统会减少跨区移动与步行距离，并多留休息时间。"}>
                    {groupType === "family" ? "儿童" : "老人"}
                  </FieldLabel>
                  <input className="field w-24" type="number" min={1} max={19}
                    value={groupType === "family" ? children : elderly}
                    onChange={(e) => {
                      const v = Math.max(1, Math.min(19, Number(e.target.value) || 1));
                      if (groupType === "family") setChildren(v); else setElderly(v);
                      setQuote(null);
                    }} />
                </div>
                <p className="muted pb-2 text-sm">共 {travelers.count} 人</p>
              </>
            )}
          </div>
        </div>

        {/* ── 预算 ── */}
        <div>
          <FieldLabel hint={HINTS.budget}>全包总预算</FieldLabel>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className={`btn ${!budgetKnown ? "btn-primary" : "btn-ghost"}`}
              onClick={() => { setBudgetKnown(false); setQuote(null); }}>
              还不确定
            </button>
            <button type="button" className={`btn ${budgetKnown ? "btn-primary" : "btn-ghost"}`}
              onClick={() => { setBudgetKnown(true); setQuote(null); }}>
              指定金额
            </button>
            {budgetKnown && (
              <span className="flex items-center gap-1">
                <span className="muted text-sm">¥</span>
                <input className="field w-32" type="number" min={1} value={budgetYuan}
                  onChange={(e) => { setBudgetYuan(Math.max(1, Number(e.target.value) || 1)); setQuote(null); }} />
              </span>
            )}
          </div>
          {!budgetKnown && (
            <p className="muted mt-2 text-xs">不做超支判断，仍会给出完整的花费预估。</p>
          )}
        </div>

        <div>
          <FieldLabel hint={HINTS.interests}>兴趣（可多选）</FieldLabel>
          <div className="flex flex-wrap gap-2">
            {INTERESTS.map((t) => {
              const on = interests.includes(t);
              return (
                <button key={t} type="button" aria-pressed={on}
                  className={`btn ${on ? "btn-primary" : "btn-ghost"}`}
                  onClick={() => {
                    setInterests(on ? interests.filter((x) => x !== t) : [...interests, t]);
                    setQuote(null);
                  }}>
                  {on ? "✓ " : ""}{t}
                </button>
              );
            })}
          </div>
          {!interests.length && (
            <p className="muted mt-2 text-xs">未选兴趣时，系统按历史 / 人文 / 自然 / 美食 综合推荐。</p>
          )}
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="label">游玩节奏</label>
            <select className="field" value={pace}
              onChange={(e) => { setPace(e.target.value); setQuote(null); }}>
              {PACES.map((p) => <option key={p.v} value={p.v}>{p.l}</option>)}
            </select>
          </div>
          <div>
            <FieldLabel hint="影响住宿档次、打车比例与餐饮标准。生成后可以随时免费切换，不再扣 Credits。">
              预算风格
            </FieldLabel>
            <select className="field" value={budgetMode}
              onChange={(e) => { setBudgetMode(e.target.value); setQuote(null); }}>
              {MODES.map((m) => <option key={m.v} value={m.v}>{m.l}</option>)}
            </select>
          </div>
        </div>

        <div>
          <label className="label">特殊要求（可选，≤200 字）</label>
          <textarea className="field" rows={2} maxLength={200} value={special}
            placeholder="例如：想避开人多的地方，晚上早点回酒店"
            onChange={(e) => { setSpecial(e.target.value); setQuote(null); }} />
        </div>
      </section>

      <section className="panel space-y-4 p-5">
        <label className="label mb-0">生成档位</label>
        <div className="grid gap-3 sm:grid-cols-2">
          {plans.map((p) => (
            <button key={p.id} type="button"
              onClick={() => { setPlanId(p.id); setQuote(null); }}
              className="panel p-4 text-left"
              style={{ borderColor: planId === p.id ? "var(--accent)" : "var(--border)", borderWidth: 2 }}>
              <div className="flex items-baseline justify-between">
                <strong>{p.displayName}</strong>
                <span className="text-sm">{p.baseCredits} Credits 起</span>
              </div>
              <p className="muted mt-1 text-xs">{p.modelId}{p.thinking ? " · 思考模式" : ""}</p>
            </button>
          ))}
          {!plans.length && <p className="muted text-sm">档位加载中…</p>}
        </div>

        {quote && (
          <div className="panel p-4 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>
                {quote.tripDays} 天行程，本次消耗 <strong>{quote.quotedCredits}</strong> Credits
                <span className="muted">（当前余额 {quote.available}）</span>
              </span>
              {!quote.sufficient && <Link href="/dashboard/redeem" className="btn btn-ghost">余额不足，去兑换</Link>}
            </div>
            <p className="muted mt-2 text-xs">
              报价 10 分钟内有效。生成失败自动退回；切换预算风格不额外收费。
            </p>
          </div>
        )}

        {formIssue && <p className="text-sm text-amber-500">{formIssue}</p>}
        {error && <p className="text-sm text-red-500">{error}</p>}

        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn btn-ghost" disabled={busy || !!formIssue} onClick={doQuote}>
            {busy && !quote ? "计算中…" : "查看价格"}
          </button>
          <button type="button" className="btn btn-primary"
            disabled={busy || !quote || !quote.sufficient || !!formIssue} onClick={doGenerate}>
            确认并生成
          </button>
          <span className="muted self-center text-xs">
            共 {travelers.count} 人 · {totalDays} 天 ·{" "}
            {budgetKnown ? `预算 ¥${budgetYuan}` : "预算未定"}
            <InfoHint text="这是即将提交的核心参数，确认无误后再生成。" />
          </span>
        </div>
      </section>

      {districtPicker && (
        <DistrictPickerDialog
          key={`${districtPicker.target}-${districtPicker.index ?? "endpoint"}-${districtPicker.city.code}-${districtPicker.value?.code ?? "all"}`}
          city={districtPicker.city}
          value={districtPicker.value}
          onCancel={() => setDistrictPicker(null)}
          onConfirm={(selectedArea) => {
            const nextChoice: DestinationChoice = {
              cityName: districtPicker.city.name,
              cityCode: districtPicker.city.code,
              ...(selectedArea ? { areaName: selectedArea.name, areaCode: selectedArea.code } : {}),
            };
            if (districtPicker.target === "origin") {
              setOriginSelection(nextChoice);
            } else if (districtPicker.target === "return") {
              setReturnSelection(nextChoice);
            } else {
              setCities((current) => current.map((candidate, index) =>
                index === districtPicker.index ? nextChoice : candidate));
            }
            setDistrictPicker(null);
            setSuggestion(null);
            setQuote(null);
          }}
        />
      )}
    </div>
  );
}
