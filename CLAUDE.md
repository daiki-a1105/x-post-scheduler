# X Post Scheduler - Claude Code 設定

## プロジェクト概要
X（Twitter）投稿スケジューラ - Next.js 16 + NextAuth v5 + Prisma + Inngest

## 関連ディレクトリ

### Pine ディレクトリ（AI スクリプト・設計ドキュメント）
```
c:\Users\awata\Documents\pine\
```

重要なファイル:
- `scripts/ai_pair.py` - Claude Code と Codex のペアプログラミング
- `scripts/ai_pipeline.py` - Codex（計画）→ Claude（実装）→ Codex（レビュー）パイプライン
- `x-post-scheduler-implementation-steps.md` - 実装ステップ
- `x-post-scheduler-inngest-design.md` - Inngest 設計
- `x-post-scheduler-schema.prisma` - スキーマ設計
- `x-post-scheduler-screens.md` - 画面設計

## Codex との連携

### Codex CLI で質問する
```bash
echo "質問内容" | codex exec -
```

### AI パイプライン（計画→実装→レビュー）
```bash
cd c:\Users\awata\Documents\pine
python scripts/ai_pipeline.py generate "タスクの説明"
python scripts/ai_pipeline.py review ファイルパス
python scripts/ai_pipeline.py plan "タスクの説明"
```

### ペアプログラミングモード
```bash
cd c:\Users\awata\Documents\pine
python scripts/ai_pair.py "タスクの説明"
```

## 技術スタック
- Next.js 16 (App Router)
- React 19
- NextAuth v5 (Twitter OAuth)
- Prisma + PostgreSQL
- Inngest (非同期ジョブ)
- TanStack Query
- TailwindCSS
- Zod (バリデーション)

## 次のステップ（Codex 推奨）
1. データ整合性の強化（FK制約、ユニーク制約）
2. 失敗復旧のUX/運用（JobRun可視化、再試行）
3. スケジュール管理の拡張（編集、日付フィルタ）
4. メトリクスの継続収集と可視化
5. テスト/監視の整備
