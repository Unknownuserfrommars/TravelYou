import assert from "node:assert/strict";
import { test } from "node:test";
import {
  parse12306TicketRows,
  parseStationDirectory,
  resolveStationCode,
  searchDirectTrains,
  selectFare,
  toPricedOption,
} from "@/lib/providers/train/12306";

const STATIONS = "var station_names ='"
  + "@bji|北京|BJP|beijing|bj|0|0000|北京|||"
  + "@shh|上海|SHH|shanghai|sh|0|0001|上海|||"
  + "@shq|上海虹桥|AOH|shanghaihongqiao|shhq|0|0002|上海|||';";

function ticketRow(): string {
  const values = Array.from({ length: 57 }, () => "");
  values[3] = "G1";
  values[6] = "BJP";
  values[7] = "AOH";
  values[8] = "08:00";
  values[9] = "12:30";
  values[10] = "04:30";
  values[30] = "有";
  values[31] = "2";
  values[39] = "O055300000M093300000";
  return values.join("|");
}

test("12306 station directory resolves city and exact station names", () => {
  const directory = parseStationDirectory(STATIONS);
  assert.equal(resolveStationCode(directory, "北京"), "BJP");
  assert.equal(resolveStationCode(directory, "上海市"), "SHH");
  assert.equal(resolveStationCode(directory, "上海虹桥站"), "AOH");
});

test("12306 ticket rows expose exact train, schedule, fare, and availability", () => {
  const [train] = parse12306TicketRows(
    [ticketRow()],
    { BJP: "北京", AOH: "上海虹桥" },
    "2026-08-08T00:00:00.000Z",
  );
  assert.equal(train.trainNumber, "G1");
  assert.equal(train.durationMinutes, 270);
  assert.deepEqual(selectFare(train, "balanced"), {
    seatName: "二等座", priceCents: 55300, availability: "有", bookable: true,
  });
  assert.equal(selectFare(train, "comfortable")?.seatName, "一等座");

  const option = toPricedOption(train, 2, "balanced");
  assert.equal(option?.providerRef, "G1");
  assert.deepEqual(option?.amount, { kind: "exact", cents: 110600 });
  assert.equal(option?.sourceType, "live");
});

test("train search follows the upstream 12306 request contract", async () => {
  const fakeFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url === "https://www.12306.cn/index/") {
      return new Response('<script src="../script/core/common/station_name.1.js"></script>');
    }
    if (url.endsWith("/script/core/common/station_name.1.js")) return new Response(STATIONS);
    if (url === "https://kyfw.12306.cn/otn/leftTicket/init") {
      return new Response(" var CLeftTicketUrl = 'leftTicket/queryG'", {
        headers: { "set-cookie": "JSESSIONID=test; Path=/; HttpOnly" },
      });
    }
    assert.match(url, /leftTicket\/queryG/);
    assert.match(url, /leftTicketDTO\.from_station=BJP/);
    assert.match(url, /leftTicketDTO\.to_station=SHH/);
    return Response.json({
      status: true,
      data: { result: [ticketRow()], map: { BJP: "北京", AOH: "上海虹桥" } },
    });
  };

  const trains = await searchDirectTrains({
    date: "2026-08-22", fromCity: "北京", toCity: "上海", limit: 3,
  }, fakeFetch);
  assert.equal(trains.length, 1);
  assert.equal(trains[0].trainNumber, "G1");
});

test("超出预售期返回 HTML 时按「查不到车次」处理，而不是抛 JSON 解析错误", async () => {
  // 12306 对预售期之外的日期会跳转到 HTML 错误页。
  // 用户提前三周规划是常态，这属于正常情况，不该让整条策略崩掉。
  const htmlFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url === "https://www.12306.cn/index/") {
      return new Response('<script src="../script/core/common/station_name.1.js"></script>');
    }
    if (url.endsWith("/script/core/common/station_name.1.js")) return new Response(STATIONS);
    if (url === "https://kyfw.12306.cn/otn/leftTicket/init") {
      return new Response(" var CLeftTicketUrl = 'leftTicket/queryG'", {
        headers: { "set-cookie": "JSESSIONID=test; Path=/; HttpOnly" },
      });
    }
    return new Response("<!DOCTYPE html><html><body>系统繁忙</body></html>", {
      headers: { "content-type": "text/html" },
    });
  };

  const trains = await searchDirectTrains({
    date: "2027-01-01", fromCity: "北京", toCity: "上海", limit: 3,
  }, htmlFetch);
  assert.deepEqual(trains, [], "应安静地返回空数组，交由上层退回估算");
});
