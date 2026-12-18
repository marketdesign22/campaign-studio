import { and, desc, eq, gte, inArray, isNotNull, isNull, lt, lte, ne, or, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/mysql2";
import { createPool } from "mysql2";
import { buildDbConfig } from "./dbConfig";
import type { AnyMySqlColumn } from "drizzle-orm/mysql-core";
import {
  InsertAccount, InsertAccountSettings, InsertPost, InsertUser,
  accounts, accountSettings, campaigns, categories, clientProfileDrafts, clientProfiles, clientTrendKeywords,
  contentStrategies, contentStrategyItems, conversionEventRevisions, conversionEvents, conversionGoals,
  engagementComments, followerSnapshots, media, postAnalytics, postLogs, postQualityChecks, postQualityFindings,
  posts, replyTemplates, settings, threadReplies, trendAnalyses, trendPosts, trendSettings, users,
  weeklyReviews, accountInsightsDaily, kpiTargets, postAnalyticsDaily, reports, xConnections,
} from "../drizzle/schema";
import type { AccountScope } from "./accountScope";
import { ENV } from "./_core/env";

/**
 * 「このスコープが所有する行だけ」に絞る条件。
 *
 * accountId が NULL の行はマルチアカウント化以前の旧データで、最初に作られた
 * アカウントのものである。そのアカウント（includeLegacy=true）から読むときだけ
 * 含め、2番目以降のアカウントからは絶対に見えない。
 * この関数を通さずに posts / post_logs を引かないこと。
 */
function ownedBy(col: AnyMySqlColumn, scope: AccountScope) {
  return scope.includeLegacy ? or(isNull(col), eq(col, scope.accountId)) : eq(col, scope.accountId);
}

let _db: ReturnType<typeof drizzle> | null = null;

export async function getDb() {
  if (!_db && process.env.DATABASE_URL) {
    try {
      // TLS設定はURLのクエリ文字列ではなくコード側で決める（server/dbConfig.ts）
      _db = drizzle(createPool(buildDbConfig(process.env.DATABASE_URL)));
    }
    catch (error) { console.warn("[Database] Failed to connect:", error); _db = null; }
  }
  return _db;
}

export async function upsertUser(user: InsertUser): Promise<void> {
  if (!user.openId) throw new Error("User openId is required for upsert");
  const db = await getDb();
  if (!db) return;
  const values: InsertUser = { openId: user.openId };
  const updateSet: Record<string, unknown> = {};
  const textFields = ["name", "email", "loginMethod"] as const;
  for (const field of textFields) {
    const value = user[field];
    if (value === undefined) continue;
    const normalized = value ?? null;
    values[field] = normalized;
    updateSet[field] = normalized;
  }
  if (user.lastSignedIn !== undefined) { values.lastSignedIn = user.lastSignedIn; updateSet.lastSignedIn = user.lastSignedIn; }
  if (user.role !== undefined) { values.role = user.role; updateSet.role = user.role; }
  if (!values.lastSignedIn) values.lastSignedIn = new Date();
  if (Object.keys(updateSet).length === 0) updateSet.lastSignedIn = new Date();
  await db.insert(users).values(values).onDuplicateKeyUpdate({ set: updateSet });
}

export async function getUserByOpenId(openId: string) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(users).where(eq(users.openId, openId)).limit(1);
  return result[0];
}

export async function countUsers(): Promise<number> {
  const db = await getDb();
  if (!db) return 0;
  const result = await db.select({ count: sql<number>`count(*)` }).from(users);
  return Number(result[0]?.count ?? 0);
}

// ── Settings ──────────────────────────────────────────────────────────────────

export async function getSettings() {
  const db = await getDb();
  if (!db) return null;
  const rows = await db.select().from(settings).limit(1);
  return rows[0] ?? null;
}

export async function upsertSettings(data: {
  threadsAccessToken?: string | null;
  threadsUserId?: string | null;
  morningCronTaskUid?: string | null;
  eveningCronTaskUid?: string | null;
  morningHour?: number;
  morningMinute?: number;
  eveningHour?: number;
  eveningMinute?: number;
  timezone?: "LA" | "JP" | "ET" | "CT" | "MT";
  postsPerDay?: number;
  extraSlots?: string;
  requireApproval?: boolean;
  notifyOnError?: boolean;
  brandName?: string | null;
  brandAccent?: string | null;
  lastMaintenanceDate?: string | null;
  autoFillEvergreen?: boolean;
  recycleRewrite?: boolean;
  recycleCooldownDays?: number;
}) {
  const db = await getDb();
  if (!db) return;
  const existing = await getSettings();
  if (existing) {
    await db.update(settings).set(data).where(eq(settings.id, existing.id));
  } else {
    await db.insert(settings).values({ ...data, extraSlots: data.extraSlots ?? "[]" });
  }
}

// ── Accounts ──────────────────────────────────────────────────────────────────

export async function listAccounts() {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(accounts).orderBy(accounts.id);
}

export async function listActiveAccounts() {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(accounts).where(eq(accounts.active, true)).orderBy(accounts.id);
}

export async function getAccountById(id: number) {
  const db = await getDb();
  if (!db) return undefined;
  const rows = await db.select().from(accounts).where(eq(accounts.id, id)).limit(1);
  return rows[0];
}

export async function getAccountByThreadsUserId(threadsUserId: string) {
  const db = await getDb();
  if (!db) return undefined;
  const rows = await db
    .select()
    .from(accounts)
    .where(eq(accounts.threadsUserId, threadsUserId))
    .limit(1);
  return rows[0];
}

export async function createAccount(data: InsertAccount) {
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  await db.insert(accounts).values(data);
}

export async function updateAccount(id: number, data: Partial<InsertAccount>) {
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  await db.update(accounts).set(data).where(eq(accounts.id, id));
}

export async function deleteAccount(id: number) {
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  await db.delete(accounts).where(eq(accounts.id, id));
}

// ── Categories ────────────────────────────────────────────────────────────────

export async function listCategories(scope: AccountScope) {
  const db = await getDb();
  if (!db) return [];
  // accountId が NULL のカテゴリーは分離導入前からある共通カテゴリーなので全アカウントで見える
  return db
    .select()
    .from(categories)
    .where(or(isNull(categories.accountId), eq(categories.accountId, scope.accountId)))
    .orderBy(categories.id);
}

export async function createCategory(name: string, color: string, accountId: number) {
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  await db.insert(categories).values({ name, color, accountId });
}

/** 自アカウントのカテゴリーだけ削除できる（共通カテゴリーは消させない） */
export async function deleteCategory(id: number, scope: AccountScope) {
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  await db
    .delete(categories)
    .where(and(eq(categories.id, id), eq(categories.accountId, scope.accountId)));
}

// ── Media ─────────────────────────────────────────────────────────────────────

export async function createMedia(data: {
  token: string;
  mimeType: string;
  byteSize: number;
  data: string;
}) {
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  await db.insert(media).values(data);
}

export async function getMediaByToken(token: string) {
  const db = await getDb();
  if (!db) return undefined;
  const rows = await db.select().from(media).where(eq(media.token, token)).limit(1);
  return rows[0];
}

// ── Posts ─────────────────────────────────────────────────────────────────────

export async function listPosts(scope: AccountScope) {
  const db = await getDb();
  if (!db) return [];
  return db
    .select()
    .from(posts)
    .where(ownedBy(posts.accountId, scope))
    .orderBy(posts.scheduledDate, posts.slotIndex, posts.sortOrder, posts.createdAt);
}

/** アカウントを問わず1件取得する。スケジューラなどサーバー内部専用 */
export async function getPostById(id: number) {
  const db = await getDb();
  if (!db) return undefined;
  const rows = await db.select().from(posts).where(eq(posts.id, id)).limit(1);
  return rows[0];
}

/**
 * スコープが所有する原稿を1件取得する。
 * 他アカウントの原稿IDを指定された場合は undefined を返すので、
 * 更新・削除系は必ずこれを通してから書き込むこと。
 */
export async function getOwnedPost(id: number, scope: AccountScope) {
  const db = await getDb();
  if (!db) return undefined;
  const rows = await db
    .select()
    .from(posts)
    .where(and(eq(posts.id, id), ownedBy(posts.accountId, scope)))
    .limit(1);
  return rows[0];
}

/** スコープが所有するIDだけに絞り込む（一括操作の前段） */
export async function filterOwnedPostIds(ids: number[], scope: AccountScope): Promise<number[]> {
  if (ids.length === 0) return [];
  const db = await getDb();
  if (!db) return [];
  const rows = await db
    .select({ id: posts.id })
    .from(posts)
    .where(and(inArray(posts.id, ids), ownedBy(posts.accountId, scope)));
  return rows.map((r) => r.id);
}

export async function createPost(data: InsertPost): Promise<number> {
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  const [result] = await db.insert(posts).values(data);
  return result.insertId;
}

export async function bulkCreatePosts(items: InsertPost[]) {
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  if (items.length === 0) return;
  await db.insert(posts).values(items);
}

export async function updatePost(id: number, data: Partial<InsertPost>) {
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  await db.update(posts).set(data).where(eq(posts.id, id));
}

export async function deletePost(id: number) {
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  await db.delete(posts).where(eq(posts.id, id));
}

export async function deletePostsByIds(ids: number[], scope: AccountScope) {
  if (ids.length === 0) return;
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  await db.delete(posts).where(and(inArray(posts.id, ids), ownedBy(posts.accountId, scope)));
}

/**
 * Eligibility conditions for auto/manual posting:
 * - pending & approved
 * - scheduledDate が未設定、または今日（アカウントのローカル日付）以前。
 *   予約日がまだ来ていない原稿は絶対に投稿しない。
 * - 対象アカウント宛て（accountId 一致 or 未指定原稿）
 */
function eligibleWhere(todayLocal: string, scope: AccountScope) {
  return and(
    eq(posts.status, "pending"),
    eq(posts.approvalStatus, "approved"),
    or(isNull(posts.scheduledDate), lte(posts.scheduledDate, todayLocal)),
    ownedBy(posts.accountId, scope),
  );
}

/** Get next eligible post for a given slotIndex (date-aware) */
export async function getNextPendingPost(slotIndex: number, todayLocal: string, scope: AccountScope) {
  const db = await getDb();
  if (!db) return undefined;
  const rows = await db
    .select()
    .from(posts)
    .where(and(eq(posts.slotIndex, slotIndex), eligibleWhere(todayLocal, scope)))
    .orderBy(posts.scheduledDate, posts.sortOrder, posts.createdAt)
    .limit(1);
  return rows[0];
}

/** Get next eligible post of any slot (date-aware) */
export async function getNextPendingPostAny(todayLocal: string, scope: AccountScope) {
  const db = await getDb();
  if (!db) return undefined;
  const rows = await db
    .select()
    .from(posts)
    .where(eligibleWhere(todayLocal, scope))
    .orderBy(posts.scheduledDate, posts.slotIndex, posts.sortOrder, posts.createdAt)
    .limit(1);
  return rows[0];
}

/**
 * 再投稿コンテンツの中から、次に使うものを1件選ぶ。
 * 「最後に使ったのが古い順（未使用が最優先）」で、クールダウン期間内のものは除外する。
 */
export async function getEvergreenCandidate(
  scope: AccountScope,
  cooldownDays: number,
  now: Date = new Date()
) {
  const db = await getDb();
  if (!db) return undefined;
  const cooldownBefore = new Date(now.getTime() - cooldownDays * 24 * 60 * 60 * 1000);
  const conds = [
    eq(posts.evergreen, true),
    eq(posts.approvalStatus, "approved"),
    or(isNull(posts.lastRecycledAt), lt(posts.lastRecycledAt, cooldownBefore)),
    ownedBy(posts.accountId, scope),
  ];
  const rows = await db
    .select()
    .from(posts)
    .where(and(...conds))
    // MySQLはASCでNULLが先に来るため、未使用の原稿が自然に最優先になる
    .orderBy(posts.lastRecycledAt, posts.recycleCount, posts.updatedAt)
    .limit(1);
  return rows[0];
}

/** 再投稿として配信したことを記録する */
export async function markPostRecycled(id: number, at: Date) {
  const db = await getDb();
  if (!db) return;
  await db
    .update(posts)
    .set({ lastRecycledAt: at, recycleCount: sql`${posts.recycleCount} + 1` })
    .where(eq(posts.id, id));
}

/** 履歴などから再投稿コンテンツを登録する（既存原稿があればフラグを立てるだけ） */
export async function saveAsEvergreen(
  content: string,
  postId: number | null | undefined,
  scope: AccountScope
): Promise<number> {
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  if (postId) {
    const existing = await getOwnedPost(postId, scope);
    if (existing) {
      await db.update(posts).set({ evergreen: true }).where(eq(posts.id, postId));
      return postId;
    }
  }
  // 元の原稿が消えている場合は、投稿済み扱いの原稿として復元する
  // （status="posted" なので通常の予約投稿には拾われず、再投稿プールにだけ入る）
  return createPost({
    content,
    status: "posted",
    approvalStatus: "approved",
    evergreen: true,
    accountId: scope.accountId,
    slotIndex: 0,
    sortOrder: 0,
  });
}

/**
 * このアカウント・スロットについて、ローカル日付の当日分ログ（成功/失敗問わず）が
 * 既にあるか。tick が15分ごとに走っても同じ枠を二重投稿しないためのロック。
 */
export async function hasSlotLogInRange(
  scope: AccountScope,
  slotIndex: number,
  startUtc: Date,
  endUtc: Date
) {
  const db = await getDb();
  if (!db) return false;
  const rows = await db
    .select({ id: postLogs.id })
    .from(postLogs)
    .where(and(
      ownedBy(postLogs.accountId, scope),
      eq(postLogs.slotIndex, slotIndex),
      gte(postLogs.postedAt, startUtc),
      lt(postLogs.postedAt, endUtc),
    ))
    .limit(1);
  return rows.length > 0;
}

/** 分析取得の対象: 直近N日の成功ログ（threadsPostId あり） */
export async function listLogsForAnalytics(days: number) {
  const db = await getDb();
  if (!db) return [];
  const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  return db
    .select()
    .from(postLogs)
    .where(and(
      eq(postLogs.status, "posted"),
      isNotNull(postLogs.threadsPostId),
      gte(postLogs.postedAt, cutoff),
    ))
    .orderBy(desc(postLogs.postedAt));
}

// ── Post Logs ─────────────────────────────────────────────────────────────────

export async function listPostLogs(limit: number, scope: AccountScope) {
  const db = await getDb();
  if (!db) return [];
  return db
    .select()
    .from(postLogs)
    .where(ownedBy(postLogs.accountId, scope))
    .orderBy(desc(postLogs.postedAt))
    .limit(limit);
}

export async function createPostLog(data: {
  postId?: number | null;
  accountId?: number | null;
  content: string;
  status: "posted" | "error";
  threadsPostId?: string | null;
  errorMessage?: string | null;
  slotIndex?: number;
  categoryId?: number | null;
  recycled?: boolean;
  imageUrl?: string | null;
}) {
  const db = await getDb();
  if (!db) return;
  await db.insert(postLogs).values({ ...data, slotIndex: data.slotIndex ?? 0 });
}

// ── Analytics ─────────────────────────────────────────────────────────────────

/**
 * 指定ログIDぶんの分析値を、ログID→最新1件 に畳んで返す。
 *
 * post_analytics には postLogId のユニーク制約が無く、日次取得のたびに
 * 行が増える運用実績があるため、単純に合計すると同じ投稿を二重計上してしまう。
 * ここで最新の fetchedAt だけを採用して重複を潰す。
 */
async function analyticsByLogId(logIds: number[]) {
  const map = new Map<number, typeof postAnalytics.$inferSelect>();
  if (logIds.length === 0) return map;
  const db = await getDb();
  if (!db) return map;
  const rows = await db
    .select()
    .from(postAnalytics)
    .where(inArray(postAnalytics.postLogId, logIds));
  for (const row of rows) {
    const current = map.get(row.postLogId);
    if (!current || row.fetchedAt > current.fetchedAt) map.set(row.postLogId, row);
  }
  return map;
}

export async function getAnalyticsSummary(period: "day" | "week" | "month", scope: AccountScope) {
  const empty = {
    totalPosts: 0, totalLikes: 0, totalReplies: 0, totalReposts: 0, totalViews: 0,
    engagementRate: 0, byCategory: [] as never[],
  };
  const db = await getDb();
  if (!db) return empty;

  const from = periodStart(period);

  const logs = await db
    .select()
    .from(postLogs)
    .where(and(
      eq(postLogs.status, "posted"),
      gte(postLogs.postedAt, from),
      ownedBy(postLogs.accountId, scope),
    ));

  // 分析値は「このアカウントの、この期間の投稿ログ」に紐づくものだけを合計する
  const byLog = await analyticsByLogId(logs.map((l) => l.id));
  let totalLikes = 0, totalReplies = 0, totalReposts = 0, totalViews = 0;
  for (const a of Array.from(byLog.values())) {
    totalLikes += a.likes;
    totalReplies += a.replies;
    totalReposts += a.reposts;
    totalViews += a.views;
  }

  return {
    totalPosts: logs.length,
    totalLikes, totalReplies, totalReposts, totalViews,
    engagementRate: engagementRate({ totalLikes, totalReplies, totalReposts, totalViews }),
    byCategory: [],
  };
}

/**
 * エンゲージメント率(%) = (いいね + 返信 + リポスト) / インプレッション × 100。
 * インプレッションが0のときは0を返す（0除算で NaN/Infinity を出さない）。
 */
export function engagementRate(v: {
  totalLikes: number; totalReplies: number; totalReposts: number; totalViews: number;
}): number {
  if (!v.totalViews) return 0;
  return ((v.totalLikes + v.totalReplies + v.totalReposts) / v.totalViews) * 100;
}

export type RankBy = "views" | "engagement" | "rate";

/** エンゲージメント上位の投稿。since を渡すとその日時以降に限定する */
async function topPostsSince(
  scope: AccountScope, limit: number, since?: Date, rankBy: RankBy = "engagement"
) {
  const db = await getDb();
  if (!db) return [];
  const conds = [eq(postLogs.status, "posted"), ownedBy(postLogs.accountId, scope)];
  if (since) conds.push(gte(postLogs.postedAt, since));
  const logs = await db.select().from(postLogs).where(and(...conds));
  const byLog = await analyticsByLogId(logs.map((l) => l.id));
  const rows = logs.map((l) => {
    const a = byLog.get(l.id);
    const likes = a?.likes ?? 0, replies = a?.replies ?? 0, reposts = a?.reposts ?? 0;
    const views = a?.views ?? 0;
    return {
      id: l.id,
      content: l.content,
      postedAt: l.postedAt,
      likes, replies, reposts, views,
      engagement: likes + replies + reposts,
      engagementRate: engagementRate({
        totalLikes: likes, totalReplies: replies, totalReposts: reposts, totalViews: views,
      }),
      categoryId: l.categoryId,
    };
  });
  const key =
    rankBy === "views" ? (r: (typeof rows)[number]) => r.views
    : rankBy === "rate" ? (r: (typeof rows)[number]) => r.engagementRate
    : (r: (typeof rows)[number]) => r.engagement;
  return rows.sort((x, y) => key(y) - key(x)).slice(0, limit);
}

export async function getTopPosts(limit: number, scope: AccountScope, rankBy: RankBy = "engagement") {
  return topPostsSince(scope, limit, undefined, rankBy);
}

/** 期間の開始日時。画面に「いつからいつまで」を出せるよう外にも公開する */
export function periodStart(period: "day" | "week" | "month", now = new Date()): Date {
  const since = new Date(now);
  if (period === "day") since.setHours(0, 0, 0, 0);
  else if (period === "week") since.setDate(now.getDate() - 7);
  else since.setDate(now.getDate() - 30);
  return since;
}

export async function getTopPostsByPeriod(
  period: "day" | "week" | "month",
  limit: number,
  scope: AccountScope,
  rankBy: RankBy = "engagement"
) {
  return topPostsSince(scope, limit, periodStart(period), rankBy);
}

/** 月次レポート用の集計。日別の投稿数とエンゲージメント、トップ投稿、エラーを返す */
export async function getMonthlyReport(year: number, month: number, scope: AccountScope) {
  const db = await getDb();
  const empty = {
    totals: { posts: 0, errors: 0, likes: 0, replies: 0, reposts: 0, views: 0 },
    byDay: [] as { date: string; posts: number; errors: number }[],
    topPosts: [] as {
      id: number; content: string; postedAt: Date | null;
      likes: number | null; replies: number | null; reposts: number | null; views: number | null;
    }[],
  };
  if (!db) return empty;

  const from = new Date(Date.UTC(year, month - 1, 1));
  const to = new Date(Date.UTC(month === 12 ? year + 1 : year, month === 12 ? 0 : month, 1));

  const logs = await db
    .select()
    .from(postLogs)
    .where(and(
      gte(postLogs.postedAt, from),
      lt(postLogs.postedAt, to),
      ownedBy(postLogs.accountId, scope),
    ));

  const byLogId = await analyticsByLogId(logs.map((l) => l.id));

  const byDayMap = new Map<string, { posts: number; errors: number }>();
  let likes = 0, replies = 0, reposts = 0, views = 0, errors = 0, posted = 0;
  for (const log of logs) {
    const d = log.postedAt.toISOString().slice(0, 10);
    const entry = byDayMap.get(d) ?? { posts: 0, errors: 0 };
    if (log.status === "posted") { entry.posts++; posted++; } else { entry.errors++; errors++; }
    byDayMap.set(d, entry);
    const a = byLogId.get(log.id);
    if (a) { likes += a.likes; replies += a.replies; reposts += a.reposts; views += a.views; }
  }

  const topPosts = logs
    .filter((l) => l.status === "posted")
    .map((l) => {
      const a = byLogId.get(l.id);
      return {
        id: l.id, content: l.content, postedAt: l.postedAt,
        likes: a?.likes ?? 0, replies: a?.replies ?? 0, reposts: a?.reposts ?? 0, views: a?.views ?? 0,
      };
    })
    .sort((x, y) => (y.likes ?? 0) - (x.likes ?? 0))
    .slice(0, 10);

  return {
    totals: { posts: posted, errors, likes, replies, reposts, views },
    byDay: Array.from(byDayMap.entries())
      .map(([date, v]) => ({ date, ...v }))
      .sort((a, b) => a.date.localeCompare(b.date)),
    topPosts,
  };
}

export async function upsertAnalytics(data: {
  postLogId: number;
  threadsPostId: string;
  likes: number;
  replies: number;
  reposts: number;
  views: number;
  /** 引用・シェア。省略時は 0（旧来の呼び出し元を壊さない） */
  quotes?: number;
  shares?: number;
}) {
  const db = await getDb();
  if (!db) return;
  const row = { ...data, quotes: data.quotes ?? 0, shares: data.shares ?? 0 };
  await db.insert(postAnalytics).values(row).onDuplicateKeyUpdate({ set: row });
}

// ── 月次レポート用の記録 ───────────────────────────────────────────────────

export type AnalyticsDailyRow = {
  postLogId: number; accountId: number; capturedDate: string;
  likes: number; replies: number; reposts: number; quotes: number; shares: number; views: number;
};

/** 投稿ごとの反応数の日次スナップショット。同じ (postLogId, capturedDate) はその日の値を更新する */
export async function upsertAnalyticsDaily(row: AnalyticsDailyRow) {
  const db = await getDb();
  if (!db) return;
  const { postLogId, accountId, capturedDate, ...metrics } = row;
  await db.insert(postAnalyticsDaily).values({ postLogId, accountId, capturedDate, ...metrics })
    .onDuplicateKeyUpdate({ set: { ...metrics, fetchedAt: new Date() } });
}

/**
 * アカウント全体の日次インサイト。渡した指標だけを書き、渡していない指標は既存値を保つ
 * （views は取れたが clicks は権限不足、という日でも views を失わない）。
 */
export async function upsertAccountInsightsDaily(
  accountId: number, date: string, values: { views?: number | null; clicks?: number | null }
) {
  const db = await getDb();
  if (!db) return;
  const set: Record<string, unknown> = { fetchedAt: new Date() };
  if (values.views !== undefined) set.views = values.views;
  if (values.clicks !== undefined) set.clicks = values.clicks;
  await db.insert(accountInsightsDaily)
    .values({ accountId, date, views: values.views ?? null, clicks: values.clicks ?? null })
    .onDuplicateKeyUpdate({ set });
}

/** 期間（両端含む、YYYY-MM-DD）のアカウント日次インサイト。日付順 */
export async function listAccountInsightsDaily(accountId: number, from: string, to: string) {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(accountInsightsDaily)
    .where(and(eq(accountInsightsDaily.accountId, accountId), gte(accountInsightsDaily.date, from), lte(accountInsightsDaily.date, to)))
    .orderBy(accountInsightsDaily.date);
}

/** 期間（両端含む、YYYY-MM）の KPI 目標値 */
export async function listKpiTargets(accountId: number, fromYearMonth: string, toYearMonth: string) {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(kpiTargets)
    .where(and(eq(kpiTargets.accountId, accountId), gte(kpiTargets.yearMonth, fromYearMonth), lte(kpiTargets.yearMonth, toYearMonth)));
}

/** 目標値の保存。null を渡した指標は削除（未設定に戻す） */
export async function saveKpiTargets(accountId: number, yearMonth: string, targets: Record<string, number | null>) {
  const db = await getDb();
  if (!db) return;
  for (const [metric, target] of Object.entries(targets)) {
    const where = and(eq(kpiTargets.accountId, accountId), eq(kpiTargets.yearMonth, yearMonth), eq(kpiTargets.metric, metric));
    if (target === null) {
      await db.delete(kpiTargets).where(where);
    } else {
      await db.insert(kpiTargets).values({ accountId, yearMonth, metric, target })
        .onDuplicateKeyUpdate({ set: { target } });
    }
  }
}

/** アカウントのキャンペーン一覧（名前の解決用） */
export async function listCampaignsForAccount(accountId: number) {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(campaigns).where(eq(campaigns.accountId, accountId)).orderBy(campaigns.id);
}

/**
 * レポート集計用: 期間内に公開された投稿と、その最新の反応数・カテゴリー・キャンペーン。
 * 反応数が1件も取れていない投稿は analytics が null（0 と区別する）。
 */
export async function listReportPosts(scope: AccountScope, from: Date, to: Date) {
  const db = await getDb();
  if (!db) return [];
  const logs = await db.select().from(postLogs).where(and(
    eq(postLogs.status, "posted"),
    gte(postLogs.postedAt, from),
    lt(postLogs.postedAt, to),
    ownedBy(postLogs.accountId, scope),
  )).orderBy(postLogs.postedAt);
  if (logs.length === 0) return [];
  const byLog = await analyticsByLogId(logs.map((l) => l.id));
  const postIds = logs.map((l) => l.postId).filter((id): id is number => id !== null);
  const postRows = postIds.length
    ? await db.select({ id: posts.id, campaignId: posts.campaignId, categoryId: posts.categoryId }).from(posts).where(inArray(posts.id, postIds))
    : [];
  const postById = new Map(postRows.map((p) => [p.id, p]));
  return logs.map((l) => {
    const a = byLog.get(l.id);
    const p = l.postId !== null ? postById.get(l.postId) : undefined;
    return {
      logId: l.id,
      content: l.content,
      postedAt: l.postedAt,
      categoryId: l.categoryId ?? p?.categoryId ?? null,
      campaignId: p?.campaignId ?? null,
      analytics: a ? { likes: a.likes, replies: a.replies, reposts: a.reposts, quotes: a.quotes, shares: a.shares, views: a.views } : null,
    };
  });
}

export type ReportPostRow = Awaited<ReturnType<typeof listReportPosts>>[number];

export async function getReport(accountId: number, yearMonth: string) {
  const db = await getDb();
  if (!db) return undefined;
  const rows = await db.select().from(reports)
    .where(and(eq(reports.accountId, accountId), eq(reports.yearMonth, yearMonth))).limit(1);
  return rows[0];
}

/** 集計結果の保存。既存行があれば集計・文章を置き換え、状態は draft に戻す */
export async function upsertReport(
  accountId: number, yearMonth: string, dataJson: string, narrativeJson: string | null, generatedAt: Date
) {
  const db = await getDb();
  if (!db) return;
  await db.insert(reports).values({ accountId, yearMonth, dataJson, narrativeJson, generatedAt, status: "draft" })
    .onDuplicateKeyUpdate({ set: { dataJson, narrativeJson, generatedAt, status: "draft", reviewedAt: null, sentAt: null } });
}

export async function updateReport(
  accountId: number, yearMonth: string,
  patch: Partial<{ narrativeJson: string | null; status: "draft" | "reviewed" | "sent"; reviewedAt: Date | null; sentAt: Date | null }>
) {
  const db = await getDb();
  if (!db) return;
  await db.update(reports).set(patch).where(and(eq(reports.accountId, accountId), eq(reports.yearMonth, yearMonth)));
}

// ── Account settings ──────────────────────────────────────────────────────────

/** アカウント運用設定の既定値。行がまだ無いアカウントでもUIが壊れないようにする */
export const DEFAULT_ACCOUNT_SETTINGS = {
  requireApproval: false,
  notifyOnError: true,
  autoFillEvergreen: false,
  recycleRewrite: true,
  recycleCooldownDays: 30,
  postsPerDay: 2,
  brandName: null as string | null,
  brandAccent: null as string | null,
  weeklyPostCount: 7,
  purposeRatios: null as string | null,
  defaultCta: null as string | null,
  forbiddenTopics: null as string | null,
  qualityStrictness: "standard" as "standard" | "strict",
  strategyAiDailyLimit: 10,
  autoWeeklyStrategy: false,
  weeklyReviewEnabled: true,
  conversionTrackingEnabled: true,
};

export type AccountSettingsValues = typeof DEFAULT_ACCOUNT_SETTINGS;

export async function getAccountSettings(accountId: number): Promise<AccountSettingsValues> {
  const db = await getDb();
  if (!db) return { ...DEFAULT_ACCOUNT_SETTINGS };
  const rows = await db
    .select()
    .from(accountSettings)
    .where(eq(accountSettings.accountId, accountId))
    .limit(1);
  const row = rows[0];
  if (!row) return { ...DEFAULT_ACCOUNT_SETTINGS };
  return {
    requireApproval: row.requireApproval,
    notifyOnError: row.notifyOnError,
    autoFillEvergreen: row.autoFillEvergreen,
    recycleRewrite: row.recycleRewrite,
    recycleCooldownDays: row.recycleCooldownDays,
    postsPerDay: row.postsPerDay,
    brandName: row.brandName,
    brandAccent: row.brandAccent,
    weeklyPostCount: row.weeklyPostCount,
    purposeRatios: row.purposeRatios,
    defaultCta: row.defaultCta,
    forbiddenTopics: row.forbiddenTopics,
    qualityStrictness: row.qualityStrictness,
    strategyAiDailyLimit: row.strategyAiDailyLimit,
    autoWeeklyStrategy: row.autoWeeklyStrategy,
    weeklyReviewEnabled: row.weeklyReviewEnabled,
    conversionTrackingEnabled: row.conversionTrackingEnabled,
  };
}

export async function upsertAccountSettings(
  accountId: number,
  data: Partial<Omit<InsertAccountSettings, "id" | "accountId">>
) {
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  const rows = await db
    .select({ id: accountSettings.id })
    .from(accountSettings)
    .where(eq(accountSettings.accountId, accountId))
    .limit(1);
  if (rows[0]) {
    await db.update(accountSettings).set(data).where(eq(accountSettings.accountId, accountId));
  } else {
    await db.insert(accountSettings).values({ ...data, accountId });
  }
}

/** アカウント削除時に設定行も片付ける（原稿・履歴は保全のため残す） */
export async function deleteAccountSettings(accountId: number) {
  const db = await getDb();
  if (!db) return;
  await db.delete(accountSettings).where(eq(accountSettings.accountId, accountId));
}

// ── Follower snapshots ────────────────────────────────────────────────────────

/**
 * その日のフォロワー数を記録する。
 * 同じ日に複数回呼ばれたら、その日の値を最新で上書きする（行は増やさない）。
 * 負数は呼び出し側で弾いている前提だが、ここでも保険をかける。
 */
export async function recordFollowerSnapshot(
  accountId: number, capturedDate: string, followerCount: number
) {
  if (followerCount < 0) return;
  const db = await getDb();
  if (!db) return;
  await db
    .insert(followerSnapshots)
    .values({ accountId, capturedDate, followerCount })
    .onDuplicateKeyUpdate({ set: { followerCount, fetchedAt: new Date() } });
}

/** 指定アカウントのスナップショットを日付昇順で返す（他アカウントは混ざらない） */
export async function listFollowerSnapshots(accountId: number, fromDate?: string) {
  const db = await getDb();
  if (!db) return [];
  const conds = [eq(followerSnapshots.accountId, accountId)];
  if (fromDate) conds.push(gte(followerSnapshots.capturedDate, fromDate));
  return db
    .select()
    .from(followerSnapshots)
    .where(and(...conds))
    .orderBy(followerSnapshots.capturedDate);
}

/** 期間開始日より前で最も近いスナップショット（増減の基準点） */
export async function getSnapshotBefore(accountId: number, date: string) {
  const db = await getDb();
  if (!db) return undefined;
  const rows = await db
    .select()
    .from(followerSnapshots)
    .where(and(
      eq(followerSnapshots.accountId, accountId),
      lt(followerSnapshots.capturedDate, date),
    ))
    .orderBy(desc(followerSnapshots.capturedDate))
    .limit(1);
  return rows[0];
}

// ── Trend research ────────────────────────────────────────────────────────────

export const DEFAULT_TREND_SETTINGS = {
  keywords: [] as string[],
  excludeKeywords: [] as string[],
  refAccounts: [] as string[],
  language: "ja",
  region: "JP",
  industry: null as string | null,
  fetchTimes: [{ hour: 9, minute: 0 }, { hour: 18, minute: 0 }],
  autoFetch: true,
  retentionDays: 30,
  aiDailyLimit: 20,
  lastFetchKey: null as string | null,
  lastFetchAt: null as Date | null,
  lastFetchError: null as string | null,
};

export type TrendSettingsValues = typeof DEFAULT_TREND_SETTINGS;

function parseStringList(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()).slice(0, 50) : [];
  } catch {
    return [];
  }
}

function parseFetchTimes(raw: string | null | undefined): { hour: number; minute: number }[] {
  if (!raw) return DEFAULT_TREND_SETTINGS.fetchTimes;
  try {
    const v = JSON.parse(raw);
    if (!Array.isArray(v)) return DEFAULT_TREND_SETTINGS.fetchTimes;
    const out = v
      .filter((t) => t && Number.isInteger(t.hour) && Number.isInteger(t.minute))
      .map((t) => ({ hour: Math.min(23, Math.max(0, t.hour)), minute: Math.min(59, Math.max(0, t.minute)) }))
      .slice(0, 4);
    return out.length ? out : DEFAULT_TREND_SETTINGS.fetchTimes;
  } catch {
    return DEFAULT_TREND_SETTINGS.fetchTimes;
  }
}

export async function getTrendSettings(accountId: number): Promise<TrendSettingsValues> {
  const db = await getDb();
  if (!db) return { ...DEFAULT_TREND_SETTINGS };
  const rows = await db.select().from(trendSettings).where(eq(trendSettings.accountId, accountId)).limit(1);
  const r = rows[0];
  if (!r) return { ...DEFAULT_TREND_SETTINGS };
  return {
    keywords: parseStringList(r.keywords),
    excludeKeywords: parseStringList(r.excludeKeywords),
    refAccounts: parseStringList(r.refAccounts),
    language: r.language,
    region: r.region,
    industry: r.industry,
    fetchTimes: parseFetchTimes(r.fetchTimes),
    autoFetch: r.autoFetch,
    retentionDays: r.retentionDays,
    aiDailyLimit: r.aiDailyLimit,
    lastFetchKey: r.lastFetchKey,
    lastFetchAt: r.lastFetchAt,
    lastFetchError: r.lastFetchError ?? null,
  };
}

export async function upsertTrendSettings(
  accountId: number,
  data: Partial<{
    keywords: string[]; excludeKeywords: string[]; refAccounts: string[];
    language: string; region: string; industry: string | null;
    fetchTimes: { hour: number; minute: number }[]; autoFetch: boolean;
    retentionDays: number; aiDailyLimit: number;
    lastFetchKey: string | null; lastFetchAt: Date | null; lastFetchError: string | null;
  }>
) {
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  const set: Record<string, unknown> = {};
  if (data.keywords) set.keywords = JSON.stringify(data.keywords);
  if (data.excludeKeywords) set.excludeKeywords = JSON.stringify(data.excludeKeywords);
  if (data.refAccounts) set.refAccounts = JSON.stringify(data.refAccounts);
  if (data.language !== undefined) set.language = data.language;
  if (data.region !== undefined) set.region = data.region;
  if (data.industry !== undefined) set.industry = data.industry;
  if (data.fetchTimes) set.fetchTimes = JSON.stringify(data.fetchTimes);
  if (data.autoFetch !== undefined) set.autoFetch = data.autoFetch;
  if (data.retentionDays !== undefined) set.retentionDays = data.retentionDays;
  if (data.aiDailyLimit !== undefined) set.aiDailyLimit = data.aiDailyLimit;
  if (data.lastFetchKey !== undefined) set.lastFetchKey = data.lastFetchKey;
  if (data.lastFetchAt !== undefined) set.lastFetchAt = data.lastFetchAt;
  if (data.lastFetchError !== undefined) set.lastFetchError = data.lastFetchError;

  const rows = await db.select({ id: trendSettings.id }).from(trendSettings)
    .where(eq(trendSettings.accountId, accountId)).limit(1);
  if (rows[0]) {
    if (Object.keys(set).length) await db.update(trendSettings).set(set).where(eq(trendSettings.accountId, accountId));
  } else {
    await db.insert(trendSettings).values({ ...set, accountId });
  }
}

export type UpsertTrendPost = {
  accountId: number;
  platform: "threads" | "instagram";
  source: "keyword" | "manual";
  keyword: string | null;
  externalId: string;
  permalink: string | null;
  username: string | null;
  postedAt: Date | null;
  mediaType: string | null;
  summary: string;
  hasReplies: boolean | null;
  likes: number | null; replies: number | null; reposts: number | null;
  views: number | null; saves: number | null;
  score: number;
  scoreBreakdown: string;
  isRising: boolean;
};

/**
 * 収集投稿の保存。同じ (accountId, platform, externalId) は行を増やさず更新する。
 * 利用者が付けた status（保存/除外）と AI の分析結果は上書きしない。
 */
export async function upsertTrendPost(row: UpsertTrendPost) {
  const db = await getDb();
  if (!db) return;
  await db.insert(trendPosts).values(row).onDuplicateKeyUpdate({
    set: {
      keyword: row.keyword, permalink: row.permalink, username: row.username,
      postedAt: row.postedAt, mediaType: row.mediaType, summary: row.summary,
      hasReplies: row.hasReplies,
      likes: row.likes, replies: row.replies, reposts: row.reposts, views: row.views, saves: row.saves,
      score: row.score, scoreBreakdown: row.scoreBreakdown, isRising: row.isRising,
      fetchedAt: new Date(),
    },
  });
}

/** 指定アカウントの収集投稿。期間は fetchedAt ではなく postedAt を基準にする */
export async function listTrendPosts(
  accountId: number,
  opts: { since: Date; status?: ("active" | "saved" | "excluded" | "deleted")[]; platform?: "threads" | "instagram"; limit?: number }
) {
  const db = await getDb();
  if (!db) return [];
  const conds = [
    eq(trendPosts.accountId, accountId),
    or(gte(trendPosts.postedAt, opts.since), and(isNull(trendPosts.postedAt), gte(trendPosts.fetchedAt, opts.since))),
  ];
  if (opts.status?.length) conds.push(inArray(trendPosts.status, opts.status));
  if (opts.platform) conds.push(eq(trendPosts.platform, opts.platform));
  return db.select().from(trendPosts).where(and(...conds))
    .orderBy(desc(trendPosts.score), desc(trendPosts.postedAt))
    .limit(opts.limit ?? 100);
}

export async function getOwnedTrendPost(id: number, accountId: number) {
  const db = await getDb();
  if (!db) return undefined;
  const rows = await db.select().from(trendPosts)
    .where(and(eq(trendPosts.id, id), eq(trendPosts.accountId, accountId))).limit(1);
  return rows[0];
}

export async function setTrendPostStatus(
  id: number, accountId: number, status: "active" | "saved" | "excluded" | "deleted"
) {
  const db = await getDb();
  if (!db) return;
  await db.update(trendPosts).set({ status })
    .where(and(eq(trendPosts.id, id), eq(trendPosts.accountId, accountId)));
}

export async function setTrendPostAi(id: number, accountId: number, aiReason: string, aiIdeas: string[]) {
  const db = await getDb();
  if (!db) return;
  await db.update(trendPosts).set({ aiReason, aiIdeas: JSON.stringify(aiIdeas) })
    .where(and(eq(trendPosts.id, id), eq(trendPosts.accountId, accountId)));
}

/** 同じキーワードで期間内に収集した件数（出現増加の算出に使う） */
export async function countTrendPostsForKeyword(
  accountId: number, keyword: string, from: Date, to: Date
): Promise<number> {
  const db = await getDb();
  if (!db) return 0;
  const rows = await db.select({ c: sql<number>`count(*)` }).from(trendPosts)
    .where(and(
      eq(trendPosts.accountId, accountId), eq(trendPosts.keyword, keyword),
      gte(trendPosts.postedAt, from), lt(trendPosts.postedAt, to),
    ));
  return Number(rows[0]?.c ?? 0);
}

/**
 * 保存期間を過ぎた収集投稿を消す。
 * 利用者が「保存」した投稿と、原稿の参照元になった分析は残す。
 */
export async function pruneTrendPosts(accountId: number, retentionDays: number) {
  const db = await getDb();
  if (!db) return;
  const cutoff = new Date(Date.now() - retentionDays * 86_400_000);
  await db.delete(trendPosts).where(and(
    eq(trendPosts.accountId, accountId),
    lt(trendPosts.fetchedAt, cutoff),
    inArray(trendPosts.status, ["active", "excluded", "deleted"]),
  ));
}

export async function createTrendAnalysis(accountId: number, period: string, result: unknown, postCount: number) {
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  const [r] = await db.insert(trendAnalyses).values({
    accountId, period, result: JSON.stringify(result), postCount,
  });
  return r.insertId;
}

export async function getLatestTrendAnalysis(accountId: number, period: string) {
  const db = await getDb();
  if (!db) return undefined;
  const rows = await db.select().from(trendAnalyses)
    .where(and(eq(trendAnalyses.accountId, accountId), eq(trendAnalyses.period, period)))
    .orderBy(desc(trendAnalyses.createdAt)).limit(1);
  return rows[0];
}

export async function getOwnedTrendAnalysis(id: number, accountId: number) {
  const db = await getDb();
  if (!db) return undefined;
  const rows = await db.select().from(trendAnalyses)
    .where(and(eq(trendAnalyses.id, id), eq(trendAnalyses.accountId, accountId))).limit(1);
  return rows[0];
}

// ── クライアントプロフィール候補/承認 ──────────────────────────────

export async function createClientProfileDraft(
  accountId: number, inputs: unknown, profile: unknown, keywords: unknown, warnings: unknown
) {
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  const [result] = await db.insert(clientProfileDrafts).values({
    accountId, inputs: JSON.stringify(inputs), profile: JSON.stringify(profile),
    keywords: JSON.stringify(keywords), warnings: JSON.stringify(warnings),
  });
  return result.insertId;
}

export async function getLatestClientProfileDraft(accountId: number) {
  const db = await getDb();
  if (!db) return undefined;
  const rows = await db.select().from(clientProfileDrafts)
    .where(eq(clientProfileDrafts.accountId, accountId))
    .orderBy(desc(clientProfileDrafts.createdAt)).limit(1);
  return rows[0];
}

export async function getOwnedClientProfileDraft(id: number, accountId: number) {
  const db = await getDb();
  if (!db) return undefined;
  const rows = await db.select().from(clientProfileDrafts).where(and(
    eq(clientProfileDrafts.id, id), eq(clientProfileDrafts.accountId, accountId),
  )).limit(1);
  return rows[0];
}

export async function getClientProfile(accountId: number) {
  const db = await getDb();
  if (!db) return undefined;
  const rows = await db.select().from(clientProfiles).where(eq(clientProfiles.accountId, accountId)).limit(1);
  return rows[0];
}

export async function approveClientProfileDraft(
  draftId: number, accountId: number, profile: unknown, inputs: unknown,
  keywords: Array<{ keyword: string; category: string; reason: string; targetCustomer: string | null; region: string | null; priority: number; enabled: boolean; sources: string[] }>,
) {
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  await db.transaction(async (tx) => {
    await tx.insert(clientProfiles).values({
      accountId, profile: JSON.stringify(profile), sourceInputs: JSON.stringify(inputs), approvedAt: new Date(),
    }).onDuplicateKeyUpdate({ set: {
      profile: JSON.stringify(profile), sourceInputs: JSON.stringify(inputs), approvedAt: new Date(),
    } });
    for (const keyword of keywords) {
      await tx.insert(clientTrendKeywords).values({
        accountId, ...keyword, sources: JSON.stringify(keyword.sources),
      }).onDuplicateKeyUpdate({ set: {
        category: keyword.category, reason: keyword.reason, targetCustomer: keyword.targetCustomer,
        region: keyword.region, priority: keyword.priority, enabled: keyword.enabled,
        sources: JSON.stringify(keyword.sources),
      } });
    }
    await tx.update(clientProfileDrafts).set({ status: "approved", reviewedAt: new Date() }).where(and(
      eq(clientProfileDrafts.id, draftId), eq(clientProfileDrafts.accountId, accountId),
    ));
  });
}

// ── コンバージョン・戦略・品質チェック ─────────────────────────────
export async function listConversionGoals(accountId: number) {
  const db = await getDb(); if (!db) return [];
  return db.select().from(conversionGoals).where(eq(conversionGoals.accountId, accountId)).orderBy(desc(conversionGoals.primary), desc(conversionGoals.priority));
}
export async function createConversionGoal(accountId: number, value: Omit<typeof conversionGoals.$inferInsert, "accountId" | "id">) {
  const db = await getDb(); if (!db) throw new Error("DB unavailable");
  const [r] = await db.insert(conversionGoals).values({ ...value, accountId }); return r.insertId;
}
export async function getOwnedConversionGoal(id: number, accountId: number) {
  const db = await getDb(); if (!db) return undefined;
  return (await db.select().from(conversionGoals).where(and(eq(conversionGoals.id, id), eq(conversionGoals.accountId, accountId))).limit(1))[0];
}
export async function updateOwnedConversionGoal(id: number, accountId: number, value: Partial<typeof conversionGoals.$inferInsert>) {
  const db = await getDb(); if (!db) return;
  await db.update(conversionGoals).set(value).where(and(eq(conversionGoals.id, id), eq(conversionGoals.accountId, accountId)));
}
export async function createConversionEvent(accountId: number, value: Omit<typeof conversionEvents.$inferInsert, "accountId" | "id">) {
  const db = await getDb(); if (!db) throw new Error("DB unavailable");
  if (value.externalEventId) {
    const existing = await db.select({ id: conversionEvents.id }).from(conversionEvents).where(and(eq(conversionEvents.accountId, accountId), eq(conversionEvents.externalEventId, value.externalEventId))).limit(1);
    if (existing[0]) return { id: existing[0].id, duplicate: true };
  }
  try {
    const [r] = await db.insert(conversionEvents).values({ ...value, accountId }); return { id: r.insertId, duplicate: false };
  } catch (error) {
    if (value.externalEventId && (error as { code?: string }).code === "ER_DUP_ENTRY") {
      const existing = await db.select({ id: conversionEvents.id }).from(conversionEvents).where(and(eq(conversionEvents.accountId, accountId), eq(conversionEvents.externalEventId, value.externalEventId))).limit(1);
      if (existing[0]) return { id: existing[0].id, duplicate: true };
    }
    throw error;
  }
}
export async function listConversionEvents(accountId: number, from: Date, to: Date) {
  const db = await getDb(); if (!db) return [];
  return db.select().from(conversionEvents).where(and(eq(conversionEvents.accountId, accountId), gte(conversionEvents.eventTime, from), lt(conversionEvents.eventTime, to))).orderBy(desc(conversionEvents.eventTime));
}
export async function getOwnedConversionEvent(id: number, accountId: number) {
  const db = await getDb(); if (!db) return undefined;
  return (await db.select().from(conversionEvents).where(and(eq(conversionEvents.id, id), eq(conversionEvents.accountId, accountId))).limit(1))[0];
}
export async function reviseConversionEvent(id: number, accountId: number, value: Partial<typeof conversionEvents.$inferInsert>, changedBy: number, reason: string) {
  const db = await getDb(); if (!db) throw new Error("DB unavailable");
  await db.transaction(async (tx) => {
    const previous = (await tx.select().from(conversionEvents).where(and(eq(conversionEvents.id, id), eq(conversionEvents.accountId, accountId))).limit(1))[0];
    if (!previous) throw new Error("event not found");
    await tx.insert(conversionEventRevisions).values({ accountId, conversionEventId: id, snapshot: JSON.stringify(previous), changedBy, reason });
    await tx.update(conversionEvents).set(value).where(and(eq(conversionEvents.id, id), eq(conversionEvents.accountId, accountId)));
  });
}
export async function createContentStrategy(accountId: number, createdBy: number | null, startDate: string, strategy: { goal: string; audience: string; coreMessage: string; warnings: string[]; items: Array<Record<string, unknown>> }) {
  const db = await getDb(); if (!db) throw new Error("DB unavailable");
  return db.transaction(async (tx) => {
    const [r] = await tx.insert(contentStrategies).values({ accountId, createdBy, startDate, goal: strategy.goal, audience: strategy.audience, coreMessage: strategy.coreMessage, warnings: JSON.stringify(strategy.warnings) });
    const strategyId = r.insertId;
    await tx.insert(contentStrategyItems).values(strategy.items.map((item) => ({ ...item, accountId, strategyId, confidence: Math.round(Number(item.confidence) * 100) })) as typeof contentStrategyItems.$inferInsert[]);
    return strategyId;
  });
}
export async function listContentStrategies(accountId: number) {
  const db = await getDb(); if (!db) return [];
  const strategies = await db.select().from(contentStrategies).where(eq(contentStrategies.accountId, accountId)).orderBy(desc(contentStrategies.startDate)).limit(12);
  if (!strategies.length) return [];
  const items = await db.select().from(contentStrategyItems).where(and(eq(contentStrategyItems.accountId, accountId), inArray(contentStrategyItems.strategyId, strategies.map((s) => s.id))));
  return strategies.map((strategy) => ({ ...strategy, items: items.filter((item) => item.strategyId === strategy.id) }));
}
export async function getOwnedStrategyItem(id: number, accountId: number) {
  const db = await getDb(); if (!db) return undefined;
  return (await db.select().from(contentStrategyItems).where(and(eq(contentStrategyItems.id, id), eq(contentStrategyItems.accountId, accountId))).limit(1))[0];
}
export async function updateOwnedStrategyItem(id: number, accountId: number, value: Partial<typeof contentStrategyItems.$inferInsert>) {
  const db = await getDb(); if (!db) return;
  await db.update(contentStrategyItems).set(value).where(and(eq(contentStrategyItems.id, id), eq(contentStrategyItems.accountId, accountId)));
}
export async function createWeeklyReview(accountId: number, strategyId: number, result: unknown, sampleSize: number) {
  const db = await getDb(); if (!db) throw new Error("DB unavailable");
  try {
    const [r] = await db.insert(weeklyReviews).values({ accountId, strategyId, result: JSON.stringify(result), sampleSize }); return r.insertId;
  } catch (error) {
    if ((error as { code?: string }).code === "ER_DUP_ENTRY") {
      const existing = await getWeeklyReviewForStrategy(strategyId, accountId);
      if (existing) return existing.id;
    }
    throw error;
  }
}
export async function getWeeklyReviewForStrategy(strategyId: number, accountId: number) {
  const db = await getDb(); if (!db) return undefined;
  return (await db.select().from(weeklyReviews).where(and(eq(weeklyReviews.strategyId, strategyId), eq(weeklyReviews.accountId, accountId))).orderBy(desc(weeklyReviews.createdAt)).limit(1))[0];
}
export async function createQualityCheck(accountId: number, value: { postId?: number | null; contentHash: string; status: string; summary: string; aiUsed: boolean; createdBy: number; findings: Array<Record<string, unknown>> }) {
  const db = await getDb(); if (!db) throw new Error("DB unavailable");
  return db.transaction(async (tx) => {
    const [r] = await tx.insert(postQualityChecks).values({ accountId, postId: value.postId, contentHash: value.contentHash, status: value.status, summary: value.summary, aiUsed: value.aiUsed, createdBy: value.createdBy });
    if (value.findings.length) await tx.insert(postQualityFindings).values(value.findings.map((f) => ({ ...f, accountId, qualityCheckId: r.insertId })) as typeof postQualityFindings.$inferInsert[]);
    if (value.postId) {
      const qualityCheckStatus: "ok" | "recommend" | "review" | "blocked" = value.status === "block"
        ? "blocked"
        : value.status as "ok" | "recommend" | "review";
      await tx.update(posts).set({ qualityCheckStatus }).where(and(eq(posts.id, value.postId), eq(posts.accountId, accountId)));
    }
    return r.insertId;
  });
}

/** 今日のAI分析回数（1日の上限判定用） */
export async function countTrendAnalysesToday(accountId: number, since: Date): Promise<number> {
  const db = await getDb();
  if (!db) return 0;
  const rows = await db.select({ c: sql<number>`count(*)` }).from(trendAnalyses)
    .where(and(eq(trendAnalyses.accountId, accountId), gte(trendAnalyses.createdAt, since)));
  return Number(rows[0]?.c ?? 0);
}

/**
 * 学習サイクル用: 期間内に投稿した原稿ごとの成果。
 * トレンドを参照した原稿（trendAnalysisId あり）と未参照の原稿を、同じ条件で並べて返す。
 * アカウントの絞り込みは post_logs 側のスコープで行う。
 */
export async function listPostOutcomes(scope: AccountScope, since: Date) {
  const db = await getDb();
  if (!db) return [];
  const logs = await db.select().from(postLogs).where(and(
    eq(postLogs.status, "posted"),
    gte(postLogs.postedAt, since),
    ownedBy(postLogs.accountId, scope),
  ));
  if (logs.length === 0) return [];
  const byLog = await analyticsByLogId(logs.map((l) => l.id));
  const postIds = logs.map((l) => l.postId).filter((id): id is number => id !== null);
  const postRows = postIds.length
    ? await db.select({ id: posts.id, trendAnalysisId: posts.trendAnalysisId, trendMeta: posts.trendMeta, creationSource: posts.creationSource, strategyItemId: posts.strategyItemId })
        .from(posts).where(inArray(posts.id, postIds))
    : [];
  const postById = new Map(postRows.map((p) => [p.id, p]));
  return logs.map((l) => {
    const a = byLog.get(l.id);
    const p = l.postId !== null ? postById.get(l.postId) : undefined;
    const likes = a?.likes ?? null, replies = a?.replies ?? null, reposts = a?.reposts ?? null, views = a?.views ?? null;
    return {
      logId: l.id, postId: l.postId, content: l.content, postedAt: l.postedAt,
      usedTrend: !!p?.trendAnalysisId,
      trendMeta: p?.trendMeta ?? null,
      creationSource: p?.creationSource ?? "manual",
      strategyItemId: p?.strategyItemId ?? null,
      likes, replies, reposts, views,
      /** 分析値が1件も無い投稿は「未取得」として率を出さない */
      hasAnalytics: !!a,
    };
  });
}

// ── 受信箱（Threadsの返信管理） ───────────────────────────────────────────────

export type UpsertThreadReply = {
  accountId: number;
  externalId: string;
  rootMediaId: string | null;
  rootPermalink: string | null;
  username: string | null;
  text: string | null;
  permalink: string | null;
  postedAt: Date | null;
  hideStatus: string | null;
};

/**
 * 返信の保存。同じ (accountId, externalId) は行を増やさず更新する。
 * 利用者が付けた status（既読/返信済み）と返信内容は上書きしない。
 */
export async function upsertThreadReply(row: UpsertThreadReply) {
  const db = await getDb();
  if (!db) return;
  await db.insert(threadReplies).values(row).onDuplicateKeyUpdate({
    set: {
      rootMediaId: row.rootMediaId, rootPermalink: row.rootPermalink, username: row.username,
      text: row.text, permalink: row.permalink, postedAt: row.postedAt, hideStatus: row.hideStatus,
      fetchedAt: new Date(),
    },
  });
}

/** 指定アカウントの返信一覧。新しい順 */
export async function listThreadReplies(
  accountId: number,
  opts: {
    status?: ("unread" | "read" | "replied")[]; limit?: number;
    /** 自分自身の返信（スレッドの続き）を除く。既に保存済みの行にも効く（削除はしない） */
    excludeUsername?: string | null;
  } = {}
) {
  const db = await getDb();
  if (!db) return [];
  const conds = [eq(threadReplies.accountId, accountId)];
  if (opts.status?.length) conds.push(inArray(threadReplies.status, opts.status));
  if (opts.excludeUsername) {
    // or() は型上 undefined を返しうるが、ここは常に2件渡すので実際には起きない
    conds.push(or(isNull(threadReplies.username), ne(threadReplies.username, opts.excludeUsername))!);
  }
  return db.select().from(threadReplies).where(and(...conds))
    .orderBy(desc(threadReplies.postedAt)).limit(opts.limit ?? 100);
}

export async function getOwnedThreadReply(id: number, accountId: number) {
  const db = await getDb();
  if (!db) return undefined;
  const rows = await db.select().from(threadReplies)
    .where(and(eq(threadReplies.id, id), eq(threadReplies.accountId, accountId))).limit(1);
  return rows[0];
}

export async function setThreadReplyStatus(id: number, accountId: number, status: "unread" | "read" | "replied") {
  const db = await getDb();
  if (!db) return;
  await db.update(threadReplies).set({ status })
    .where(and(eq(threadReplies.id, id), eq(threadReplies.accountId, accountId)));
}

/** 返信送信の成功後に呼ぶ。送った内容と日時を残し、状態を「返信済み」にする */
export async function markThreadReplyReplied(id: number, accountId: number, content: string, now: Date = new Date()) {
  const db = await getDb();
  if (!db) return;
  await db.update(threadReplies).set({ status: "replied", repliedContent: content, repliedAt: now })
    .where(and(eq(threadReplies.id, id), eq(threadReplies.accountId, accountId)));
}

/** 未読件数（サイドバーのバッジ表示用） */
export async function countUnreadThreadReplies(accountId: number, excludeUsername?: string | null): Promise<number> {
  const db = await getDb();
  if (!db) return 0;
  const conds = [eq(threadReplies.accountId, accountId), eq(threadReplies.status, "unread")];
  if (excludeUsername) {
    conds.push(or(isNull(threadReplies.username), ne(threadReplies.username, excludeUsername))!);
  }
  const rows = await db.select({ c: sql<number>`count(*)` }).from(threadReplies).where(and(...conds));
  return Number(rows[0]?.c ?? 0);
}

// ── 受信箱: 自動返信テンプレート ────────────────────────────────────────────

/** アカウントのテンプレート一覧。登録順（id昇順）で返す（一致判定の優先順位に使う） */
export async function listReplyTemplates(accountId: number) {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(replyTemplates).where(eq(replyTemplates.accountId, accountId)).orderBy(replyTemplates.id);
}

export async function getOwnedReplyTemplate(id: number, accountId: number) {
  const db = await getDb();
  if (!db) return undefined;
  const rows = await db.select().from(replyTemplates)
    .where(and(eq(replyTemplates.id, id), eq(replyTemplates.accountId, accountId))).limit(1);
  return rows[0];
}

export async function createReplyTemplate(accountId: number, keywords: string[], replyText: string): Promise<number> {
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  const [r] = await db.insert(replyTemplates).values({
    accountId, keywords: JSON.stringify(keywords), replyText,
  });
  return r.insertId;
}

export async function updateReplyTemplate(
  id: number, accountId: number,
  data: Partial<{ keywords: string[]; replyText: string; enabled: boolean }>
) {
  const db = await getDb();
  if (!db) return;
  const set: Record<string, unknown> = {};
  if (data.keywords) set.keywords = JSON.stringify(data.keywords);
  if (data.replyText !== undefined) set.replyText = data.replyText;
  if (data.enabled !== undefined) set.enabled = data.enabled;
  if (Object.keys(set).length === 0) return;
  await db.update(replyTemplates).set(set)
    .where(and(eq(replyTemplates.id, id), eq(replyTemplates.accountId, accountId)));
}

export async function deleteReplyTemplate(id: number, accountId: number) {
  const db = await getDb();
  if (!db) return;
  await db.delete(replyTemplates).where(and(eq(replyTemplates.id, id), eq(replyTemplates.accountId, accountId)));
}

// ── エンゲージメント（他アカウントの投稿へのコメント） ──────────────────────

export type InsertEngagementComment = {
  accountId: number;
  targetExternalId: string;
  targetType: "post" | "reply";
  trendPostId: number | null;
  targetUsername: string | null;
  targetPermalink: string | null;
  targetSummary: string | null;
  content: string;
  threadsCommentId: string | null;
};

/** コメント送信の成功後に呼ぶ。監査用の記録で、送信操作自体はここでは行わない */
export async function createEngagementComment(row: InsertEngagementComment) {
  const db = await getDb();
  if (!db) return;
  await db.insert(engagementComments).values(row);
}

/** 直近のコメント送信履歴。新しい順 */
export async function listEngagementComments(accountId: number, limit = 50) {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(engagementComments)
    .where(eq(engagementComments.accountId, accountId))
    .orderBy(desc(engagementComments.sentAt)).limit(limit);
}

/** 同じ対象へ既にコメント済みかの目安（重複送信の注意表示にだけ使う。ブロックはしない） */
export async function countEngagementCommentsForTarget(accountId: number, targetExternalId: string): Promise<number> {
  const db = await getDb();
  if (!db) return 0;
  const rows = await db.select({ c: sql<number>`count(*)` }).from(engagementComments)
    .where(and(eq(engagementComments.accountId, accountId), eq(engagementComments.targetExternalId, targetExternalId)));
  return Number(rows[0]?.c ?? 0);
}

// ── X（旧Twitter）連携 ─────────────────────────────────────────────────────

export async function getXConnection(accountId: number) {
  const db = await getDb();
  if (!db) return undefined;
  const rows = await db.select().from(xConnections).where(eq(xConnections.accountId, accountId)).limit(1);
  return rows[0];
}

export type UpsertXConnection = {
  accountId: number; xUserId: string; xUsername: string | null; accessToken: string;
  refreshToken: string | null; tokenExpiresAt: Date | null; scopes: string | null;
};

/** 連携・再連携。同じクライアントアカウントの行はトークンを差し替える */
export async function upsertXConnection(row: UpsertXConnection) {
  const db = await getDb();
  if (!db) throw new Error("DB unavailable");
  const { accountId, ...rest } = row;
  await db.insert(xConnections).values({ accountId, ...rest, connectedAt: new Date() })
    .onDuplicateKeyUpdate({ set: { ...rest, connectedAt: new Date() } });
}

/** トークン更新の結果だけを書く（ユーザー名などは触らない） */
export async function updateXConnectionTokens(
  accountId: number, tokens: { accessToken: string; refreshToken: string | null; tokenExpiresAt: Date | null }
) {
  const db = await getDb();
  if (!db) return;
  await db.update(xConnections).set(tokens).where(eq(xConnections.accountId, accountId));
}

export async function deleteXConnection(accountId: number) {
  const db = await getDb();
  if (!db) return;
  await db.delete(xConnections).where(eq(xConnections.accountId, accountId));
}

