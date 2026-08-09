import { all, get, run, tx } from "@/lib/db";

/**
 * 未确认就离开 = 当作没开过。
 *
 * ★★ 整个模块只靠**一条**谓词，而且它和 `lockedMysteryTripId` 完全一致：
 *
 *      确认过交通  或  开过任何一个盒子   →  已投入，永远不删
 *
 *   两边分别说明为什么：
 *
 *   · 开盒瞬间是 Discovery Hit 被真实测量的唯一时刻，那条反馈
 *     （什么样的人、对什么样的 Experience、在付出什么代价时会心动）
 *     是这个产品最贵的数据。任何「清理」都不许碰它。
 *
 *   · 反过来，既没确认、也没开过的草稿里，**不存在任何用户做出过的选择** ——
 *     那只是系统替他抽了一次。把它留在库里，会让「我没开过」这句话变成假话：
 *     行程列表里冒出一条他不认识的记录，普通行程还会被它继续遮蔽。
 *
 * ★ 为什么是「删」不是「标记为已放弃」：
 *   标记之后行还在，列表里就会长出一排「已放弃」。用户要的是没痕迹，
 *   不是有痕迹但写着放弃。
 */

export type DiscardOutcome =
  | "discarded"  // 是草稿，已删干净
  | "committed"  // 已确认或已开盒，按约定保留
  | "missing";   // 不存在或不属于这个用户

/** 已确认交通 或 开过盒 —— 与 lockedMysteryTripId 同一条谓词。 */
const TRIP_COMMITTED = `
  exists (select 1 from mystery_transport_state s
           where s.trip_id = mystery_trips.id and s.confirmed_at is not null)
  or exists (select 1 from mystery_boxes b
              where b.trip_id = mystery_trips.id and b.opened_at is not null)`;

function deleteTrip(tripId: string): void {
  // ★ node:sqlite 默认开启 foreign_keys（和 sqlite3 CLI 的默认值相反），
  //   级联其实会生效。但正确性不该寄托在一个「跟标准默认相反」的隐式行为上 ——
  //   显式删子表，成本为零。
  run("delete from mystery_boxes where trip_id = ?", tripId);
  run("delete from mystery_transport_state where trip_id = ?", tripId);
  run("delete from mystery_trips where id = ?", tripId);
}

/**
 * 丢弃某一份盲盒草稿。已确认或已开盒的原样保留。
 *
 * 同时覆盖两种盲盒：交通盲盒试玩（mystery_transport_trials）与
 * 由已有行程生成的完整盲盒（mystery_trips）。
 */
export function discardMysteryDraft(userId: string, id: string): DiscardOutcome {
  return tx(() => {
    const trial = get<{ confirmed_at: string | null }>(
      "select confirmed_at from mystery_transport_trials where id = ? and user_id = ?",
      id, userId,
    );
    if (trial) {
      if (trial.confirmed_at) return "committed";
      // ★ 条件重复写进 where —— 事务里再查一次也可能与并发的确认擦身而过，
      //   让数据库来做最后一道判定，而不是相信刚才读到的那一行。
      const changes = Number(run(
        `delete from mystery_transport_trials
          where id = ? and user_id = ? and confirmed_at is null`,
        id, userId,
      ).changes);
      return changes > 0 ? "discarded" : "committed";
    }

    const trip = get<{ id: string; committed: number }>(
      `select id, (${TRIP_COMMITTED}) committed
         from mystery_trips where id = ? and user_id = ?`,
      id, userId,
    );
    if (!trip) return "missing";
    if (trip.committed) return "committed";
    deleteTrip(trip.id);
    return "discarded";
  });
}

/**
 * 清掉这个用户所有的盲盒草稿。
 *
 * ★ 挂在「用户回到盲盒列表」这个动作上：他既然在看列表，就不在确认流程里了。
 *   浏览器后退、点导航、直接改地址栏 —— 所有绕开「返回」按钮的路径都被这一步兜住，
 *   而且不需要 pagehide/sendBeacon。
 *
 * ★ 特意**不**用 pagehide + sendBeacon：那条路径连刷新页面也会触发，
 *   用户按个 F5 草稿就没了，刷新完直接 404。惰性清扫没有这个问题。
 */
export function discardMysteryDrafts(userId: string): number {
  return tx(() => {
    let removed = Number(run(
      "delete from mystery_transport_trials where user_id = ? and confirmed_at is null",
      userId,
    ).changes);

    const drafts = all<{ id: string }>(
      `select id from mystery_trips
        where user_id = ? and not (${TRIP_COMMITTED})`,
      userId,
    );
    for (const { id } of drafts) {
      deleteTrip(id);
      removed++;
    }
    return removed;
  });
}
