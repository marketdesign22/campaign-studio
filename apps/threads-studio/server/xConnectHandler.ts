/**
 * X（旧Twitter）OAuth のコールバック。クライアントが X で許可した直後にここへ戻る（未ログインで到達する）。
 * state（署名済みJWT）が正しく、対象のクライアントアカウントが存在する場合だけ連携を保存する。
 * 画面・ログにトークンやキーは出さない。
 */
import type { Request, Response } from "express";
import { getAccountById, upsertXConnection } from "./db";
import { exchangeXCode, fetchXMe, verifyXConnectState } from "./xOAuth";

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function page(title: string, body: string, ok: boolean): string {
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
  body{font-family:system-ui,-apple-system,"Hiragino Sans","Noto Sans JP",sans-serif;
       margin:0;min-height:100vh;display:grid;place-items:center;background:#f6f6f4;color:#1c1c1c}
  .card{background:#fff;border-radius:16px;padding:40px 32px;max-width:420px;width:calc(100% - 32px);
        box-shadow:0 1px 3px rgba(0,0,0,.08);text-align:center}
  .mark{width:56px;height:56px;border-radius:50%;display:grid;place-items:center;margin:0 auto 20px;
        font-size:28px;background:${ok ? "#e7f6ec" : "#fdecec"}}
  h1{font-size:19px;margin:0 0 10px}
  p{font-size:14px;line-height:1.7;color:#555;margin:0}
</style></head><body><div class="card">
<div class="mark">${ok ? "✓" : "!"}</div><h1>${escapeHtml(title)}</h1><p>${escapeHtml(body)}</p>
</div></body></html>`;
}

export async function xConnectHandler(req: Request, res: Response) {
  const code = typeof req.query.code === "string" ? req.query.code : undefined;
  const state = typeof req.query.state === "string" ? req.query.state : undefined;

  if (typeof req.query.error === "string") {
    res.status(400).send(page("連携がキャンセルされました", "もう一度お試しいただくか、担当者にご連絡ください。", false));
    return;
  }
  if (!code || !state) {
    res.status(400).send(page("リンクが正しくありません", "担当者に新しい連携リンクの発行を依頼してください。", false));
    return;
  }

  let accountId: number;
  let nonce: string;
  try {
    ({ accountId, nonce } = await verifyXConnectState(state));
  } catch {
    res.status(400).send(page("リンクの有効期限が切れています", "担当者に新しい連携リンクの発行を依頼してください。", false));
    return;
  }

  try {
    const account = await getAccountById(accountId);
    if (!account) {
      res.status(400).send(page("連携先が見つかりません", "このリンクの対象アカウントは削除されています。担当者にご連絡ください。", false));
      return;
    }
    const tokens = await exchangeXCode(code, nonce);
    const me = await fetchXMe(tokens.accessToken);
    await upsertXConnection({
      accountId, xUserId: me.id, xUsername: me.username, accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken, tokenExpiresAt: tokens.expiresAt, scopes: tokens.scopes,
    });
    res.send(page("連携が完了しました", `${me.username ? `@${me.username} の` : ""}Xアカウントを「${account.name}」に連携しました。この画面は閉じていただいて大丈夫です。`, true));
  } catch (e) {
    // 例外メッセージは xOAuth 側でトークン・キーを伏せてある。ステータスだけ残す
    const status = (e as { status?: number } | null)?.status;
    console.warn(`[x-connect] failed for account ${accountId}${status ? ` (status ${status})` : ""}: ${e instanceof Error ? e.message.slice(0, 120) : "error"}`);
    res.status(400).send(page("連携に失敗しました", "時間をおいてもう一度お試しください。続く場合は担当者に新しい連携リンクの発行を依頼してください。", false));
  }
}
