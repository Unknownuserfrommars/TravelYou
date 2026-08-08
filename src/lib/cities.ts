import divisionData from "@/data/china-admin-divisions-2025";

/**
 * 全国城市—县级行政区选择数据。
 *
 * 内地以民政部国家地名信息库 2025-12-31 县级以上行政区划为准。为了让“区”
 * 不漏项，areas 包含市辖区、县、自治县、旗、县级市、特区和林区。港澳台的
 * 下级单位使用各自政府公开口径；完整来源和固定镜像提交见 JSON metadata。
 */

export interface AreaOption {
  code: string;
  name: string;
  officialCode: boolean;
}

export type CityOptionLevel =
  | "municipality"
  | "prefecture"
  | "county_city"
  | "province_direct"
  | "special";

export interface CityOption {
  code: string;
  /** 传给规划/12306 的简洁名称，例如“北京”“杭州”。 */
  name: string;
  /** 官方行政区划全称，例如“北京市”“杭州市”。 */
  officialName: string;
  provinceName: string;
  region: string;
  level: CityOptionLevel;
  officialCode: boolean;
  aliases: string[];
  areas: AreaOption[];
  /** 搜索命中下属区县时，用于在结果中解释匹配原因并预选该区县。 */
  matchedArea?: AreaOption;
}

type MainlandRow = [string, string];
const MAINLAND_ROWS = divisionData.mainland as MainlandRow[];
const MUNICIPALITY_CODES = new Set(["110000", "120000", "310000", "500000"]);
const SPECIAL_PROVINCE_CODES = new Set(["710000", "810000", "820000"]);

const CURATED_ALIASES: Record<string, string[]> = {
  北京: ["beijing", "bj"], 天津: ["tianjin", "tj"], 上海: ["shanghai", "sh"],
  重庆: ["chongqing", "cq"], 石家庄: ["shijiazhuang", "sjz"], 太原: ["taiyuan", "ty"],
  呼和浩特: ["huhehaote", "hhht"], 沈阳: ["shenyang", "sy"], 大连: ["dalian", "dl"],
  长春: ["changchun", "cc"], 哈尔滨: ["haerbin", "heb"], 南京: ["nanjing", "nj"],
  杭州: ["hangzhou", "hz"], 宁波: ["ningbo", "nb"], 温州: ["wenzhou", "wz"],
  苏州: ["suzhou", "sz"], 无锡: ["wuxi", "wx"], 合肥: ["hefei", "hf"],
  福州: ["fuzhou", "fz"], 厦门: ["xiamen", "xm"], 南昌: ["nanchang", "nc"],
  济南: ["jinan", "jn"], 青岛: ["qingdao", "qd"], 郑州: ["zhengzhou", "zz"],
  武汉: ["wuhan", "wh"], 长沙: ["changsha", "cs"], 广州: ["guangzhou", "gz"],
  深圳: ["shenzhen", "sz"], 珠海: ["zhuhai", "zh"], 南宁: ["nanning", "nn"],
  桂林: ["guilin", "gl"], 海口: ["haikou", "hk"], 三亚: ["sanya", "sy"],
  成都: ["chengdu", "cd"], 贵阳: ["guiyang", "gy"], 昆明: ["kunming", "km"],
  拉萨: ["lasa", "ls"], 西安: ["xian", "xa"], 兰州: ["lanzhou", "lz"],
  西宁: ["xining", "xn"], 银川: ["yinchuan", "yc"], 乌鲁木齐: ["wulumuqi", "wlmq"],
  香港: ["xianggang", "hongkong", "hk"], 澳门: ["aomen", "macao", "macau", "am"],
  台北: ["taibei", "taipei", "tb"], 高雄: ["gaoxiong", "kaohsiung", "gx"],
};

function shortName(officialName: string): string {
  return officialName
    .replace(/特别行政区$/u, "")
    .replace(/地区$/u, "")
    .replace(/盟$/u, "")
    .replace(/市$/u, "");
}

function aliasesFor(name: string, officialName: string): string[] {
  return [...new Set([name, officialName, ...(CURATED_ALIASES[name] ?? [])])];
}

function area(code: string, name: string, officialCode = true): AreaOption {
  return { code, name, officialCode };
}

function mainlandOptions(): CityOption[] {
  const provinces = MAINLAND_ROWS.filter(
    ([code]) => code.endsWith("0000") && !SPECIAL_PROVINCE_CODES.has(code),
  );
  const prefectures = MAINLAND_ROWS.filter(
    ([code]) => !code.endsWith("0000") && code.endsWith("00"),
  );
  const counties = MAINLAND_ROWS.filter(([code]) => !code.endsWith("00"));
  const prefectureByCode = new Map(prefectures);
  const provinceByPrefix = new Map(provinces.map(([code, name]) => [code.slice(0, 2), name]));
  const out = new Map<string, CityOption>();

  for (const [provinceCode, provinceName] of provinces) {
    if (!MUNICIPALITY_CODES.has(provinceCode)) continue;
    const children = counties
      .filter(([code]) => code.startsWith(provinceCode.slice(0, 2)))
      .map(([code, name]) => area(code, name));
    const name = shortName(provinceName);
    out.set(provinceCode, {
      code: provinceCode, name, officialName: provinceName, provinceName,
      region: "直辖市", level: "municipality", officialCode: true,
      aliases: aliasesFor(name, provinceName), areas: children,
    });
  }

  for (const [code, officialName] of prefectures) {
    const provinceName = provinceByPrefix.get(code.slice(0, 2));
    if (!provinceName) continue;
    const children = counties
      .filter(([countyCode]) => countyCode.slice(0, 4) === code.slice(0, 4))
      .map(([countyCode, countyName]) => area(countyCode, countyName));
    const name = shortName(officialName);
    out.set(code, {
      code, name, officialName, provinceName, region: provinceName,
      level: "prefecture", officialCode: true,
      aliases: aliasesFor(name, officialName), areas: children,
    });
  }

  for (const [code, officialName] of counties) {
    const provinceName = provinceByPrefix.get(code.slice(0, 2));
    if (!provinceName || MUNICIPALITY_CODES.has(`${code.slice(0, 2)}0000`)) continue;
    const parentCode = `${code.slice(0, 4)}00`;
    const parentName = prefectureByCode.get(parentCode);
    const isCountyCity = officialName.endsWith("市");
    const isProvinceDirect = !parentName;
    if (!isCountyCity && !isProvinceDirect) continue;

    const name = shortName(officialName);
    out.set(code, {
      code, name, officialName, provinceName,
      region: parentName ? `${provinceName} · ${parentName}` : `${provinceName} · 省直辖`,
      level: isCountyCity ? "county_city" : "province_direct",
      officialCode: true, aliases: aliasesFor(name, officialName), areas: [],
    });
  }

  return [...out.values()];
}

function specialOptions(): CityOption[] {
  const hongKongAreas = divisionData.special.hongKong.map((name, index) =>
    area(`HK-${String(index + 1).padStart(2, "0")}`, name, false));
  const macaoAreas = divisionData.special.macao.map((name, index) =>
    area(`MO-${String(index + 1).padStart(2, "0")}`, name, false));

  const out: CityOption[] = [
    {
      code: "810000", name: "香港", officialName: "香港特别行政区",
      provinceName: "香港特别行政区", region: "特别行政区", level: "special",
      officialCode: true, aliases: aliasesFor("香港", "香港特别行政区"), areas: hongKongAreas,
    },
    {
      code: "820000", name: "澳门", officialName: "澳门特别行政区",
      provinceName: "澳门特别行政区", region: "特别行政区", level: "special",
      officialCode: true, aliases: aliasesFor("澳门", "澳门特别行政区"), areas: macaoAreas,
    },
  ];

  Object.entries(divisionData.special.taiwan).forEach(([officialName, names], cityIndex) => {
    const name = shortName(officialName);
    const code = `TW-${String(cityIndex + 1).padStart(2, "0")}`;
    out.push({
      code, name, officialName, provinceName: "台湾省", region: "台湾省",
      level: "special", officialCode: false, aliases: aliasesFor(name, officialName),
      areas: names.map((areaName, areaIndex) =>
        area(`${code}-${String(areaIndex + 1).padStart(2, "0")}`, areaName, false)),
    });
  });

  return out;
}

export const CITY_OPTIONS: CityOption[] = [...mainlandOptions(), ...specialOptions()]
  .sort((a, b) => a.code.localeCompare(b.code));

const CITY_BY_CODE = new Map(CITY_OPTIONS.map((city) => [city.code, city]));

export const MAINLAND_COUNTY_CODES = MAINLAND_ROWS
  .filter(([code]) => !code.endsWith("00"))
  .map(([code]) => code);

export const ADMIN_DIVISION_METADATA = divisionData.metadata;

export const ADMIN_DIVISION_STATS = {
  ...divisionData.metadata.counts,
  selectableCities: CITY_OPTIONS.length,
  selectableAreas: CITY_OPTIONS.reduce((sum, city) => sum + city.areas.length, 0),
};

export function getCityByCode(code: string): CityOption | undefined {
  return CITY_BY_CODE.get(code);
}

export function findCity(value: string): CityOption | undefined {
  const query = value.trim().toLowerCase();
  if (!query) return undefined;
  return CITY_OPTIONS.find((city) =>
    city.name.toLowerCase() === query
    || city.officialName.toLowerCase() === query
    || city.aliases.some((alias) => alias.toLowerCase() === query));
}

/**
 * 目的地选择器的第一级行政区。
 *
 * 县级市已经包含在所属地级行政区的 areas 中，不应同时出现在第一级菜单。
 * 省直辖县级行政区没有可用的地级父节点，只能作为行政区划特例保留在一级。
 */
export const ADMINISTRATIVE_CITY_OPTIONS = CITY_OPTIONS.filter(
  (city) => city.level !== "county_city",
);

/** 按第一级行政区或其下属县级行政区精确解析输入。 */
export function findAdministrativeCity(value: string): CityOption | undefined {
  const query = value.trim().toLowerCase();
  if (!query) return undefined;
  const exact = ADMINISTRATIVE_CITY_OPTIONS.find((city) =>
    city.name.toLowerCase() === query
    || city.officialName.toLowerCase() === query
    || city.aliases.some((alias) => alias.toLowerCase() === query));
  if (exact) return exact;

  for (const city of ADMINISTRATIVE_CITY_OPTIONS) {
    const matchedArea = city.areas.find((candidate) => candidate.name.toLowerCase() === query);
    if (matchedArea) return { ...city, matchedArea };
  }
  return undefined;
}

function textScore(value: string, query: string): number {
  const lower = value.toLowerCase();
  if (lower === query) return 100;
  if (lower.startsWith(query)) return 70;
  if (lower.includes(query)) return 40;
  return -1;
}

function searchCityOptions(
  options: CityOption[],
  query: string,
  limit: number,
  includeAreaMatches: boolean,
): CityOption[] {
  const q = query.trim().toLowerCase();
  if (!q) return options.slice(0, limit);

  const scored: { city: CityOption; score: number }[] = [];
  for (const city of options) {
    let score = Math.max(
      ...[city.name, city.officialName, city.provinceName, ...city.aliases]
        .map((value) => textScore(value, q)),
    );
    let matchedArea: AreaOption | undefined;
    if (includeAreaMatches) {
      for (const candidate of city.areas) {
        const candidateScore = textScore(candidate.name, q);
        if (candidateScore >= 0 && candidateScore + 5 > score) {
          score = candidateScore + 5;
          matchedArea = candidate;
        }
      }
    }
    if (score >= 0) scored.push({ city: matchedArea ? { ...city, matchedArea } : city, score });
  }

  scored.sort((a, b) =>
    b.score - a.score
    || a.city.officialName.localeCompare(b.city.officialName, "zh-CN"));
  return scored.slice(0, limit).map(({ city }) => city);
}

/** 按正式名称、常用简称、常用拼音和下属区县模糊匹配。 */
export function searchCities(query: string, limit = 12, includeAreaMatches = true): CityOption[] {
  return searchCityOptions(CITY_OPTIONS, query, limit, includeAreaMatches);
}

/** 目的地一级菜单只返回地级行政区（以及无地级父节点的行政区划特例）。 */
export function searchAdministrativeCities(
  query: string,
  limit = 12,
  includeAreaMatches = true,
): CityOption[] {
  return searchCityOptions(ADMINISTRATIVE_CITY_OPTIONS, query, limit, includeAreaMatches);
}

export function geocodeScope(cityCode: string | undefined, areaName: string): string {
  const city = cityCode ? getCityByCode(cityCode) : undefined;
  if (!city) return areaName;
  return `${city.provinceName}${city.officialName}${areaName}`;
}
