@AGENTS.md

# AIASK 项目说明

`main` 是唯一可信的版本。本地文件夹可能停在旧分支上，动手前先确认。

## 产品方向

- 核心流程：**信件 → 期限 → 回信 → 跟进**，以及 **收据和发票 → 给税务顾问的 Excel**。
- **首要用户：在欧洲（先从德国开始）的华人个体户和小企业主。** 功能取舍以他们为准。同样的功能也面向在国外生活、需要看懂和回复当地信件的人。
- 三大功能：看懂并回复信件；日历、日程和主动提醒；基本文档处理。“关于”页（`/about`）按这个方向介绍，只写已经能做到的事。
- 德国 16 岁以上的高中生只作为以后的小范围试用，不为他们单独排优先级。试用前必须先换成允许服务未成年人的 AI 模型、有家长同意流程、法律页面经律师确认。
- 不往“什么都做”的通用 AI 助手扩散。新功能如果不服务上面的流程或用户，先问项目负责人。

## 产品约定

- 界面只有一个 AI，就是首页聊天（`/home`）。不要再新建独立的 AI 页面。笔记页没有自己的聊天窗，单条笔记和全部笔记都到首页提问。
- 名称统一用 **Files** 和 **Notes**，不用 “Letters & Documents” 和 “Notes & Ideas”（有测试检查）。
- 界面有英语、德语、中文三种语言。新文字同时放进 `messages/` 下的 `en.json`、`de.json` 和 `zh.json`，缺一条测试就会失败；服务器返回的英文提示在 `src/i18n/phrases.ts` 里翻译。德语用 “Sie”，菜单写 Start、Workspace、Kalender、To-do、Notizen、Dateien；中文用简体和“你”。页面里的固定文字用 `useInterfaceText()`（`src/i18n/client.ts`）取得。管理后台只有英语。AI 的回答跟随用户的语言。
- 数字、合计和占比由程序计算，AI 只负责理解和说明。读不准或对不上的内容要明确提醒用户。
- AI 不替用户发送邮件，也不在用户确认前保存任务或日程。
- 信件卡片（`src/lib/letters/`）：期限只用信里引用的原文或程序计算的日期，AI 给出的日期如果不在原文里就不采用。“收到后 14 天”要先问用户哪天收到。涉及异议、解约等法律后果的信，以及第一种回法会替用户同意、拒绝或承诺什么时，不自动起草回信，先由用户选择怎么回。回信里的事实只能来自原信或用户自己写的话，卡片上的选项不算；没有依据的由程序换成方括号空位或提醒用户。提出异议、同意、拒绝、解约、付款、承认这类决定，只有这次的要求里说到了才能写，否则由 `letter-decisions.ts` 去掉并告诉用户。罚款、证人问卷、法院和警察来信一律按法律信件处理（`soundsLegal`）。用户直接打字说“写回信”和点卡片按钮效果相同；没说清怎么回时，重新显示卡片让用户选。期限已过或很可能已过时，卡片最上面要提醒；长的德语法律词由程序和原信对照改正。

## 命令

| 用途 | 命令 |
| --- | --- |
| 开发（连接 AIASK-TEST，端口 3001） | `.\start-aiask-dev.cmd`，说明见 `docs/phase-1i-development-startup.md` |
| 生成路由类型 | `node node_modules/next/dist/bin/next typegen` |
| 类型检查 | `node node_modules/typescript/bin/tsc --noEmit` |
| 全部测试 | `node --test` |
| Lint | `npm run lint` |
| 正式构建 | `npm run build` |

提交前类型检查和测试必须通过，Lint 不能比基线多。`npm run lint` 会列出以前留下的问题，CI 只拦截新增的，比较方法在 `.github/workflows/ci.yml`。CI 还会检查依赖漏洞和行尾空格，并在 Linux 和 Windows 上构建。

## 安全规则

- 密钥只放在服务端环境变量里，不加 `NEXT_PUBLIC_` 前缀，不写进代码、日志、PR 或聊天。应用不使用 Supabase 的 service-role 密钥。
- 这是**公开仓库**：不提交备份、真实用户数据或个人信息，测试只用虚构数据。
- 数据库迁移只新增文件，不修改已经执行过的迁移。每张表都要有行级权限（RLS），并附带 `supabase/tests/` 里的测试；新迁移还要加进 `database-migrations.yml`。
- 正式库和测试库是分开的。顺序是：CI → AIASK-TEST → 备份正式库 → 正式库 → 合并，见 `docs/data-safety.md`。
- 改正式库、改登录设置、删除数据、发送邮件之前，先征得项目负责人同意。

## 工作方式

- 一个功能一个分支，带测试，通过 PR 合并。检查全部通过后才合并。
- 涉及数据库或多个页面的大功能，先列出要改的文件和数据表设计，确认后再写代码。
- 合并到 `main` 会自动部署正式站，分支上每次提交也会触发一次预览部署。部署次数有限，尽量减少提交次数。
- 和项目负责人用中文沟通，少用术语，说清楚哪些已验证、哪些没有。
- 功能改变时，同时更新 `README.md` 和本文件。

## 已知问题

- `tests/unified-workspace-data.test.cjs` 的 “Daily Briefing uses local midnight” 会在运行中切换时区。在本地 Node 24 上会失败，在 CI 的 Node 26 上通过，不代表产品算错了日期。
- 界面上写死了 “DeepSeek”：`home/Home.tsx`、`documents/DocumentLibrary.tsx`、`NotesAIChat.tsx`、`AIDataAccess.tsx`、`settings/page.tsx`（都在 `src/app/` 下）。更换或增加模型时必须一起改，因为这些文字告诉用户数据会发给谁。
- 发票商品明细仍可能漏行。程序会核对合计并提醒，但用户仍要对照原件。
- `src/app/NotesAIChat.tsx` 和 `src/app/notes-ai-chat.css` 已不再使用，可以删除。
- 文件页只有“问 AI 伙伴”一个 AI 入口，会打开首页聊天。旧的接口 `src/app/api/documents/explain`、`src/lib/documents/extract.ts`（浏览器 OCR）和 `src/app/page.tsx` 里的“关联已有待办”已没有入口，可以以后删除。
- 上传的文件只能改标题（`20261226150000_rename_documents.sql`），`documents` 的其他列不能修改。
- `src/app/partners/PartnersExperience.tsx` 已不再使用，`/partners` 只跳转到首页。删除它之前，先改掉读取它的测试。
