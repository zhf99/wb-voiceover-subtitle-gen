# 口播稿与字幕生成器

本地规则技能，零依赖、零联网。核心算法在 `scripts/engine.js`，可直接用 Node 调用。

## 目录
- `SKILL.md` — 触发条件、工作流、输出规范
- `scripts/engine.js` — 人味引擎 v2.1 全部算法（无依赖）
- `scripts/run.js` — stdin/stdout 执行器，便于自动化调用
- `references/` — API 与规则说明

## 调用示例
```bash
echo '{"fn":"speakScript","text":"你的中文稿"}' | node scripts/run.js
```

## 合规
仅做风格自然化，不删改 AI 生成标识，不承诺检测结果。
