/**
 * 城市候选表，供规划表单的下拉搜索使用。
 *
 * 这是「建议」不是「白名单」：配了高德 Key 后任何能被地理编码的城市都能用，
 * 所以输入框允许自由输入，表里只是把常见目的地放在手边。
 * pinyin / 缩写用于打字搜索（输入 beijing 或 bj 都能命中北京）。
 */

export interface CityOption {
  name: string;
  pinyin: string;
  abbr: string;
  region: string;
}

const RAW: [string, string, string, string][] = [
  // [城市, 拼音, 缩写, 地区]
  ["北京", "beijing", "bj", "华北"],
  ["天津", "tianjin", "tj", "华北"],
  ["石家庄", "shijiazhuang", "sjz", "华北"],
  ["太原", "taiyuan", "ty", "华北"],
  ["呼和浩特", "huhehaote", "hhht", "华北"],
  ["大同", "datong", "dt", "华北"],
  ["承德", "chengde", "cd", "华北"],
  ["秦皇岛", "qinhuangdao", "qhd", "华北"],

  ["上海", "shanghai", "sh", "华东"],
  ["杭州", "hangzhou", "hz", "华东"],
  ["南京", "nanjing", "nj", "华东"],
  ["苏州", "suzhou", "sz", "华东"],
  ["无锡", "wuxi", "wx", "华东"],
  ["宁波", "ningbo", "nb", "华东"],
  ["温州", "wenzhou", "wz", "华东"],
  ["合肥", "hefei", "hf", "华东"],
  ["黄山", "huangshan", "hs", "华东"],
  ["济南", "jinan", "jn", "华东"],
  ["青岛", "qingdao", "qd", "华东"],
  ["烟台", "yantai", "yt", "华东"],
  ["曲阜", "qufu", "qf", "华东"],
  ["扬州", "yangzhou", "yz", "华东"],
  ["绍兴", "shaoxing", "sx", "华东"],
  ["嘉兴", "jiaxing", "jx", "华东"],
  ["福州", "fuzhou", "fz", "华东"],
  ["厦门", "xiamen", "xm", "华东"],
  ["泉州", "quanzhou", "qz", "华东"],
  ["南昌", "nanchang", "nc", "华东"],
  ["景德镇", "jingdezhen", "jdz", "华东"],

  ["广州", "guangzhou", "gz", "华南"],
  ["深圳", "shenzhen", "sz", "华南"],
  ["珠海", "zhuhai", "zh", "华南"],
  ["桂林", "guilin", "gl", "华南"],
  ["南宁", "nanning", "nn", "华南"],
  ["海口", "haikou", "hk", "华南"],
  ["三亚", "sanya", "sy", "华南"],
  ["潮州", "chaozhou", "cz", "华南"],
  ["香港", "xianggang", "hk", "华南"],
  ["澳门", "aomen", "am", "华南"],

  ["武汉", "wuhan", "wh", "华中"],
  ["长沙", "changsha", "cs", "华中"],
  ["张家界", "zhangjiajie", "zjj", "华中"],
  ["凤凰", "fenghuang", "fh", "华中"],
  ["郑州", "zhengzhou", "zz", "华中"],
  ["洛阳", "luoyang", "ly", "华中"],
  ["开封", "kaifeng", "kf", "华中"],

  ["成都", "chengdu", "cd", "西南"],
  ["重庆", "chongqing", "cq", "西南"],
  ["昆明", "kunming", "km", "西南"],
  ["丽江", "lijiang", "lj", "西南"],
  ["大理", "dali", "dl", "西南"],
  ["香格里拉", "xianggelila", "xgll", "西南"],
  ["贵阳", "guiyang", "gy", "西南"],
  ["拉萨", "lasa", "ls", "西南"],
  ["九寨沟", "jiuzhaigou", "jzg", "西南"],
  ["乐山", "leshan", "ls", "西南"],

  ["西安", "xian", "xa", "西北"],
  ["兰州", "lanzhou", "lz", "西北"],
  ["敦煌", "dunhuang", "dh", "西北"],
  ["银川", "yinchuan", "yc", "西北"],
  ["西宁", "xining", "xn", "西北"],
  ["乌鲁木齐", "wulumuqi", "wlmq", "西北"],
  ["喀什", "kashi", "ks", "西北"],
  ["吐鲁番", "tulufan", "tlf", "西北"],

  ["沈阳", "shenyang", "sy", "东北"],
  ["大连", "dalian", "dl", "东北"],
  ["长春", "changchun", "cc", "东北"],
  ["哈尔滨", "haerbin", "heb", "东北"],
  ["延吉", "yanji", "yj", "东北"],
];

export const CITY_OPTIONS: CityOption[] = RAW.map(([name, pinyin, abbr, region]) => ({
  name, pinyin, abbr, region,
}));

/** 按名称 / 拼音 / 缩写模糊匹配，完全匹配和前缀匹配排在前面。 */
export function searchCities(query: string, limit = 12): CityOption[] {
  const q = query.trim().toLowerCase();
  if (!q) return CITY_OPTIONS.slice(0, limit);

  const scored: { city: CityOption; score: number }[] = [];
  for (const city of CITY_OPTIONS) {
    const haystacks = [city.name, city.pinyin, city.abbr];
    let score = -1;
    for (const h of haystacks) {
      const lower = h.toLowerCase();
      if (lower === q) { score = Math.max(score, 3); continue; }
      if (lower.startsWith(q)) { score = Math.max(score, 2); continue; }
      if (lower.includes(q)) { score = Math.max(score, 1); }
    }
    if (score >= 0) scored.push({ city, score });
  }
  scored.sort((a, b) => b.score - a.score || a.city.name.localeCompare(b.city.name, "zh"));
  return scored.slice(0, limit).map((s) => s.city);
}
