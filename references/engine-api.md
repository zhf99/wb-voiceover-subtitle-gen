# 人味引擎 v2.0 · API 参考

引擎为纯本地零依赖 JavaScript，导出到 `window.HumanVoice` 与 `module.exports`。所有函数只处理中文文本（画面处方除外）。

## 全局约定

- `ok:false` 表示输入不适用，返回 `msg` 说明原因（英文稿、太短、空输入）。
- 分数：≥70 很重 / ≥50 明显 / ≥30 有点 / <30 干净。
- 力度 `level`：1=轻（只换书面词）/ 2=标准（换词＋软语气＋拆骨架）/ 3=狠（连行业黑话、官腔四字词一起处理）。
- 语速 `wpm`：默认 240 字/分钟；220 沉稳，260 偏快。
- 单行上限 `maxLen`：默认 24；18 以下切得很碎，适合强节奏短视频。

## 文本切分与统计

| 函数 | 签名 | 返回 |
| --- | --- | --- |
| `splitSentences` | `(text)` | 句子数组（吞掉连续标点与收尾引号） |
| `splitParagraphs` | `(text)` | 段落数组 |
| `splitClauses` | `(sentence)` | 逗号级分句数组 |
| `charCount` | `(s)` | 汉字与数字个数（口播计时口径） |
| `basicStats` | `(text)` | `{chars, sentences, paragraphs, avgLen, medianLen, sd, cv, shortRatio, longRatio, sentenceList, paraLens}` |

## 风格指纹

`fingerprint(text)` →
```
{
  ok, metrics: {
    chars, sentences, paragraphs, avgLen, medianLen, sd, cv, shortRatio, longRatio, paraCv,
    punctPer100:{comma,period,question,exclaim,pause,colon,semicolon,dash,ellipsis,quote},
    fillerPer100, fillerTop[], firstPersonPer100, connPer100, connTop[],
    openTop:[{w,n}], concretePer100, questionRatio, exclaimRatio
  },
  tags[], desc[], styleCard, prompt
}
```
- 输入需 ≥120 字中文，建议 500 字以上，且必须是用户本人写的。
- `styleCard` 是可保存的「个人风格卡」；`prompt` 是可直接粘给大模型的「风格指令卡」。
- 指纹只存统计数字，不含原文；浏览器 localStorage 键为 `humanvoice.profile.v1`。

## 口播转写

| 函数 | 签名 | 说明 |
| --- | --- | --- |
| `spokenRewrite` | `(text, level)` | 书面词换口语词，返回 `{text, applied[], guarded}` |
| `splitForSpeech` | `(sentence, maxLen)` | 按语义断点切行 |
| `markStress` | `(sentence)` | 标停顿重音：`／` 气口、`‖` 长停、`「」` 重音 |
| `speakScript` | `(text, opts)` | 综合生成，见下 |

`speakScript(text, {level, wpm, maxLen, stress})` →
```
{
  rows:[{text, chars, dur, pause, stressText, para, start, end}],
  script,            // 带气口/重音标记的口播稿
  plain,             // 纯文本（保留原标点）
  srt,               // 标准 SRT 字幕
  applied:[{from,to,n,label,rule}],
  lang,
  stats:{chars, seconds, wpm, lines, avgLineChars}
}
```

## AI 味诊断

`diagnose(text)` →
```
{
  ok, score, level, levelText,
  sentences:[{text, hits:[{type, reason, fix, level}]}],
  topTags:[{name,n}],
  ...
}
```
- 两类问题：**词的问题**（拔高词、套话开场、翻译腔、名词化）可安全替换；**结构的问题**（三段式、排比、句长雷同、零数字、零立场、段落同构）只能重写。

| 函数 | 签名 | 用途 |
| --- | --- | --- |
| `autoFix` | `(text, level)` | 安全替换，返回 `{text, log[]}` |
| `buildFixPrompt` | `(result, original, profile)` | 生成给大模型的修复指令字符串，可带风格指纹 |

## 画面处方

`videoLib` — 问题库，含 `issues[]`（id/name/weight/fix）与 `ffmpeg{}`（grain/hand/fps/roomtone/silentaudio/grade/combo，每项含 title/why/cmd）。

`videoPrescribe({issues:[id]})` → `{picked[], musts[], cmds[]}`；按 weight 降序排处理优先级，必做项含「先拍一条真的当锚点」「镜头 4–8 秒」「加一个没用的细节」。

问题 ID：`smooth` `float` `light` `hand` `talk` `text` `skin` `sound` `fps` `loop`。

## 一键流水线

`pipeline(text, {level?, wpm?, maxLen?, stress?, video?, issues?})` →
```
{
  ok, lang, level, levelText, score1, score2, levelText1, levelText2,
  top1[], top2[], lines, chars, seconds,
  rows[], plain, script, srt, changes[],
  video, advice
}
```
流程：诊断 → 自动选力度（score≥55 用 3，≥30 用 2，否则 1）→ 口语重写 → 断句标重音 → 复查 → 字幕 → 可选出片处方。`advice` 给出下一步结构化建议。

## 常量

`E.version === '2.1.0'`
