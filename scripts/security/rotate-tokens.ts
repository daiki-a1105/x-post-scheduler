#!/usr/bin/env npx tsx
/**
 * トークン再暗号化スクリプト
 *
 * 全Accountのトークンをアクティブキーで再暗号化します。
 * 鍵ローテーション時に使用します。
 *
 * 使用方法:
 *   npx tsx scripts/security/rotate-tokens.ts [--dry-run] [--batch-size=100]
 *
 * オプション:
 *   --dry-run      実際の更新を行わず、対象レコードを表示
 *   --batch-size   一度に処理するレコード数（デフォルト: 100）
 *
 * 必須環境変数:
 *   - DATABASE_URL
 *   - ENCRYPTION_KEYS または ENCRYPTION_KEY
 *   - ENCRYPTION_ACTIVE_KEY_ID（ENCRYPTION_KEYS使用時）
 */

import { PrismaClient } from "@prisma/client";
import {
  reencryptToken,
  getActiveKeyId,
  isEncryptedWithActiveKey,
  getEncryptionKeyId,
  clearKeyCache,
} from "../../lib/crypto";

// コマンドライン引数のパース
interface Options {
  dryRun: boolean;
  batchSize: number;
}

function parseArgs(): Options {
  const args = process.argv.slice(2);
  const options: Options = {
    dryRun: false,
    batchSize: 100,
  };

  for (const arg of args) {
    if (arg === "--dry-run") {
      options.dryRun = true;
    } else if (arg.startsWith("--batch-size=")) {
      const value = parseInt(arg.split("=")[1], 10);
      if (isNaN(value) || value < 1) {
        console.error("Error: --batch-size must be a positive integer");
        process.exit(1);
      }
      options.batchSize = value;
    } else if (arg === "--help" || arg === "-h") {
      console.log(`
Usage: npx tsx scripts/security/rotate-tokens.ts [options]

Options:
  --dry-run          Do not update, just show what would be changed
  --batch-size=N     Process N records at a time (default: 100)
  --help, -h         Show this help message
      `);
      process.exit(0);
    } else {
      console.error(`Unknown option: ${arg}`);
      process.exit(1);
    }
  }

  return options;
}

interface TokenStats {
  total: number;
  needsRotation: number;
  alreadyRotated: number;
  errors: number;
  rotated: number;
}

async function main() {
  const options = parseArgs();
  const prisma = new PrismaClient();

  console.log("=".repeat(60));
  console.log("Token Re-encryption Script");
  console.log("=".repeat(60));

  if (options.dryRun) {
    console.log("Mode: DRY RUN (no changes will be made)");
  } else {
    console.log("Mode: LIVE (tokens will be re-encrypted)");
  }
  console.log(`Batch size: ${options.batchSize}`);

  // 環境変数の確認
  clearKeyCache(); // キャッシュをクリアして最新の環境変数を読み込む
  let activeKeyId: string;
  try {
    activeKeyId = getActiveKeyId();
    console.log(`Active key ID: ${activeKeyId}`);
  } catch (error) {
    console.error("Error: Failed to get active key ID");
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }

  console.log("=".repeat(60));

  const stats: TokenStats = {
    total: 0,
    needsRotation: 0,
    alreadyRotated: 0,
    errors: 0,
    rotated: 0,
  };

  try {
    // 全Accountを取得（バッチ処理）
    let cursor: string | undefined;
    let batchNumber = 0;

    while (true) {
      batchNumber++;
      console.log(`\nProcessing batch ${batchNumber}...`);

      const accounts = await prisma.account.findMany({
        take: options.batchSize,
        ...(cursor
          ? {
              skip: 1,
              cursor: { id: cursor },
            }
          : {}),
        select: {
          id: true,
          provider: true,
          providerAccountId: true,
          access_token: true,
          refresh_token: true,
          id_token: true,
        },
        orderBy: { id: "asc" },
      });

      if (accounts.length === 0) {
        break;
      }

      cursor = accounts[accounts.length - 1].id;

      for (const account of accounts) {
        stats.total++;

        const tokensToProcess: { field: string; value: string | null }[] = [
          { field: "access_token", value: account.access_token },
          { field: "refresh_token", value: account.refresh_token },
          { field: "id_token", value: account.id_token },
        ];

        const updates: Record<string, string> = {};
        let accountNeedsUpdate = false;
        let accountHasError = false;

        for (const { field, value } of tokensToProcess) {
          if (!value) continue;

          const currentKeyId = getEncryptionKeyId(value);
          if (!currentKeyId) {
            // 暗号化されていない（プレーンテキスト）
            console.warn(
              `  Warning: Account ${account.id} has unencrypted ${field}`
            );
            continue;
          }

          if (isEncryptedWithActiveKey(value)) {
            // 既にアクティブキーで暗号化済み
            continue;
          }

          // 再暗号化が必要
          accountNeedsUpdate = true;

          if (options.dryRun) {
            console.log(
              `  Account ${account.id}: ${field} needs rotation (${currentKeyId} -> ${activeKeyId})`
            );
          } else {
            try {
              const reencrypted = reencryptToken(value);
              updates[field] = reencrypted;
              console.log(
                `  Account ${account.id}: ${field} rotated (${currentKeyId} -> ${activeKeyId})`
              );
            } catch (error) {
              accountHasError = true;
              console.error(
                `  Error: Failed to re-encrypt ${field} for account ${account.id}:`,
                error instanceof Error ? error.message : error
              );
            }
          }
        }

        if (accountHasError) {
          stats.errors++;
        } else if (accountNeedsUpdate) {
          stats.needsRotation++;
          if (!options.dryRun && Object.keys(updates).length > 0) {
            await prisma.account.update({
              where: { id: account.id },
              data: updates,
            });
            stats.rotated++;
          }
        } else {
          stats.alreadyRotated++;
        }
      }

      // バッチ処理の進捗表示
      console.log(
        `  Batch ${batchNumber} complete: ${accounts.length} accounts processed`
      );
    }

    // 結果サマリー
    console.log("\n" + "=".repeat(60));
    console.log("Summary");
    console.log("=".repeat(60));
    console.log(`Total accounts processed: ${stats.total}`);
    console.log(`Already using active key: ${stats.alreadyRotated}`);
    console.log(`Needs rotation: ${stats.needsRotation}`);
    if (!options.dryRun) {
      console.log(`Successfully rotated: ${stats.rotated}`);
    }
    if (stats.errors > 0) {
      console.log(`Errors: ${stats.errors}`);
    }
    console.log("=".repeat(60));

    if (options.dryRun && stats.needsRotation > 0) {
      console.log(
        "\nTo apply changes, run without --dry-run flag:"
      );
      console.log("  npx tsx scripts/security/rotate-tokens.ts");
    }

    if (stats.errors > 0) {
      console.log(
        "\nWarning: Some tokens failed to re-encrypt. Check the errors above."
      );
      process.exit(1);
    }
  } catch (error) {
    console.error("Fatal error:", error);
    process.exit(1);
  } finally {
    await prisma.$disconnect();
  }
}

main();
