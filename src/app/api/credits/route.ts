import { requireUser } from "@/lib/auth/session";
import { getAccount, listLedger } from "@/lib/credits/ledger";
import { errorResponse } from "@/lib/errors";

const TYPE_LABEL: Record<string, string> = {
  grant: "赠送", redeem: "兑换码", purchase: "充值",
  reserve: "冻结", settle: "消费", release: "退回",
  refund: "退款", chargeback: "拒付",
};

export async function GET() {
  try {
    const user = await requireUser();
    const account = getAccount(user.id);
    return Response.json({
      available: account.available,
      reserved: account.reserved,
      ledger: listLedger(user.id, 100).map((row) => ({
        id: row.id,
        type: row.type,
        typeLabel: TYPE_LABEL[row.type] ?? row.type,
        availableDelta: row.available_delta,
        reservedDelta: row.reserved_delta,
        availableAfter: row.available_after,
        referenceType: row.reference_type,
        referenceId: row.reference_id,
        metadata: JSON.parse(row.metadata) as Record<string, unknown>,
        createdAt: row.created_at,
      })),
    });
  } catch (err) {
    return errorResponse(err);
  }
}
