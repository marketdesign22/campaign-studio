/**
 * X（旧Twitter）連携API。接続の土台のみ（投稿・予約・分析はまだ無い）。
 *
 * - すべて accountProcedure。連携は選択中のクライアントアカウントに紐づく
 * - トークンは決して返さない（ユーザー名・連携日時・期限・スコープだけ）
 * - 連携リンクの発行と解除は管理者のみ
 */
import { TRPCError } from "@trpc/server";
import { deleteXConnection, getXConnection } from "../db";
import { buildXAuthorizeUrl, isXConfigured, revokeXToken, X_SCOPES, xRedirectUri } from "../xOAuth";
import { ENV } from "../_core/env";
import { accountProcedure } from "../accountScope";
import { router } from "../_core/trpc";

function requireAdmin(role: string) {
  if (role !== "admin") throw new TRPCError({ code: "FORBIDDEN", message: "X連携の変更は管理者のみ行えます。" });
}

export const xRouter = router({
  /** 設定状況と、選択中アカウントの連携状況 */
  status: accountProcedure.query(async ({ ctx }) => {
    const conn = await getXConnection(ctx.account.id);
    let callbackUrl: string | null = null;
    try { callbackUrl = xRedirectUri(); } catch { callbackUrl = null; }
    return {
      configured: isXConfigured(),
      appUrlConfigured: !!ENV.appUrl,
      /** X の開発者ポータルに登録するコールバックURL（APP_URL 未設定なら null） */
      callbackUrl,
      scopes: X_SCOPES,
      connection: conn
        ? {
            username: conn.xUsername,
            xUserId: conn.xUserId,
            connectedAt: conn.connectedAt,
            tokenExpiresAt: conn.tokenExpiresAt,
            hasRefreshToken: !!conn.refreshToken,
            scopes: conn.scopes ? conn.scopes.split(/\s+/).filter(Boolean) : [],
          }
        : null,
    };
  }),

  /** 選択中のクライアントアカウントに X を連携するためのリンク（7日間有効） */
  createConnectLink: accountProcedure.mutation(async ({ ctx }) => {
    requireAdmin(ctx.user.role);
    try {
      return { url: await buildXAuthorizeUrl(ctx.account.id) };
    } catch (e) {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: e instanceof Error ? e.message : "連携リンクを発行できませんでした。" });
    }
  }),

  /** 連携解除。X 側のトークンも失効させる（失敗しても解除は進める） */
  disconnect: accountProcedure.mutation(async ({ ctx }) => {
    requireAdmin(ctx.user.role);
    const conn = await getXConnection(ctx.account.id);
    if (!conn) return { ok: true, revoked: false };
    let revoked = false;
    if (isXConfigured()) {
      revoked = await revokeXToken(conn.refreshToken ?? conn.accessToken);
    }
    await deleteXConnection(ctx.account.id);
    return { ok: true, revoked };
  }),
});
