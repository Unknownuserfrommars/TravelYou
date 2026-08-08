import assert from "node:assert/strict";
import { test } from "node:test";
import {
  combineRailTransferTrains,
  parse12306TicketRows,
  parseStationDirectory,
  resolveStationCode,
  resolveCityStations,
  searchDirectTrains,
  selectFare,
  toPricedOption,
  type DirectTrain,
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

function verifiedTrain(
  trainNumber: string,
  fromStation: string,
  toStation: string,
  departTime: string,
  arriveTime: string,
  durationMinutes: number,
): DirectTrain {
  return {
    trainNumber,
    fromStation,
    toStation,
    departTime,
    arriveTime,
    durationMinutes,
    fares: [{ seatName: "二等座", priceCents: 20000, availability: "有", bookable: true }],
    fetchedAt: "2026-08-08T00:00:00.000Z",
  };
}

test("12306 station directory resolves city and exact station names", () => {
  const directory = parseStationDirectory(STATIONS);
  assert.equal(resolveStationCode(directory, "北京"), "BJP");
  assert.equal(resolveStationCode(directory, "上海市"), "SHH");
  assert.equal(resolveStationCode(directory, "上海虹桥站"), "AOH");
  assert.deepEqual(resolveCityStations(directory, "上海").map((station) => station.name), [
    "上海", "上海虹桥",
  ]);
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

test("rail transfer only combines verified same-day trains with a safe connection", () => {
  const first = verifiedTrain("G101", "苏州", "南京南", "08:00", "10:00", 120);
  const second = verifiedTrain("G202", "南京南", "合肥南", "10:30", "12:30", 120);
  const [itinerary] = combineRailTransferTrains([first], [second], "南京");

  assert.equal(itinerary.connectionMinutes, 30);
  assert.equal(itinerary.totalMinutes, 270);
  assert.equal(itinerary.transferType, "same-station");
  assert.equal(itinerary.first.trainNumber, "G101");
  assert.equal(itinerary.second.trainNumber, "G202");
});

test("rail transfer accepts cross-station at 2h and rejects shorter, excessive, and unverified-overnight combinations", () => {
  const first = verifiedTrain("G101", "苏州", "南京南", "08:00", "10:00", 120);
  const tooTight = verifiedTrain("G202", "南京南", "合肥南", "10:29", "12:29", 120);
  const tooLong = verifiedTrain("G203", "南京南", "合肥南", "17:00", "19:00", 120);
  const crossStation = verifiedTrain("G204", "南京", "合肥南", "11:00", "13:00", 120);
  const safeCrossStation = verifiedTrain("G206", "南京", "合肥南", "12:00", "14:00", 120);
  const overnightFirst = verifiedTrain("K1", "苏州", "南京南", "22:00", "01:00", 180);
  const nextMorning = verifiedTrain("G205", "南京南", "合肥南", "08:00", "10:00", 120);

  assert.deepEqual(combineRailTransferTrains([first], [tooTight], "南京"), []);
  assert.deepEqual(combineRailTransferTrains([first], [tooLong], "南京"), []);
  assert.deepEqual(combineRailTransferTrains([first], [crossStation], "南京"), []);
  assert.deepEqual(combineRailTransferTrains([overnightFirst], [nextMorning], "南京"), []);
  const [cross] = combineRailTransferTrains([first], [safeCrossStation], "南京");
  assert.equal(cross.transferType, "cross-station");
  assert.equal(cross.connectionMinutes, 120);
});
