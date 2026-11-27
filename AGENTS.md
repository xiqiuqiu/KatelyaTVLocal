# AGENTS.md

本项目默认读取两个层级的协作准则：

1. 全局协作准则：`G:\Xiqiuqiu_space\All_Projects\week-review\docs\codex-experience-playbook.md`
2. 本项目经验包：`G:\Xiqiuqiu_space\All_Projects\KatelyaTVLocal\docs\codex-project-playbook.md`

后续 Codex 会话开始处理本项目任务前，应先读取全局准则，再读取本项目经验包。全局准则只提供跨项目协作底线；播放器、搜索、Cloudflare/D1、线路测速、AI 找片、播放历史等项目专属规则，以本项目经验包为准。

如果这些文档和用户当前明确指令冲突，以用户当前指令为准。

## 质量验收

提交或创建/更新 PR 前，Agent 必须阅读 [REVIEW.md](REVIEW.md)，执行与本次变更适用的验收规则，并报告当前变更对应的检查证据、未执行项和阻塞。该文档是项目验收规范，不代表 Hook 或 CI 门禁已经启用。

| 播放规则                                                      | 验收检查                                                                                                   |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| 首个已确认可播的批次即可起播，确认前续批验证当前集            | [优选批次测试](src/lib/source-preference-client.test.ts)和[播放页起播集成测试](src/app/play/page.test.tsx) |
| 恢复监听和计时器只处理当前媒体尝试                            | [播放页换线集成测试](src/app/play/page.test.tsx)中的旧 `canplay` 回归                                      |
| 自适应起播采纳近期、同 URL 的本机分片测速，质量标签取视频高度 | [测速测试](src/lib/browser-source-speed.test.ts)和[播放策略测试](src/lib/hls-playback-policy.test.ts)      |
| 缓冲条按实际时间区间显示，切集时清空旧缓冲                    | [ArtPlayer 缓冲条集成测试](src/app/play/page.test.tsx)                                                     |

## Agent skills

### Issue tracker

Issues live in GitHub Issues for `xiqiuqiu/KatelyaTVLocal`. See `docs/agents/issue-tracker.md`.

### Triage labels

Use the default Matt Pocock skills triage labels. See `docs/agents/triage-labels.md`.

### Domain docs

This repo uses a single-context domain docs layout: `GLOSSARY.md` and `docs/adr/`. See `docs/agents/domain.md`.
