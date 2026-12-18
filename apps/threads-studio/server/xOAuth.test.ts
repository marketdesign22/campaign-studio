/**
 * X OAuth 2.0（PKCE）。実際の X API は呼ばず fetch を差し替える。
 *
 * - state は署名付きで改ざん・期限切れを拒否する
 * - code_verifier は state からは計算できない（サーバーの秘密鍵が要る）
 * - トークン交換は confidential client（Basic 認証）+ PKCE
 * - エラーにトークン・キーを含めない
 */
import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./_core/env", () => ({
  ENV: { cookieSecret: "test-jwt-secret-NEVER-LEAK", appUrl: "https://studio.example.com/", xClientId: "client-id-123", xClientSecret: "client-secret-NEVER-LEAK" },
}));

import { ENV } from "./_core/env";
import {
  buildXAuthorizeUrl, codeChallengeFor, codeVerifierFor, exchangeXCode, fetchXMe, isXConfigured, refreshXToken,
  revokeXToken, signXConnectState, verifyXConnectState, X_SCOPES, xRedirectUri, xTokenNeedsRefresh,
} from "./xOAuth";

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const NOW = new Date("2026-12-18T00:00:00Z");

beforeEach(() => { vi.stubGlobal("fetch", vi.fn()); });
afterEach(() => { vi.unstubAllGlobals(); });

describe("設定・URL", () => {
  it("キーがそろっていれば configured、コールバックは APP_URL + /api/x/callback", () => {
    expect(isXConfigured()).toBe(true);
    expect(xRedirectUri()).toBe("https://studio.example.com/api/x/callback");
  });

  it("認可URLに PKCE(S256)・スコープ・state を載せ、シークレットは載せない", async () => {
    const url = new URL(await buildXAuthorizeUrl(7));
    expect(url.origin + url.pathname).toBe("https://x.com/i/oauth2/authorize");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("client_id")).toBe("client-id-123");
    expect(url.searchParams.get("redirect_uri")).toBe("https://studio.example.com/api/x/callback");
    expect(url.searchParams.get("scope")).toBe(X_SCOPES.join(" "));
    expect(url.searchParams.get("scope")).toContain("offline.access");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    const { accountId, nonce } = await verifyXConnectState(url.searchParams.get("state")!);
    expect(accountId).toBe(7);
    expect(url.searchParams.get("code_challenge")).toBe(codeChallengeFor(codeVerifierFor(nonce)));
    expect(url.toString()).not.toContain("NEVER-LEAK");
    expect(url.toString()).not.toContain(codeVerifierFor(nonce));
  });

  it("キー未設定なら認可URLを作らない", async () => {
    const saved = ENV.xClientSecret;
    (ENV as { xClientSecret: string }).xClientSecret = "";
    try {
      expect(isXConfigured()).toBe(false);
      await expect(buildXAuthorizeUrl(1)).rejects.toThrow(/X_CLIENT_ID/);
    } finally {
      (ENV as { xClientSecret: string }).xClientSecret = saved;
    }
  });
});

describe("state と PKCE", () => {
  it("改ざん・期限切れの state を拒否する", async () => {
    const state = await signXConnectState(3);
    const [h, p, sig] = state.split(".");
    const tampered = `${h}.${Buffer.from(JSON.stringify({ purpose: "x-connect", accountId: 4, nonce: "n", exp: 9_999_999_999 })).toString("base64url")}.${sig}`;
    await expect(verifyXConnectState(tampered)).rejects.toThrow();
    expect(p).toBeTruthy();
    await expect(verifyXConnectState(await signXConnectState(3, -10))).rejects.toThrow();
  });

  it("verifier は nonce とサーバーの秘密鍵から決まり、RFC 7636 の形式を満たす", () => {
    const v = codeVerifierFor("nonce-1");
    expect(v).toBe(codeVerifierFor("nonce-1"));
    expect(v).not.toBe(codeVerifierFor("nonce-2"));
    expect(v).toMatch(/^[A-Za-z0-9_-]{43,128}$/);
    // 秘密鍵なしの単純なハッシュとは一致しない（state を見ただけでは作れない）
    expect(v).not.toBe(crypto.createHash("sha256").update("x-pkce:nonce-1").digest("base64url"));
    expect(codeChallengeFor(v)).toBe(crypto.createHash("sha256").update(v).digest("base64url"));
  });
});

describe("トークン交換・更新・失効", () => {
  it("認可コードを Basic 認証 + code_verifier で交換し、期限を計算する", async () => {
    vi.mocked(fetch).mockResolvedValue(json(200, { token_type: "bearer", access_token: "AT", refresh_token: "RT", expires_in: 7200, scope: "tweet.read tweet.write users.read media.write offline.access" }));
    const t = await exchangeXCode("the-code", "nonce-1", NOW);
    expect(t).toEqual({ accessToken: "AT", refreshToken: "RT", expiresAt: new Date(NOW.getTime() + 7_200_000), scopes: "tweet.read tweet.write users.read media.write offline.access" });
    const [url, init] = vi.mocked(fetch).mock.calls[0];
    expect(url).toBe("https://api.x.com/2/oauth2/token");
    expect((init!.headers as Record<string, string>).Authorization).toBe(`Basic ${Buffer.from("client-id-123:client-secret-NEVER-LEAK").toString("base64")}`);
    const body = new URLSearchParams(String(init!.body));
    expect(body.get("grant_type")).toBe("authorization_code");
    expect(body.get("code")).toBe("the-code");
    expect(body.get("code_verifier")).toBe(codeVerifierFor("nonce-1"));
    expect(body.get("redirect_uri")).toBe("https://studio.example.com/api/x/callback");
    expect(body.has("client_secret")).toBe(false);
  });

  it("失敗時の例外はステータスと X のエラー種別だけで、長いトークン状の文字列は伏せる", async () => {
    vi.mocked(fetch).mockResolvedValue(json(400, { error: "invalid_request", error_description: "Value passed for the token was invalid: abcdefghijklmnopqrstuvwxyz0123456789ABCDEF" }));
    const err = await exchangeXCode("c", "n").catch((e) => e as Error & { status: number });
    expect(err.status).toBe(400);
    expect(err.message).toContain("invalid_request");
    expect(err.message).not.toContain("abcdefghijklmnopqrstuvwxyz0123456789ABCDEF");
    expect(err.message).not.toContain("NEVER-LEAK");
  });

  it("access_token が無い応答はエラー", async () => {
    vi.mocked(fetch).mockResolvedValue(json(200, { token_type: "bearer" }));
    await expect(exchangeXCode("c", "n")).rejects.toThrow(/access_token/);
  });

  it("リフレッシュは refresh_token を送り、新しいリフレッシュトークンを返す", async () => {
    vi.mocked(fetch).mockResolvedValue(json(200, { access_token: "AT2", refresh_token: "RT2", expires_in: 7200 }));
    const t = await refreshXToken("RT", NOW);
    expect(t.refreshToken).toBe("RT2");
    const body = new URLSearchParams(String(vi.mocked(fetch).mock.calls[0][1]!.body));
    expect(body.get("grant_type")).toBe("refresh_token");
    expect(body.get("refresh_token")).toBe("RT");
  });

  it("失効はベストエフォート（通信失敗でも例外にしない）", async () => {
    vi.mocked(fetch).mockRejectedValue(new Error("network"));
    expect(await revokeXToken("RT")).toBe(false);
    vi.mocked(fetch).mockResolvedValue(json(200, { revoked: true }));
    expect(await revokeXToken("RT")).toBe(true);
  });

  it("users/me から ID（文字列）とユーザー名を取る", async () => {
    vi.mocked(fetch).mockResolvedValue(json(200, { data: { id: "1234567890123456789", username: "scsu_japan", name: "SCSU" } }));
    expect(await fetchXMe("AT")).toEqual({ id: "1234567890123456789", username: "scsu_japan" });
    expect((vi.mocked(fetch).mock.calls[0][1]!.headers as Record<string, string>).Authorization).toBe("Bearer AT");
  });

  it("期限の5分前を過ぎたら更新が必要", () => {
    expect(xTokenNeedsRefresh(new Date(NOW.getTime() + 10 * 60_000), NOW)).toBe(false);
    expect(xTokenNeedsRefresh(new Date(NOW.getTime() + 4 * 60_000), NOW)).toBe(true);
    expect(xTokenNeedsRefresh(null, NOW)).toBe(false);
  });
});
