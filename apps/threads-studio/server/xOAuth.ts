/**
 * X（旧Twitter）OAuth 2.0（Authorization Code + PKCE、confidential client）。
 *
 * Threads 連携と同じく、運用者が「連携リンク」を発行し、クライアントがそれを開いて
 * X で許可すると、トークンがこのアプリに直接届く（パスワードを預からない）。
 *
 * - state は有効期限つきの署名済みJWT（どのクライアントアカウント向けか + nonce）
 * - PKCE の code_verifier は DB に置かず、サーバーの秘密鍵と nonce から HMAC で導く。
 *   state（URL に見える）から verifier は計算できないので、認可コードを横取りされても
 *   トークンに交換できない
 * - X_CLIENT_ID / X_CLIENT_SECRET が未設定の間は、どこにも通信しない
 * - エラーメッセージにトークンやキーを含めない
 *
 * 投稿・予約・分析はまだ実装していない（接続の土台のみ）。docs/x-integration.md 参照。
 */
import crypto from "node:crypto";
import { SignJWT, jwtVerify } from "jose";
import { ENV } from "./_core/env";

export const X_AUTHORIZE_URL = "https://x.com/i/oauth2/authorize";
export const X_TOKEN_URL = "https://api.x.com/2/oauth2/token";
export const X_REVOKE_URL = "https://api.x.com/2/oauth2/revoke";
export const X_ME_URL = "https://api.x.com/2/users/me";

/**
 * 要求するスコープ。投稿（tweet.write）・画像投稿（media.write）・自分の投稿と数値の閲覧
 * （tweet.read / users.read）・トークン更新（offline.access）。
 * 後から増やすと既存の連携は再連携が必要になるので、第1段階で使う分を最初から要求しておく。
 */
export const X_SCOPES = ["tweet.read", "tweet.write", "users.read", "media.write", "offline.access"];

const STATE_PURPOSE = "x-connect";
const STATE_TTL_SEC = 60 * 60 * 24 * 7;

export function isXConfigured(): boolean {
  return !!(ENV.xClientId && ENV.xClientSecret);
}

function secretKey(): Uint8Array {
  if (!ENV.cookieSecret) throw new Error("JWT_SECRET is not configured");
  return new TextEncoder().encode(ENV.cookieSecret);
}

export function xRedirectUri(): string {
  const base = ENV.appUrl.replace(/\/$/, "");
  if (!base) throw new Error("APP_URL が未設定です。Renderの環境変数にAPP_URLを設定してください。");
  return `${base}/api/x/callback`;
}

const base64url = (buf: Buffer) => buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** nonce から PKCE の code_verifier を導く（43文字の base64url。RFC 7636 の 43〜128文字を満たす） */
export function codeVerifierFor(nonce: string): string {
  if (!ENV.cookieSecret) throw new Error("JWT_SECRET is not configured");
  return base64url(crypto.createHmac("sha256", ENV.cookieSecret).update(`x-pkce:${nonce}`).digest());
}

/** S256 の code_challenge */
export function codeChallengeFor(verifier: string): string {
  return base64url(crypto.createHash("sha256").update(verifier).digest());
}

export async function signXConnectState(accountId: number, expiresInSec = STATE_TTL_SEC): Promise<string> {
  const nonce = base64url(crypto.randomBytes(16));
  return new SignJWT({ purpose: STATE_PURPOSE, accountId, nonce })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setExpirationTime(Math.floor(Date.now() / 1000) + expiresInSec)
    .sign(secretKey());
}

export async function verifyXConnectState(state: string): Promise<{ accountId: number; nonce: string }> {
  const { payload } = await jwtVerify(state, secretKey(), { algorithms: ["HS256"] });
  if (payload.purpose !== STATE_PURPOSE || !Number.isInteger(payload.accountId) || typeof payload.nonce !== "string") {
    throw new Error("invalid state");
  }
  return { accountId: payload.accountId as number, nonce: payload.nonce };
}

/** クライアントに渡す認可URL */
export async function buildXAuthorizeUrl(accountId: number): Promise<string> {
  if (!isXConfigured()) throw new Error("X_CLIENT_ID / X_CLIENT_SECRET が未設定です。Renderの環境変数に設定してください。");
  const state = await signXConnectState(accountId);
  const { nonce } = await verifyXConnectState(state);
  const url = new URL(X_AUTHORIZE_URL);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", ENV.xClientId);
  url.searchParams.set("redirect_uri", xRedirectUri());
  url.searchParams.set("scope", X_SCOPES.join(" "));
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", codeChallengeFor(codeVerifierFor(nonce)));
  url.searchParams.set("code_challenge_method", "S256");
  return url.toString();
}

function basicAuth(): string {
  return `Basic ${Buffer.from(`${encodeURIComponent(ENV.xClientId)}:${encodeURIComponent(ENV.xClientSecret)}`).toString("base64")}`;
}

/** X の失敗応答を、トークン・キーを含まない短い例外にする（本文は分類用に先頭だけ） */
async function xError(label: string, res: Response): Promise<Error & { status: number }> {
  let detail = "";
  try {
    const body = (await res.text()).slice(0, 300);
    try {
      const parsed = JSON.parse(body) as { error?: unknown; error_description?: unknown; title?: unknown; detail?: unknown };
      detail = [parsed.error, parsed.error_description, parsed.title, parsed.detail].filter((x) => typeof x === "string").join(": ");
    } catch {
      detail = body;
    }
  } catch {
    /* status だけで十分 */
  }
  const safe = detail.replace(/[A-Za-z0-9_-]{32,}/g, "***").slice(0, 160);
  return Object.assign(new Error(`${label} failed (${res.status})${safe ? `: ${safe}` : ""}`), { status: res.status });
}

export type XTokens = { accessToken: string; refreshToken: string | null; expiresAt: Date | null; scopes: string | null };

function parseTokens(data: { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown; scope?: unknown }, now: Date): XTokens {
  if (typeof data.access_token !== "string" || !data.access_token) throw new Error("X token response had no access_token");
  return {
    accessToken: data.access_token,
    refreshToken: typeof data.refresh_token === "string" ? data.refresh_token : null,
    expiresAt: typeof data.expires_in === "number" ? new Date(now.getTime() + data.expires_in * 1000) : null,
    scopes: typeof data.scope === "string" ? data.scope.slice(0, 255) : null,
  };
}

/** 認可コード → トークン */
export async function exchangeXCode(code: string, nonce: string, now: Date = new Date()): Promise<XTokens> {
  const res = await fetch(X_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: basicAuth() },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: xRedirectUri(),
      code_verifier: codeVerifierFor(nonce),
      client_id: ENV.xClientId,
    }).toString(),
  });
  if (!res.ok) throw await xError("X token exchange", res);
  return parseTokens(await res.json(), now);
}

/** リフレッシュトークン → 新しいトークン（X はリフレッシュトークンも毎回入れ替わる） */
export async function refreshXToken(refreshToken: string, now: Date = new Date()): Promise<XTokens> {
  const res = await fetch(X_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: basicAuth() },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken, client_id: ENV.xClientId }).toString(),
  });
  if (!res.ok) throw await xError("X token refresh", res);
  return parseTokens(await res.json(), now);
}

/** トークンの失効（ベストエフォート。失敗しても連携解除自体は進める） */
export async function revokeXToken(token: string): Promise<boolean> {
  try {
    const res = await fetch(X_REVOKE_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: basicAuth() },
      body: new URLSearchParams({ token, client_id: ENV.xClientId }).toString(),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/** 連携したアカウントの ID とユーザー名（id は文字列で返るので丸めの心配はない） */
export async function fetchXMe(accessToken: string): Promise<{ id: string; username: string | null }> {
  const res = await fetch(X_ME_URL, { headers: { Authorization: `Bearer ${accessToken}` } });
  if (!res.ok) throw await xError("X users/me", res);
  const data = (await res.json()) as { data?: { id?: unknown; username?: unknown } };
  if (typeof data.data?.id !== "string") throw new Error("X users/me returned no id");
  return { id: data.data.id, username: typeof data.data.username === "string" ? data.data.username : null };
}

/** 期限の5分前を過ぎていたら更新が必要 */
export function xTokenNeedsRefresh(expiresAt: Date | null, now: Date = new Date()): boolean {
  if (!expiresAt) return false;
  return expiresAt.getTime() - now.getTime() < 5 * 60_000;
}
