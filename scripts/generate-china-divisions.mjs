import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

/**
 * Build the checked-in city / county snapshot used by the form.
 *
 * Mainland records come from the 2025 National Place Name Database snapshot
 * mirrored by yescallop/areacodes.  The upstream commit is pinned so a rebuild
 * cannot silently change production data.  Hong Kong, Macao and Taiwan are
 * kept separately because the national six-digit table publishes only their
 * province-level placeholder codes.
 */

const AREACODES_COMMIT = "e2c2b2e1fb4ce1fb76e879aa0b80e229adaf950c";
const SPECIAL_COMMIT = "c49d495b40ac73eb1a66f6eeae5f8fd10696f035";
const AREACODES_URL = `https://raw.githubusercontent.com/yescallop/areacodes/${AREACODES_COMMIT}/data/2025.txt`;
const SPECIAL_URL = `https://raw.githubusercontent.com/modood/Administrative-divisions-of-China/${SPECIAL_COMMIT}/dist/HK-MO-TW.json`;

const OFFICIAL_SOURCES = {
  mainland: "https://dmfw.mca.gov.cn/",
  mainlandPolicy: "https://www.moj.gov.cn/pub/sfbgw/flfggz/flfggzbmgz/202512/t20251204_528920.html",
  hongKong: "https://www.had.gov.hk/chs/18_districts/my_map.htm",
  macao: "https://www.dscc.gov.mo/zh-hans/geo_statistic_web2.html",
  taiwan: "https://data.gov.tw/dataset/102011",
};

function getViaGh(apiPath) {
  return execFileSync(
    "gh",
    ["api", apiPath, "-H", "Accept: application/vnd.github.raw+json"],
    { encoding: "utf8", maxBuffer: 10 * 1024 * 1024 },
  );
}

async function getText(url, apiPath) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
    return await response.text();
  } catch (error) {
    console.warn(`Direct download failed; falling back to gh CLI: ${error.message}`);
    return getViaGh(apiPath);
  }
}

function flatten(groups) {
  return Object.values(groups).flat();
}

const mainlandText = await getText(
  AREACODES_URL,
  `repos/yescallop/areacodes/contents/data/2025.txt?ref=${AREACODES_COMMIT}`,
);
const specialText = await getText(
  SPECIAL_URL,
  `repos/modood/Administrative-divisions-of-China/contents/dist/HK-MO-TW.json?ref=${SPECIAL_COMMIT}`,
);
const mirrorSpecial = JSON.parse(specialText);

const mainland = mainlandText
  .split(/\r?\n/u)
  .map((line) => line.trim())
  .filter(Boolean)
  .map((line) => {
    const match = /^(\d{6})\s+(.+)$/u.exec(line);
    if (!match) throw new Error(`Unrecognised administrative-division row: ${line}`);
    return [match[1], match[2]];
  });

const hongKong = flatten(mirrorSpecial["香港特别行政区"]);
const macao = [
  ...flatten(mirrorSpecial["澳门特别行政区"]),
  // The official DSCC table treats the Cotai reclamation zone separately
  // when reporting parish-area statistics.
  "路氹填海区",
];

const taiwan = mirrorSpecial["台湾省"];
// The mirror intentionally omitted the two offshore counties.  They are part
// of the NLSC API's 368 township/city/district total, so include them here.
taiwan["金门县"] = ["金城镇", "金沙镇", "金湖镇", "金宁乡", "烈屿乡", "乌坵乡"];
taiwan["连江县"] = ["南竿乡", "北竿乡", "莒光乡", "东引乡"];

const provinceRows = mainland.filter(([code]) => code.endsWith("0000"));
const prefectureRows = mainland.filter(([code]) => !code.endsWith("0000") && code.endsWith("00"));
const countyRows = mainland.filter(([code]) => !code.endsWith("00"));
const taiwanAreaCount = Object.values(taiwan).reduce((sum, names) => sum + names.length, 0);

if (hongKong.length !== 18) throw new Error(`Hong Kong district count is ${hongKong.length}, expected 18`);
if (taiwanAreaCount !== 368) throw new Error(`Taiwan township/city/district count is ${taiwanAreaCount}, expected 368`);
if (provinceRows.length !== 34) throw new Error(`Province-level count is ${provinceRows.length}, expected 34`);
if (prefectureRows.length < 330 || countyRows.length < 2_800) {
  throw new Error(`Mainland snapshot unexpectedly small: ${prefectureRows.length} prefecture, ${countyRows.length} county`);
}

const output = {
  metadata: {
    asOf: "2025-12-31",
    builtOn: "2026-08-08",
    scope: "民政部县级以上行政区划；港澳地方分区；台湾县市及乡镇市区",
    officialSources: OFFICIAL_SOURCES,
    mirrors: {
      mainland: { url: AREACODES_URL, commit: AREACODES_COMMIT, license: "CC0-1.0" },
      special: { url: SPECIAL_URL, commit: SPECIAL_COMMIT, license: "MIT" },
    },
    counts: {
      nationalProvinceRows: provinceRows.length,
      mainlandPrefectureRows: prefectureRows.length,
      mainlandCountyRows: countyRows.length,
      hongKongDistricts: hongKong.length,
      macaoParishAreas: macao.length,
      taiwanCountyCities: Object.keys(taiwan).length,
      taiwanTownshipCityDistricts: taiwanAreaCount,
    },
  },
  mainland,
  special: { hongKong, macao, taiwan },
};

const here = dirname(fileURLToPath(import.meta.url));
const destination = resolve(here, "../src/data/china-admin-divisions-2025.ts");
await mkdir(dirname(destination), { recursive: true });
await writeFile(
  destination,
  `// Generated by scripts/generate-china-divisions.mjs; do not edit by hand.\n`
    + `const data = ${JSON.stringify(output, null, 2)};\n\nexport default data;\n`,
  "utf8",
);
console.log(`Wrote ${destination}`);
console.log(JSON.stringify(output.metadata.counts, null, 2));
