import assert from "node:assert/strict";
import { test } from "node:test";
import {
  shouldExpandNearbyCities,
  verifyNearbyCitySuggestions,
} from "@/lib/pipeline/city-expansion";
import type { CityLocation } from "@/lib/providers/place";

const shanghai: CityLocation = {
  name: "上海",
  adcode: "310000",
  tier: "t1",
  location: { lng: 121.4737, lat: 31.2304 },
};

test("周边城市扩展必须由用户开启、仅限单一目的地且至少 5 天", () => {
  assert.equal(shouldExpandNearbyCities({
    allowNearbyCityExpansion: true,
    cities: [{ name: "上海", order: 0 }],
  }, 5), true);
  assert.equal(shouldExpandNearbyCities({
    allowNearbyCityExpansion: false,
    cities: [{ name: "上海", order: 0 }],
  }, 8), false);
  assert.equal(shouldExpandNearbyCities({
    allowNearbyCityExpansion: true,
    cities: [{ name: "上海", order: 0 }],
  }, 4), false);
  assert.equal(shouldExpandNearbyCities({
    allowNearbyCityExpansion: true,
    cities: [{ name: "上海", order: 0 }, { name: "苏州", order: 1 }],
  }, 8), false);
});

test("AI 周边城市建议必须通过官方城市、地理编码、去重和 350km 校验", async () => {
  const coordinates: Record<string, CityLocation> = {
    苏州: { name: "苏州", adcode: "320500", tier: "t2", location: { lng: 120.5853, lat: 31.2989 } },
    北京: { name: "北京", adcode: "110000", tier: "t1", location: { lng: 116.4074, lat: 39.9042 } },
  };
  const result = await verifyNearbyCitySuggestions({
    baseLocation: shanghai,
    suggestions: ["不存在的城市", "上海", "北京", "苏州", "苏州市"],
    excludedCodes: new Set(["310000"]),
    maxCities: 2,
    geocode: async (name) => {
      const location = coordinates[name];
      if (!location) throw new Error("unavailable");
      return location;
    },
  });

  assert.deepEqual(result.map((item) => item.city.name), ["苏州"]);
  assert.ok(result[0].distanceMeters > 0 && result[0].distanceMeters < 350_000);
});
