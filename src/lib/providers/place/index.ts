import { AmapPlaceProvider } from "./amap";
import { LocalSeedPlaceProvider } from "./local-seed";
import type { PlaceProvider } from "./types";

export * from "./types";

/**
 * 有高德 Key 就用高德，否则用离线种子数据。
 * 切换只靠环境变量，管线代码完全不感知（规格书 §11.4 的 Provider 抽象）。
 */
export function getPlaceProvider(): PlaceProvider {
  return process.env.AMAP_WEB_SERVICE_KEY?.trim()
    ? new AmapPlaceProvider()
    : new LocalSeedPlaceProvider();
}

export function isLivePlaceData(): boolean {
  return Boolean(process.env.AMAP_WEB_SERVICE_KEY?.trim());
}
