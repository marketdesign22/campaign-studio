# X（旧Twitter）連携 — 接続の土台

クライアントアカウントごとに X アカウントを連携しておくための土台です。**投稿・予約・分析はまだ実装していません**（連携しても X には何も投稿しません）。

## 何ができるか（現時点）

- 設定画面の「X（旧Twitter）連携」から、選択中のクライアントアカウントに X を連携・再連携・解除できる
- 連携リンクを発行してクライアントに送れる（7日間有効。Threads の連携リンクと同じ流れ）
- キー未設定の間は「未設定」と手順が表示されるだけで、X には一切通信しない

## 設定手順（費用が発生するのはここから）

1. [X の開発者ポータル](https://developer.x.com/) でプロジェクトとアプリを作る。API は従量課金なので、使う前にクレジットを購入する
2. アプリの **User authentication settings** を開き、次のように設定する
   - App permissions: **Read and write**
   - Type of App: **Web App, Automated App or Bot**（Confidential client）
   - Callback URI: `https://<APP_URL>/api/x/callback`（設定画面の X 連携カードにそのまま表示される）
   - Website URL: アプリの URL
3. **Keys and tokens** の **OAuth 2.0 Client ID and Client Secret** を控える（API Key / Bearer Token ではない）
4. Render の環境変数に設定して再デプロイする
   - `X_CLIENT_ID`
   - `X_CLIENT_SECRET`
5. 設定画面 → 対象のクライアントアカウントを選ぶ → 「X連携リンクを発行」→ クライアントに送る（または自分のブラウザで開いて許可）

## 仕組み

| 層 | ファイル | 役割 |
|---|---|---|
| OAuth | `server/xOAuth.ts` | OAuth 2.0 Authorization Code + PKCE（S256）、トークン交換・更新・失効、`users/me` |
| コールバック | `server/xConnectHandler.ts` | `GET /api/x/callback`。state を検証して `x_connections` に保存 |
| API | `server/routers/x.ts` | `status` / `createConnectLink`（管理者）/ `disconnect`（管理者） |
| 画面 | `client/src/pages/Settings.tsx` の `XConnectionCard` | 未設定・未連携・連携済みの3状態 |
| データ | `x_connections` | クライアントアカウント1件につき1行（`accountId` 一意）。追加型の移行 |

- **X は accounts とは別テーブル**。スケジューラ・トレンド収集・受信箱は accounts を全件回して Threads API を呼ぶため、X を accounts の一種にすると X のトークンで Threads を叩いてしまう。X の投稿を作るときは `x_connections` を明示的に使う
- **state** は有効期限つきの署名済み JWT（対象のクライアントアカウント ID と nonce を持つ）
- **PKCE の code_verifier** は DB に置かず、`JWT_SECRET` と nonce から HMAC で導く。URL に見える state からは計算できないので、認可コードを横取りされてもトークンに交換できない
- **スコープ**: `tweet.read tweet.write users.read media.write offline.access`。投稿（画像含む）と自分の投稿の数値取得まで、第1段階で使う分を最初から要求している（後から増やすと再連携が必要になるため）
- アクセストークンは約2時間で切れる。`refreshXToken` / `xTokenNeedsRefresh` は用意済みで、投稿機能を作るときに使う
- トークンは API 応答・画面・ログに出さない。X のエラーは長いトークン状の文字列を伏せてから扱う

## 次の段階（未実装）

- X への予約投稿（承認フロー・カレンダーと共通）
- AI で X 用に短縮（日本語は約140文字が上限の目安）
- 自分の投稿の数値取得と月次レポートへの合算

料金は従量課金（投稿1件あたり、URL入りは割高）。最新の料金は X の公式ドキュメントで確認すること。
