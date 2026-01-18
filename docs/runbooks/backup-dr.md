# バックアップとDR演習 運用手順書

## 目次

1. [概要](#概要)
2. [PITR（Point-in-Time Recovery）について](#pitrpoint-in-time-recoveryについて)
3. [プロバイダー別設定手順](#プロバイダー別設定手順)
4. [RPO/RTO目標の設定](#rporto目標の設定)
5. [日次バックアップ手順](#日次バックアップ手順)
6. [DR演習手順（月次）](#dr演習手順月次)
7. [緊急時復旧手順](#緊急時復旧手順)
8. [トラブルシューティング](#トラブルシューティング)

---

## 概要

本手順書は X Post Scheduler のデータベースバックアップおよび災害復旧（DR）に関する運用手順を定義します。

### 対象データ

| テーブル | 重要度 | 説明 |
|---------|--------|------|
| `users` | 高 | ユーザーアカウント情報 |
| `accounts` | 高 | OAuth トークン（暗号化済み） |
| `scheduled_posts` | 高 | 予約投稿データ |
| `drafts` | 中 | 下書きデータ |
| `metrics_snapshots` | 中 | 投稿メトリクス |
| `job_runs` | 低 | ジョブ実行履歴 |
| `post_sent_markers` | 高 | 重複投稿防止マーカー |

### 前提条件

- PostgreSQL データベース使用
- プロバイダー: Neon / Supabase / Vercel Postgres のいずれか
- Inngest によるジョブスケジューリング

---

## PITR（Point-in-Time Recovery）について

### PITRとは

Point-in-Time Recovery（PITR）は、データベースを過去の任意の時点に復旧できる機能です。

```
[継続的なWAL（Write-Ahead Log）アーカイブ]
     |
     v
[ベースバックアップ] + [WALログ] = [任意時点への復旧]
```

### PITRのメリット

1. **細かい粒度での復旧**: 秒単位で復旧時点を指定可能
2. **データ損失の最小化**: 障害直前まで復旧可能
3. **人的ミスからの復旧**: 誤ったDELETE/UPDATE操作の取り消し

### PITRの制限事項

| プロバイダー | 保持期間 | 粒度 |
|-------------|----------|------|
| Neon | 7日間（Pro: 30日） | 1分 |
| Supabase | 7日間（Pro: 30日） | 秒単位 |
| Vercel Postgres | 7日間 | 1時間 |

---

## プロバイダー別設定手順

### Neon

#### 初期設定

1. Neon Console にログイン
2. プロジェクト設定 > Branching を有効化
3. PITR の保持期間を設定

```bash
# Neon CLI でのプロジェクト設定確認
neon projects list
neon projects show <project-id>
```

#### PITR設定

```bash
# ブランチ作成（特定時点からの復旧用）
neon branches create \
  --project-id <project-id> \
  --name recovery-branch \
  --parent <branch-id> \
  --point-in-time "2024-01-15T10:30:00Z"
```

#### 自動バックアップ設定

Neon は自動的にWALをアーカイブするため、追加設定は不要です。
ただし、手動でのスナップショット作成を推奨します。

```bash
# 手動ブランチ（スナップショット）作成
neon branches create \
  --project-id <project-id> \
  --name backup-$(date +%Y%m%d) \
  --parent main
```

---

### Supabase

#### 初期設定

1. Supabase Dashboard にログイン
2. Project Settings > Database > Backups に移動
3. Point-in-Time Recovery を有効化（Pro プラン以上）

#### PITR設定

```sql
-- 現在のWAL位置を確認
SELECT pg_current_wal_lsn();

-- リカバリ可能な最古の時点を確認
SELECT oldest_wal_lsn FROM pg_replication_slots;
```

#### バックアップ設定（Dashboard）

1. Database > Backups に移動
2. 「Schedule」タブで日次バックアップを確認
3. 必要に応じてカスタムスケジュールを設定

#### 手動バックアップ

```bash
# pg_dump を使用した論理バックアップ
pg_dump \
  --host=<supabase-host> \
  --port=5432 \
  --username=postgres \
  --dbname=postgres \
  --format=custom \
  --file=backup-$(date +%Y%m%d-%H%M%S).dump

# 暗号化して保存
gpg --symmetric --cipher-algo AES256 \
  backup-$(date +%Y%m%d-%H%M%S).dump
```

---

### Vercel Postgres

#### 初期設定

1. Vercel Dashboard > Storage > Postgres に移動
2. データベースを選択
3. Settings タブで設定を確認

#### バックアップ設定

Vercel Postgres は自動バックアップを提供しますが、追加の手動バックアップを推奨します。

```bash
# 接続情報の取得
vercel env pull .env.local

# pg_dump での手動バックアップ
source .env.local
pg_dump "$DATABASE_URL" \
  --format=custom \
  --file=backup-$(date +%Y%m%d-%H%M%S).dump
```

#### 復旧（Vercel Dashboard）

1. Storage > Postgres > Backups に移動
2. 復旧したい時点を選択
3. 「Restore」をクリック

---

## RPO/RTO目標の設定

### 定義

- **RPO（Recovery Point Objective）**: 許容可能な最大データ損失時間
- **RTO（Recovery Time Objective）**: 許容可能な最大復旧時間

### X Post Scheduler の目標値

| 指標 | 目標値 | 根拠 |
|------|--------|------|
| RPO | 15分 | 予約投稿の最小間隔を考慮 |
| RTO | 1時間 | ユーザー影響を最小化 |

### 目標達成のための施策

#### RPO 15分達成

```yaml
# バックアップ戦略
継続的WALアーカイブ: 有効
論理バックアップ: 日次
スナップショット: 6時間ごと
```

#### RTO 1時間達成

```yaml
# 復旧準備
復旧手順書: 整備済み（本ドキュメント）
DR演習: 月次実施
自動フェイルオーバー: プロバイダー機能を活用
接続プール: 設定済み
```

### 監視アラート設定

```javascript
// 例: バックアップ監視（Vercel Cron または外部サービス）
// lib/monitoring/backup-check.ts

export async function checkBackupStatus() {
  const lastBackup = await getLastBackupTimestamp();
  const now = new Date();
  const diffMinutes = (now - lastBackup) / (1000 * 60);

  if (diffMinutes > 15) {
    await sendAlert({
      type: 'backup_delay',
      message: `最終バックアップから${diffMinutes}分経過`,
      severity: 'warning'
    });
  }
}
```

---

## 日次バックアップ手順

### 自動バックアップ（推奨）

#### GitHub Actions ワークフロー例

```yaml
# .github/workflows/daily-backup.yml
name: Daily Database Backup

on:
  schedule:
    - cron: '0 3 * * *'  # 毎日 03:00 UTC
  workflow_dispatch:

jobs:
  backup:
    runs-on: ubuntu-latest
    steps:
      - name: Install PostgreSQL client
        run: sudo apt-get install -y postgresql-client

      - name: Create backup
        env:
          DATABASE_URL: ${{ secrets.DATABASE_URL }}
        run: |
          pg_dump "$DATABASE_URL" \
            --format=custom \
            --file=backup-$(date +%Y%m%d).dump

      - name: Encrypt backup
        run: |
          gpg --batch --yes --passphrase "${{ secrets.BACKUP_PASSPHRASE }}" \
            --symmetric --cipher-algo AES256 \
            backup-$(date +%Y%m%d).dump

      - name: Upload to S3
        env:
          AWS_ACCESS_KEY_ID: ${{ secrets.AWS_ACCESS_KEY_ID }}
          AWS_SECRET_ACCESS_KEY: ${{ secrets.AWS_SECRET_ACCESS_KEY }}
        run: |
          aws s3 cp backup-$(date +%Y%m%d).dump.gpg \
            s3://your-backup-bucket/x-post-scheduler/$(date +%Y/%m)/

      - name: Cleanup
        run: rm -f backup-*.dump backup-*.gpg

      - name: Verify backup
        run: |
          # バックアップサイズの検証
          SIZE=$(aws s3 ls s3://your-backup-bucket/x-post-scheduler/$(date +%Y/%m)/backup-$(date +%Y%m%d).dump.gpg | awk '{print $3}')
          if [ "$SIZE" -lt 1000 ]; then
            echo "Warning: Backup size is suspiciously small"
            exit 1
          fi
```

### 手動バックアップ手順

#### 1. バックアップ作成

```bash
# 1. 環境変数の読み込み
source .env.local

# 2. バックアップ実行
BACKUP_FILE="backup-$(date +%Y%m%d-%H%M%S).dump"
pg_dump "$DATABASE_URL" \
  --format=custom \
  --verbose \
  --file="$BACKUP_FILE"

# 3. バックアップサイズの確認
ls -lh "$BACKUP_FILE"

# 4. 暗号化
gpg --symmetric --cipher-algo AES256 "$BACKUP_FILE"

# 5. 安全な場所へ保存（例: S3）
aws s3 cp "${BACKUP_FILE}.gpg" s3://your-backup-bucket/manual/
```

#### 2. バックアップ検証

```bash
# 復元テスト（テスト環境で実施）
gpg --decrypt "${BACKUP_FILE}.gpg" > restored.dump
pg_restore --list restored.dump | head -20
```

### バックアップローテーション

| 種類 | 保持期間 | 保存先 |
|------|----------|--------|
| 日次 | 7日 | S3 Standard |
| 週次 | 4週 | S3 Standard-IA |
| 月次 | 12ヶ月 | S3 Glacier |

---

## DR演習手順（月次）

### 演習スケジュール

- **実施日**: 毎月第3土曜日 10:00-12:00 JST
- **参加者**: 開発チーム全員
- **所要時間**: 約2時間

### 演習前チェックリスト

```markdown
[ ] 最新のバックアップが存在することを確認
[ ] テスト環境のデータベースをクリーンアップ
[ ] 復旧手順書の最新版を準備
[ ] チームメンバーへの通知完了
[ ] 演習結果記録用シートを準備
```

### 演習シナリオ

#### シナリオ1: 誤ったデータ削除からの復旧

```markdown
**状況**: オペレーターが誤って `scheduled_posts` テーブルの
一部レコードを削除してしまった

**目標**: 削除前の状態に復旧する

**手順**:
1. 削除発生時刻を特定
2. PITR を使用して削除直前のスナップショットを作成
3. 必要なデータを抽出
4. 本番データベースにデータを復元
```

#### シナリオ2: データベース全体の復旧

```markdown
**状況**: データベースが完全に利用不可になった

**目標**: 最新のバックアップから完全復旧する

**手順**:
1. 最新のバックアップを特定
2. 新しいデータベースインスタンスを作成
3. バックアップからデータを復元
4. アプリケーションの接続先を切り替え
5. 動作確認
```

### 演習実施手順

#### Step 1: 準備（15分）

```bash
# テスト用データベースの準備
# Neon の場合
neon branches create \
  --project-id <project-id> \
  --name dr-drill-$(date +%Y%m%d) \
  --parent main

# 接続情報の取得
neon connection-string --branch dr-drill-$(date +%Y%m%d)
```

#### Step 2: シナリオ実行（60分）

```bash
# シナリオ1: 特定時点への復旧
# 1. 現在のレコード数を記録
psql "$DR_TEST_DATABASE_URL" -c \
  "SELECT COUNT(*) FROM scheduled_posts;"

# 2. テストデータの削除（模擬障害）
psql "$DR_TEST_DATABASE_URL" -c \
  "DELETE FROM scheduled_posts WHERE created_at < NOW() - INTERVAL '7 days';"

# 3. 削除を確認
psql "$DR_TEST_DATABASE_URL" -c \
  "SELECT COUNT(*) FROM scheduled_posts;"

# 4. PITR からの復旧
# （プロバイダーのダッシュボードまたはCLIを使用）

# 5. 復旧確認
psql "$RECOVERED_DATABASE_URL" -c \
  "SELECT COUNT(*) FROM scheduled_posts;"
```

#### Step 3: 結果記録（30分）

```markdown
## DR演習結果報告書

**実施日**: YYYY-MM-DD
**参加者**:
**シナリオ**:

### 結果

| 項目 | 目標 | 実績 | 判定 |
|------|------|------|------|
| 復旧完了時間 | 60分以内 | XX分 | OK/NG |
| データ整合性 | 100% | XX% | OK/NG |
| RPO達成 | 15分以内 | XX分 | OK/NG |

### 発見事項

1.
2.

### 改善アクション

| # | アクション | 担当 | 期限 |
|---|-----------|------|------|
| 1 | | | |
```

#### Step 4: クリーンアップ（15分）

```bash
# テスト用ブランチの削除
neon branches delete dr-drill-$(date +%Y%m%d) --project-id <project-id>
```

---

## 緊急時復旧手順

### 障害レベル定義

| レベル | 状況 | 対応時間 |
|--------|------|----------|
| P1 | DB完全停止、サービス利用不可 | 即時対応 |
| P2 | データ破損、一部機能停止 | 1時間以内 |
| P3 | パフォーマンス劣化 | 4時間以内 |

### P1: データベース完全停止時の復旧

#### 初動対応（0-15分）

```bash
# 1. 状況確認
psql "$DATABASE_URL" -c "SELECT 1;" || echo "DB接続不可"

# 2. エスカレーション
# - Slack #incident チャンネルに通知
# - オンコール担当者に連絡

# 3. ステータスページ更新
# - メンテナンスモード有効化
```

#### 復旧作業（15-60分）

```bash
# === Neon の場合 ===

# 1. プロジェクト状態確認
neon projects show <project-id>

# 2. 最新のブランチ/バックアップを確認
neon branches list --project-id <project-id>

# 3. 新しいブランチを作成（PITR）
neon branches create \
  --project-id <project-id> \
  --name emergency-recovery \
  --parent main \
  --point-in-time "2024-01-15T10:00:00Z"

# 4. 接続文字列を取得
NEW_URL=$(neon connection-string --branch emergency-recovery)

# 5. 環境変数を更新
# Vercel Dashboard または CLI で DATABASE_URL を更新
vercel env rm DATABASE_URL production
vercel env add DATABASE_URL production <<< "$NEW_URL"

# 6. アプリケーション再デプロイ
vercel --prod

# === Supabase の場合 ===

# 1. ダッシュボードでPITR復旧を実行
# Database > Backups > Point in Time Recovery

# 2. または pg_restore を使用
pg_restore \
  --host=<new-host> \
  --port=5432 \
  --username=postgres \
  --dbname=postgres \
  --verbose \
  latest-backup.dump
```

#### 復旧確認（60分以降）

```bash
# 1. データベース接続確認
psql "$NEW_DATABASE_URL" -c "SELECT 1;"

# 2. テーブル存在確認
psql "$NEW_DATABASE_URL" -c "\dt"

# 3. 重要データ確認
psql "$NEW_DATABASE_URL" -c "
  SELECT
    (SELECT COUNT(*) FROM users) as users,
    (SELECT COUNT(*) FROM scheduled_posts) as posts,
    (SELECT COUNT(*) FROM scheduled_posts WHERE status = 'SCHEDULED') as pending
;"

# 4. アプリケーション動作確認
curl -I https://your-app.vercel.app/api/health

# 5. Inngest ジョブ確認
# Inngest Dashboard で保留中のジョブを確認
```

### P2: データ破損時の復旧

```bash
# 1. 破損範囲の特定
psql "$DATABASE_URL" -c "
  SELECT table_name,
         pg_size_pretty(pg_total_relation_size(table_name::regclass)) as size
  FROM information_schema.tables
  WHERE table_schema = 'public';
"

# 2. 破損テーブルの特定レコードを PITR から復旧
# 例: scheduled_posts テーブルの特定期間のデータ

# PITRブランチに接続
psql "$PITR_DATABASE_URL" -c "
  COPY (
    SELECT * FROM scheduled_posts
    WHERE created_at BETWEEN '2024-01-14' AND '2024-01-15'
  ) TO STDOUT WITH CSV HEADER;
" > recovery_data.csv

# 本番DBに復元
psql "$DATABASE_URL" -c "
  BEGIN;
  DELETE FROM scheduled_posts
  WHERE created_at BETWEEN '2024-01-14' AND '2024-01-15';
  \COPY scheduled_posts FROM 'recovery_data.csv' WITH CSV HEADER;
  COMMIT;
"
```

### 復旧後のチェックリスト

```markdown
[ ] データベース接続正常
[ ] 全テーブルのレコード数が妥当
[ ] アプリケーションの全機能が正常動作
[ ] Inngest ジョブが正常にスケジュールされている
[ ] 予約投稿が正しい時刻に実行される
[ ] ログイン/認証が正常に機能
[ ] メトリクス収集が動作している
[ ] 監視アラートが正常に発報される
[ ] インシデント報告書を作成
```

---

## トラブルシューティング

### よくある問題と解決策

#### 1. PITR復旧で指定時点が見つからない

**症状**: `point-in-time not available` エラー

**原因**:
- 指定時点が保持期間外
- WALアーカイブが欠損

**解決策**:
```bash
# 利用可能な復旧ポイントを確認
# Neon
neon branches list --project-id <project-id>

# 最も近い利用可能なポイントを選択
```

#### 2. pg_restore がタイムアウトする

**症状**: 復元中に接続が切れる

**解決策**:
```bash
# タイムアウトを延長
pg_restore \
  --host=<host> \
  --port=5432 \
  --username=postgres \
  --dbname=postgres \
  --verbose \
  --jobs=4 \
  --no-owner \
  backup.dump

# または、一度に1テーブルずつ復元
pg_restore --list backup.dump > toc.txt
# toc.txt を編集して必要なテーブルのみ残す
pg_restore -L toc.txt backup.dump
```

#### 3. 外部キー制約エラーで復元失敗

**症状**: `foreign key constraint violation` エラー

**解決策**:
```bash
# 1. 制約を一時的に無効化
psql "$DATABASE_URL" -c "SET session_replication_role = 'replica';"

# 2. データ復元
pg_restore ...

# 3. 制約を再有効化
psql "$DATABASE_URL" -c "SET session_replication_role = 'origin';"
```

#### 4. 暗号化されたトークンの復旧

**症状**: 復元後にOAuth認証が失敗

**原因**: `ENCRYPTION_KEY` が異なる環境で復元した

**解決策**:
```bash
# 1. 元の環境の ENCRYPTION_KEY を使用
# 2. または、影響を受けるユーザーに再認証を促す

psql "$DATABASE_URL" -c "
  UPDATE accounts
  SET token_status = 'REFRESH_FAILED',
      token_status_updated_at = NOW()
  WHERE access_token IS NOT NULL;
"
```

#### 5. Inngest ジョブの重複実行

**症状**: 復旧後に同じ投稿が重複して送信される

**原因**: `post_sent_markers` テーブルの状態不整合

**解決策**:
```bash
# 1. 処理中のマーカーを確認
psql "$DATABASE_URL" -c "
  SELECT * FROM post_sent_markers
  WHERE status = 'IN_PROGRESS';
"

# 2. 古い処理中マーカーをリセット
psql "$DATABASE_URL" -c "
  UPDATE post_sent_markers
  SET status = 'FAILED'
  WHERE status = 'IN_PROGRESS'
    AND sent_at < NOW() - INTERVAL '1 hour';
"

# 3. Inngest Dashboard で重複ジョブをキャンセル
```

### 連絡先・エスカレーション

| 役割 | 連絡先 | 対応時間 |
|------|--------|----------|
| オンコール担当 | Slack #on-call | 24/7 |
| DB管理者 | dba@example.com | 営業時間 |
| Neon サポート | support@neon.tech | 24/7 (Pro) |
| Supabase サポート | support@supabase.com | 24/7 (Pro) |

---

## 付録

### A. 環境変数一覧

| 変数名 | 説明 | 必須 |
|--------|------|------|
| `DATABASE_URL` | PostgreSQL 接続文字列 | Yes |
| `ENCRYPTION_KEY` | トークン暗号化キー | Yes |
| `BACKUP_PASSPHRASE` | バックアップ暗号化パスワード | Yes |
| `AWS_ACCESS_KEY_ID` | S3アクセス用 | バックアップ保存時 |
| `AWS_SECRET_ACCESS_KEY` | S3アクセス用 | バックアップ保存時 |

### B. 参考リンク

- [Neon PITR Documentation](https://neon.tech/docs/guides/branching-pitr)
- [Supabase Backups](https://supabase.com/docs/guides/platform/backups)
- [Vercel Postgres](https://vercel.com/docs/storage/vercel-postgres)
- [PostgreSQL pg_dump](https://www.postgresql.org/docs/current/app-pgdump.html)
- [PostgreSQL pg_restore](https://www.postgresql.org/docs/current/app-pgrestore.html)

### C. 更新履歴

| 日付 | バージョン | 変更内容 | 作成者 |
|------|-----------|----------|--------|
| 2024-01-15 | 1.0 | 初版作成 | - |
