/**
 * スタンドアロン版の環境変数。Manusプラットフォーム注入変数には依存しない。
 * Railway ではサービスの Variables に設定する（.env.example 参照）。
 */
export const ENV = {
  databaseUrl: process.env.DATABASE_URL ?? "",
  /** セッションJWTの署名鍵。`openssl rand -hex 32` などで生成した値を設定する */
  cookieSecret: process.env.JWT_SECRET ?? "",

  // Google OAuth (https://console.cloud.google.com/apis/credentials)
  googleClientId: process.env.GOOGLE_CLIENT_ID ?? "",
  googleClientSecret: process.env.GOOGLE_CLIENT_SECRET ?? "",
  /** 例: https://your-app.up.railway.app — 未設定ならリクエストから導出 */
  appUrl: process.env.APP_URL ?? "",
  /** ログイン許可メール（カンマ区切り）。未設定なら最初にログインした人が管理者になる */
  allowedEmails: (process.env.ALLOWED_EMAILS ?? "")
    .split(",")
    .map(s => s.trim().toLowerCase())
    .filter(Boolean),

  // Threads OAuth（クライアントが自分で連携するための設定）
  // App ID は Meta for Developers のアプリ、App Secret は Threads API の設定から取得
  threadsAppId: process.env.THREADS_APP_ID ?? "",
  threadsAppSecret: process.env.THREADS_APP_SECRET ?? "",

  // X（旧Twitter）OAuth 2.0。developer.x.com のアプリの「Keys and tokens」→ OAuth 2.0 Client ID / Secret。
  // 未設定の間は X 連携は「未設定」と表示されるだけで、どこにも通信しない
  xClientId: process.env.X_CLIENT_ID ?? "",
  xClientSecret: process.env.X_CLIENT_SECRET ?? "",

  // AIアシスト (OpenAI API)
  openaiApiKey: process.env.OPENAI_API_KEY ?? "",
  openaiModel: process.env.OPENAI_MODEL ?? "gpt-5.6-terra",

  // 通知メール (Resend)。未設定なら通知はサーバーログのみ
  resendApiKey: process.env.RESEND_API_KEY ?? "",
  notifyEmail: process.env.NOTIFY_EMAIL ?? "",
  emailFrom: process.env.EMAIL_FROM ?? "Threads Studio <onboarding@resend.dev>",

  /** 外部cronから /api/scheduled/tick を叩く場合の共有シークレット（内蔵スケジューラのみなら不要） */
  cronSecret: process.env.CRON_SECRET ?? "",
  /** 成果Webhook HMAC署名鍵。レスポンスやログへ出さない */
  conversionWebhookSecret: process.env.CONVERSION_WEBHOOK_SECRET ?? "",

  isProduction: process.env.NODE_ENV === "production",
};
