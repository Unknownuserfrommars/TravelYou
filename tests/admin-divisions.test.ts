import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ADMIN_DIVISION_METADATA,
  ADMIN_DIVISION_STATS,
  ADMINISTRATIVE_CITY_OPTIONS,
  CITY_OPTIONS,
  MAINLAND_COUNTY_CODES,
  countyAdminTypeLabel,
  findAdministrativeCity,
  findAdministrativeLevelOne,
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
  assert.ok(ADMINISTRATIVE_CITY_OPTIONS.every((city) =>
    ["municipality", "prefecture", "province_direct", "special"].includes(city.level)));
  assert.equal(findAdministrativeLevelOne("义乌市"), undefined);
  assert.equal(findAdministrativeLevelOne("金华市")?.officialName, "金华市");

  const yiwu = findAdministrativeCity("义乌市");
  assert.equal(yiwu?.officialName, "金华市");
  assert.equal(yiwu?.matchedArea?.name, "义乌市");

  const linan = searchAdministrativeCities("临安区", 5, true)[0];
  assert.equal(linan?.officialName, "杭州市");
  assert.equal(linan?.matchedArea?.name, "临安区");
  assert.ok(searchAdministrativeCities("杭州").every((city) => !city.matchedArea));
});

test("城市框可搜索县级行政区并返回地级归属与行政区划代码", () => {
  const mohe = searchAdministrativeCities("漠河", 5, true)[0];
  assert.equal(mohe?.officialName, "大兴安岭地区");
  assert.equal(mohe?.provinceName, "黑龙江省");
  assert.equal(mohe?.code, "232700");
  assert.equal(mohe?.matchedArea?.name, "漠河市");
  assert.equal(mohe?.matchedArea?.code, "232701");
  assert.equal(countyAdminTypeLabel(mohe!.matchedArea!), "县级市");
});

test("所有县级行政区都只存在于目的地二级菜单", () => {
  const firstLevelCodes = new Set(ADMINISTRATIVE_CITY_OPTIONS.map((city) => city.code));
  const secondLevelCodes = new Set(ADMINISTRATIVE_CITY_OPTIONS.flatMap((city) =>
    city.areas.map((candidate) => candidate.code)));
  const missing = MAINLAND_COUNTY_CODES.filter((code) => !secondLevelCodes.has(code));

  assert.deepEqual(missing, [], `二级菜单缺少：${missing.join("、")}`);
  assert.ok(MAINLAND_COUNTY_CODES.every((code) => !firstLevelCodes.has(code)));
  assert.equal(countyAdminTypeLabel({ code: "330782", name: "义乌市", officialCode: true }), "县级市");
  assert.equal(
    countyAdminTypeLabel({ code: "330112", name: "临安区", officialCode: true }),
    "市辖区",
  );
});

test("港澳台地方单位按各自官方口径补齐", () => {
  assert.equal(findCity("香港")?.areas.length, 18);
  assert.equal(findCity("澳门")?.areas.length, 8);
  assert.equal(ADMIN_DIVISION_STATS.taiwanCountyCities, 22);
  assert.equal(ADMIN_DIVISION_STATS.taiwanTownshipCityDistricts, 368);
  assert.equal(findCity("台北")?.areas.length, 12);
  assert.equal(findCity("金门县")?.areas.length, 6);
});
