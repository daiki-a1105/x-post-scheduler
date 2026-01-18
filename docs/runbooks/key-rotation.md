# 暗号化キーローテーション手順書

## 概要

本手順書では、X Post Scheduler のトークン暗号化キーをローテーションする手順を説明します。

## 前提条件

- 本番環境へのアクセス権限
- 環境変数を更新できる権限
- データベースへの読み書きアクセス

## 暗号化形式

### 新形式（v1）
```
v1:keyId:iv:authTag:ciphertext
```

### 旧形式（レガシー）
```
iv:authTag:ciphertext
```

新しいトークンは常に新形式で暗号化されます。旧形式は復号のみサポートされます。

## 環境変数

### 新形式（複数キー対応）

```bash
# JSON形式で複数のキーを定義
ENCRYPTION_KEYS='{"key1":"<64文字のhex>","key2":"<64文字のhex>"}'

# アクティブなキーID（新規暗号化に使用）
ENCRYPTION_ACTIVE_KEY_ID=key1
```

### 旧形式（単一キー、フォールバック）

```bash
ENCRYPTION_KEY=<64文字のhex>
```

## キーローテーション手順

### 1. 新しいキーの生成

```bash
# 32バイト（256ビット）のランダムキーを生成
openssl rand -hex 32
# 例: a1b2c3d4e5f6...（64文字）
```

### 2. 環境変数の更新

#### ステップ 2.1: 新しいキーを追加

既存の `ENCRYPTION_KEYS` に新しいキーを追加します：

```bash
# Before
ENCRYPTION_KEYS='{"key1":"<old-key-hex>"}'
ENCRYPTION_ACTIVE_KEY_ID=key1

# After（key2を追加、まだアクティブにはしない）
ENCRYPTION_KEYS='{"key1":"<old-key-hex>","key2":"<new-key-hex>"}'
ENCRYPTION_ACTIVE_KEY_ID=key1
```

#### ステップ 2.2: アプリケーションをデプロイ

この段階では、アプリケーションは両方のキーで復号できますが、
新しい暗号化は引き続き `key1` で行われます。

#### ステップ 2.3: アクティブキーを切り替え

```bash
ENCRYPTION_ACTIVE_KEY_ID=key2
```

#### ステップ 2.4: 再度デプロイ

これ以降、新しいトークンは `key2` で暗号化されます。

### 3. 既存トークンの再暗号化

#### ドライラン（確認のみ）

```bash
npx tsx scripts/security/rotate-tokens.ts --dry-run
```

出力例：
```
============================================================
Token Re-encryption Script
============================================================
Mode: DRY RUN (no changes will be made)
Batch size: 100
Active key ID: key2
============================================================

Processing batch 1...
  Account abc123: access_token needs rotation (key1 -> key2)
  Account abc123: refresh_token needs rotation (key1 -> key2)
  Batch 1 complete: 50 accounts processed

============================================================
Summary
============================================================
Total accounts processed: 50
Already using active key: 10
Needs rotation: 40
============================================================
```

#### 本番実行

```bash
npx tsx scripts/security/rotate-tokens.ts
```

バッチサイズを調整する場合：
```bash
npx tsx scripts/security/rotate-tokens.ts --batch-size=50
```

### 4. 古いキーの削除

すべてのトークンが新しいキーで再暗号化されたことを確認後、
古いキーを削除できます。

```bash
# Before
ENCRYPTION_KEYS='{"key1":"<old-key-hex>","key2":"<new-key-hex>"}'
ENCRYPTION_ACTIVE_KEY_ID=key2

# After
ENCRYPTION_KEYS='{"key2":"<new-key-hex>"}'
ENCRYPTION_ACTIVE_KEY_ID=key2
```

**警告**: 古いキーを削除すると、そのキーで暗号化されたトークンは復号できなくなります。
必ず `rotate-tokens.ts` スクリプトで全トークンの再暗号化が完了してから削除してください。

## 旧形式からの移行

`ENCRYPTION_KEY` のみを使用している場合、以下の手順で新形式に移行できます：

### ステップ 1: 新しい環境変数を追加

```bash
# 既存の ENCRYPTION_KEY はそのまま維持
ENCRYPTION_KEY=<existing-key-hex>

# 新しいキーを追加
ENCRYPTION_KEYS='{"key1":"<new-key-hex>"}'
ENCRYPTION_ACTIVE_KEY_ID=key1
```

### ステップ 2: デプロイ

この段階で：
- 旧形式のトークンは `ENCRYPTION_KEY` で復号
- 新しいトークンは `key1` で暗号化

### ステップ 3: トークンの再暗号化

```bash
npx tsx scripts/security/rotate-tokens.ts
```

### ステップ 4: 旧キーの削除

すべてのトークンが新形式で再暗号化されたら、`ENCRYPTION_KEY` を削除できます。

## トラブルシューティング

### エラー: "Encryption key not found"

指定されたキーIDが `ENCRYPTION_KEYS` に存在しません。
環境変数を確認してください。

### エラー: "Failed to decrypt token"

トークンの復号に失敗しました。以下を確認してください：
- トークンを暗号化したキーが `ENCRYPTION_KEYS` または `ENCRYPTION_KEY` に含まれているか
- トークンが破損していないか

### 再暗号化スクリプトが途中で失敗した場合

スクリプトは冪等性があります。再実行すれば、既に再暗号化されたトークンはスキップされます。

```bash
# 再実行
npx tsx scripts/security/rotate-tokens.ts
```

## セキュリティに関する注意事項

1. **キーの保管**: 暗号化キーは安全な場所（シークレットマネージャー等）に保管してください
2. **アクセス制限**: キーへのアクセスは最小限の人員に制限してください
3. **監査ログ**: キーの変更は監査ログに記録してください
4. **バックアップ**: キーローテーション前にデータベースのバックアップを取得してください
5. **定期ローテーション**: セキュリティポリシーに従い、定期的にキーをローテーションしてください

## 参考

- `lib/crypto.ts` - 暗号化ユーティリティの実装
- `lib/auth.ts` - トークン暗号化パターンの定義
- `scripts/security/rotate-tokens.ts` - 再暗号化スクリプト
