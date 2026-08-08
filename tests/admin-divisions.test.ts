import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ADMIN_DIVISION_METADATA,
  ADMIN_DIVISION_STATS,
  CITY_OPTIONS,
  MAINLAND_COUNTY_CODES,
  findAdministrativeCity,
  findCity,
  searchAdministrativeCities,
  searchCities,
} from "@/lib/cities";

test("行政区划快照固定到 2025-12-31 且记录数完整", () => {
  assert.equal(ADMIN_DIVISION_METADATA.asOf, "2025-12-31");
  assert.equal(ADMIN_DIVISION_STATS.nationalProvinceRows, 34);
  assert.equal(ADMIN_DIVISION_STATS.mainlandPrefectureRows, 333);
  assert.equal(ADMIN_DIVISION_STATS.mainlandCountyRows, 2845);
});

test("★ 每一个内地县级行政区都能从某个城市进入，省直辖单位也不漏", () => {
  const selectableCodes = new Set<string>();
  for (const city of CITY_OPTIONS) {
    if (/^\d{6}$/u.test(city.code)) selectableCodes.add(city.code);
    for (const child of city.areas) {
      if (/^\d{6}$/u.test(child.code)) selectableCodes.add(child.code);
    }
  }

  const missing = MAINLAND_COUNTY_CODES.filter((code) => !selectableCodes.has(code));
  assert.deepEqual(missing, [], `缺少县级行政区代码：${missing.join("、")}`);
});

test("直辖市、普通地级市和县级市均可选择", () => {
  assert.equal(findCity("北京")?.areas.length, 16);
  assert.ok(findCity("杭州")?.areas.some((area) => area.name === "临安区"));
  assert.equal(findCity("义乌")?.officialName, "义乌市");
  assert.equal(findCity("神农架林区")?.officialName, "神农架林区");
});

test("搜索区县会返回上级城市并预选命中的区县", () => {
  const result = searchCities("东城区", 5, true)[0];
  assert.equal(result.name, "北京");
  assert.equal(result.matchedArea?.name, "东城区");

  const cityOnly = searchCities("东城区", 5, false);
  assert.ok(cityOnly.every((city) => !city.matchedArea));
});

test("目的地一级菜单显示地级行政区，县级行政区归入第二级", () => {
  assert.ok(searchAdministrativeCities("").every((city) => city.level !== "county_city"));
  const yiwu = findAdministrativeCity("义乌市");
  assert.equal(yiwu?.officialName, "金华市");
  assert.equal(yiwu?.matchedArea?.name, "义乌市");

  const searched = searchAdministrativeCities("临安区", 5, true)[0];
  assert.equal(searched.officialName, "杭州市");
  assert.equal(searched.matchedArea?.name, "临安区");
});

test("港澳台地方单位按各自官方口径补齐", () => {
  assert.equal(findCity("香港")?.areas.length, 18);
  assert.equal(findCity("澳门")?.areas.length, 8);
  assert.equal(ADMIN_DIVISION_STATS.taiwanCountyCities, 22);
  assert.equal(ADMIN_DIVISION_STATS.taiwanTownshipCityDistricts, 368);
  assert.equal(findCity("台北")?.areas.length, 12);
  assert.equal(findCity("金门县")?.areas.length, 6);
});
