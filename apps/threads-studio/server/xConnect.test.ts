/**
 * X 連携のコールバックと API。DB と X API はモックする。
 *
 * - 正しい state のときだけ、その state が指すクライアントアカウントに保存する
 * - 画面・ログ・API 応答にトークンを出さない
 * - 連携リンクの発行・解除は管理者のみ
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./db", () => ({
  listAccounts: vi.fn(),
  getAccountById: vi.fn(),
  upsertXConnection: vi.fn(),
  getXConnection: vi.fn(),
  deleteXConnection: vi.fn(),
}));
vi.mock("./xOAuth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./xOAuth")>();
  return { ...actual, verifyXConnectState: vi.fn(), exchangeXCode: vi.fn(), fetchXMe: vi.fn(), revokeXToken: vi.fn(), buildXAuthorizeUrl: vi.fn(), isXConfigured: vi.fn(), xRedirectUri: vi.fn() };
});

import * as db from "./db";
import * as xo from "./xOAuth";
import { xConnectHandler } from "./xConnectHandler";

const ACCESS = "ACCESS-TOKEN-NEVER-LEAK";
const REFRESH = "REFRESH-TOKEN-NEVER-LEAK";
function account(id: number, name: string) {
  return {
    id, name, threadsUserId: `u${id}`, threadsAccessToken: "THREADS-NEVER-LEAK", tokenRefreshedAt: null, tokenExpiresAt: null,
    morningHour: 8, morningMinute: 0, eveningHour: 18, eveningMinute: 0, timezone: "JP" as const, slots: null, active: true,
    lastReplyFetchAt: null, lastReplyFetchError: null, threadsUsername: null, createdAt: new Date(), updatedAt: new Date(),
  };
}
function fakeRes() {
  const res = { statusCode: 200, body: "", status(c: number) { this.statusCode = c; return this; }, send(b: string) { this.body = b; return this; } };
  return res;
}
const req = (query: Record<string, string>) => ({ query }) as never;

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.mocked(db.listAccounts).mockResolvedValue([account(1, "SCSU.Japan"), account(2, "creaw.usa")] as never);
  vi.mocked(db.getAccountById).mockImplementation(async (id) => (id === 2 ? account(2, "creaw.usa") : undefined) as never);
});

describe("xConnectHandler", () => {
  it("正しい state なら、そのアカウントに X 連携を保存し、完了画面にトークンを出さない", async () => {
    vi.mocked(xo.verifyXConnectState).mockResolvedValue({ accountId: 2, nonce: "n" });
    vi.mocked(xo.exchangeXCode).mockResolvedValue({ accessToken: ACCESS, refreshToken: REFRESH, expiresAt: new Date("2026-12-18T02:00:00Z"), scopes: "tweet.read tweet.write" });
    vi.mocked(xo.fetchXMe).mockResolvedValue({ id: "999", username: "creaw_usa" });
    const res = fakeRes();
    await xConnectHandler(req({ code: "c", state: "s" }), res as never);
    expect(res.statusCode).toBe(200);
    expect(xo.exchangeXCode).toHaveBeenCalledWith("c", "n");
    expect(db.upsertXConnection).toHaveBeenCalledWith({
      accountId: 2, xUserId: "999", xUsername: "creaw_usa", accessToken: ACCESS, refreshToken: REFRESH,
      tokenExpiresAt: new Date("2026-12-18T02:00:00Z"), scopes: "tweet.read tweet.write",
    });
    expect(res.body).toContain("@creaw_usa");
    expect(res.body).toContain("creaw.usa");
    expect(res.body).not.toContain("NEVER-LEAK");
  });

  it("キャンセル・パラメータ不足・不正な state は保存せずエラー画面", async () => {
    for (const q of [{ error: "access_denied" }, { code: "c" }, { state: "s" }]) {
      const res = fakeRes();
      await xConnectHandler(req(q), res as never);
      expect(res.statusCode).toBe(400);
    }
    vi.mocked(xo.verifyXConnectState).mockRejectedValue(new Error("JWTExpired"));
    const res = fakeRes();
    await xConnectHandler(req({ code: "c", state: "bad" }), res as never);
    expect(res.statusCode).toBe(400);
    expect(res.body).toContain("有効期限");
    expect(xo.exchangeXCode).not.toHaveBeenCalled();
    expect(db.upsertXConnection).not.toHaveBeenCalled();
  });

  it("対象アカウントが削除済みなら交換せずエラー", async () => {
    vi.mocked(xo.verifyXConnectState).mockResolvedValue({ accountId: 99, nonce: "n" });
    const res = fakeRes();
    await xConnectHandler(req({ code: "c", state: "s" }), res as never);
    expect(res.statusCode).toBe(400);
    expect(xo.exchangeXCode).not.toHaveBeenCalled();
  });

  it("交換に失敗したら保存せず、画面に詳細を出さない", async () => {
    vi.mocked(xo.verifyXConnectState).mockResolvedValue({ accountId: 2, nonce: "n" });
    vi.mocked(xo.exchangeXCode).mockRejectedValue(Object.assign(new Error("X token exchange failed (400): invalid_grant"), { status: 400 }));
    const res = fakeRes();
    await xConnectHandler(req({ code: "c", state: "s" }), res as never);
    expect(res.statusCode).toBe(400);
    expect(res.body).not.toContain("invalid_grant");
    expect(db.upsertXConnection).not.toHaveBeenCalled();
  });
});

describe("xRouter", () => {
  const ctx = (accountId = 1, role: "admin" | "user" = "admin") => ({ req: { headers: { "x-account-id": String(accountId) } }, res: {}, user: { id: 1, role } }) as never;

  it("status は連携状況だけ返し、トークンは返さない", async () => {
    vi.mocked(xo.isXConfigured).mockReturnValue(true);
    vi.mocked(xo.xRedirectUri).mockReturnValue("https://studio.example.com/api/x/callback");
    vi.mocked(db.getXConnection).mockResolvedValue({ id: 1, accountId: 2, xUserId: "999", xUsername: "creaw_usa", accessToken: ACCESS, refreshToken: REFRESH, tokenExpiresAt: null, scopes: "tweet.read tweet.write", connectedAt: new Date("2026-12-18T00:00:00Z"), updatedAt: new Date() } as never);
    const { xRouter } = await import("./routers/x");
    const r = await xRouter.createCaller(ctx(2)).status();
    expect(db.getXConnection).toHaveBeenCalledWith(2);
    expect(r.configured).toBe(true);
    expect(r.callbackUrl).toBe("https://studio.example.com/api/x/callback");
    expect(r.connection).toMatchObject({ username: "creaw_usa", xUserId: "999", hasRefreshToken: true, scopes: ["tweet.read", "tweet.write"] });
    expect(JSON.stringify(r)).not.toContain("NEVER-LEAK");
  });

  it("未設定・未連携は configured=false / connection=null", async () => {
    vi.mocked(xo.isXConfigured).mockReturnValue(false);
    vi.mocked(xo.xRedirectUri).mockImplementation(() => { throw new Error("APP_URL"); });
    vi.mocked(db.getXConnection).mockResolvedValue(undefined);
    const { xRouter } = await import("./routers/x");
    const r = await xRouter.createCaller(ctx(1)).status();
    expect(r).toMatchObject({ configured: false, callbackUrl: null, connection: null });
  });

  it("連携リンクの発行は管理者のみ。選択中アカウントで発行する", async () => {
    vi.mocked(xo.buildXAuthorizeUrl).mockResolvedValue("https://x.com/i/oauth2/authorize?x=1");
    const { xRouter } = await import("./routers/x");
    await expect(xRouter.createCaller(ctx(2, "user")).createConnectLink()).rejects.toThrow(/管理者/);
    expect(await xRouter.createCaller(ctx(2)).createConnectLink()).toEqual({ url: "https://x.com/i/oauth2/authorize?x=1" });
    expect(xo.buildXAuthorizeUrl).toHaveBeenCalledWith(2);
  });

  it("キー未設定なら発行できない理由を日本語で返す", async () => {
    vi.mocked(xo.buildXAuthorizeUrl).mockRejectedValue(new Error("X_CLIENT_ID / X_CLIENT_SECRET が未設定です。"));
    const { xRouter } = await import("./routers/x");
    await expect(xRouter.createCaller(ctx(1)).createConnectLink()).rejects.toThrow(/X_CLIENT_ID/);
  });

  it("解除は管理者のみ。X 側のトークン失効が失敗しても行は消す", async () => {
    vi.mocked(xo.isXConfigured).mockReturnValue(true);
    vi.mocked(xo.revokeXToken).mockResolvedValue(false);
    vi.mocked(db.getXConnection).mockResolvedValue({ accountId: 2, accessToken: ACCESS, refreshToken: REFRESH } as never);
    const { xRouter } = await import("./routers/x");
    await expect(xRouter.createCaller(ctx(2, "user")).disconnect()).rejects.toThrow(/管理者/);
    expect(db.deleteXConnection).not.toHaveBeenCalled();
    expect(await xRouter.createCaller(ctx(2)).disconnect()).toEqual({ ok: true, revoked: false });
    expect(xo.revokeXToken).toHaveBeenCalledWith(REFRESH);
    expect(db.deleteXConnection).toHaveBeenCalledWith(2);
  });
});
