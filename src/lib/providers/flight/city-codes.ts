/**
 * 城市 → IATA 城市代码。VariFlight 的 depcity/arrcity 用的是城市码
 * （多机场城市用聚合码，如北京 BJS 覆盖 PEK/PKX，上海 SHA 覆盖 SHA/PVG）。
 *
 * 没收录 = 该城市没有可直接查询的民航城市码（如苏州）。交通策略可再基于
 * 已知坐标寻找距离受限的邻近机场，但不能凭名称猜机场代码。
 */
export const CITY_IATA: Record<string, string> = {
  北京: "BJS", 上海: "SHA", 广州: "CAN", 深圳: "SZX", 成都: "CTU",
  杭州: "HGH", 西安: "SIA", 重庆: "CKG", 昆明: "KMG", 南京: "NKG",
  天津: "TSN", 青岛: "TAO", 厦门: "XMN", 长沙: "CSX", 武汉: "WUH",
  郑州: "CGO", 三亚: "SYX", 海口: "HAK", 大连: "DLC", 沈阳: "SHE",
  哈尔滨: "HRB", 长春: "CGQ", 济南: "TNA", 福州: "FOC", 贵阳: "KWE",
  南宁: "NNG", 兰州: "LHW", 乌鲁木齐: "URC", 拉萨: "LXA", 西宁: "XNN",
  银川: "INC", 呼和浩特: "HET", 太原: "TYN", 合肥: "HFE", 南昌: "KHN",
  温州: "WNZ", 宁波: "NGB", 无锡: "WUX", 珠海: "ZUH", 桂林: "KWL",
  丽江: "LJG", 大理: "DLU", 张家界: "DYG", 敦煌: "DNH", 喀什: "KHG",
  // 县级行政区内的运输机场；漠河古莲机场已列入民航局 2025-12-31 运输机场名录。
  漠河: "OHE",
  香港: "HKG", 澳门: "MFM", 台北: "TPE",
};

/** 城市名归一化后查表；查不到返回 null，代表该城市没有可选航班。 */
export function cityIataCode(cityName: string): string | null {
  const key = cityName.trim().replace(/\s+/g, "").replace(/[市省]$/u, "");
  return CITY_IATA[key] ?? null;
}

export function hasAirport(cityName: string): boolean {
  return cityIataCode(cityName) !== null;
}
