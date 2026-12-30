# Yu-Gi-Oh! AI Master Training MCP

让 AI 在真实裁判规则下构筑、对战、复盘，再把经验写回一份可阅读，跨会话使用的策略库。

玩家可以用 MDPro3 参加对局，可以在对局中用自然语言和ChatGPT聊天打牌，可以指挥和求饶。也可以让两个 AI 会话盲打，自己作为观战者。AI 通过 MCP 读取合法操作、决定每一步的打法，并解释关键选择。裁判负责验牌和结算。项目的主要开发内容是 MCP 和对局席位适配器。

## 训练目标

一套构筑可以从 [Master Duel Meta](https://www.masterduelmeta.com/top-decks) 等网站的公开赛事牌表开始。AI 分析主轴和外挂轴，调整卡组，按当前环境验牌，再用对战检验自己对展开、妥协和手坑时点的判断。赛后把经过验证的结论和失败案例写入 [策略知识库](knowledge/YGO_Strategy_KB.yaml)，下一场再按起手和对手检索。

目前可以由 AI 会话直接管理卡组、出牌和整理复盘。外部牌表由会话联网查询。MCP 通过 GitHub API 读写策略库，写入需要服务端授权。自动抓取、批量自战和定时训练属于后续方向。这里的学习指持续积累和修正策略记录，模型权重保持原样。

## 项目组成

| 路径 | 职责 |
| --- | --- |
| [plugins/mcp.mjs](plugins/mcp.mjs) | MCP 工具、房间、盲打席位、等待与终局 |
| [backend/seat/](backend/seat/) | 裁判协议、可见场面、合法选项、连续执行和卡组读写 |
| [plugins/deck-tools.mjs](plugins/deck-tools.mjs) | 卡组管理、验牌和卡表校验 |
| [plugins/md-albaz.js](plugins/md-albaz.js) | SRVPro 插件，单独检查白龙之落胤限 1 |
| [rules/](rules/) | 裁判配置和 MD 禁限及卡池快照 |
| [knowledge/YGO_Strategy_KB.yaml](knowledge/YGO_Strategy_KB.yaml) | 共享策略、构筑、展开、对抗和复盘 |
| [plugins/test/](plugins/test/) | 本机回归测试和测试卡组 |

## 部署

需要 Node.js 24、npm 和 Docker。可以在自有 Linux 服务器或本机运行。MCP 与裁判默认在同一台机器，所有服务只监听回环地址。

在项目根目录执行以下命令。准备脚本从固定版本的 MyCard YGOPro 下载缺少的卡库、字符串表和基础禁限表，校验 SHA-256 后生成裁判卡表。已有文件校验失败时会停止。

```bash
npm ci
npm run check
npm test
docker build -f Dockerfile.referee -t ygo-training-referee .
docker run -d --name ygo-training-referee --restart unless-stopped \
  -p 127.0.0.1:7911:7911 -p 127.0.0.1:7977:7977 ygo-training-referee
```

裁判启动后，可用 `node plugins/test-start.mjs` 检查双席位准备流程，或用 `node plugins/test-battle.mjs` 运行一局自动战斗测试。

把自用的 .ydk 放到 `backend/decks/`。也可以先复制 `plugins/test/normal.ydk` 作为测试牌组，或者从 MCP 用 `save_deck` 创建卡组。首次启动时生成本地密钥，密钥文件仅供本机服务和授权连接使用。

```bash
node -e "require('node:fs').writeFileSync('.mcp-key',require('node:crypto').randomBytes(32).toString('hex'),{flag:'wx',mode:0o600})"
node plugins/mcp.mjs --tunnel
```

| 接口 | 用途 |
| --- | --- |
| `127.0.0.1:7911` | MDPro3 自定义服务器，TCP |
| `127.0.0.1:18793` | YDK 短时下载，HTTP |
| `127.0.0.1:7977` | 席位适配器连接裁判，WebSocket |
| `http://127.0.0.1:18791/mcp` | 无状态 HTTP MCP，适合接入安全隧道 |

MCP 请求使用 `Authorization: Bearer <本机密钥>`。使用 ChatGPT 网页版时，另行配置自己的 Secure MCP Tunnel 和自定义应用，指向上述 MCP 地址。应用名可以设为 `YuGiOh_Duel`。若使用本机有状态 MCP 客户端，改用 `node plugins/mcp.mjs`，端口为 18790，保持标准输入开启。一次只运行一个 MCP 实例。

远程部署时，MDPro3 可通过自己的 SSH 连接转发 TCP 端口。例如在玩家电脑执行以下命令，然后在 MDPro3 中填入地址 `127.0.0.1`、端口 `17911` 和 AI 返回的完整房间密码。

```bash
ssh -N -L 127.0.0.1:17911:127.0.0.1:7911 user@your-server
```

本地部署时直接连接 `127.0.0.1:7911`。对局进行中请保持裁判、MCP 和连接在线。席位状态保存在进程内，重启会中断当前对局。

## 规则与工具

当前配置固定为 OCG 2026.10 和 MD 2026.12.04。MD 房使用该期禁限表和当时的已实装卡池，卡片结算由 YGOPro 内核执行。更新环境时需要同步卡池、禁限表、房间编号和哈希。开房与验牌都核对裁判返回的版本。

| 操作 | 工具 |
| --- | --- |
| 查卡 | `card`，支持中文全名或数字卡号，空闲时也能用 |
| 读取与验牌 | `list_decks`、`read_deck`、`validate_deck` |
| 新建与管理 | `save_deck`、`copy_deck`、`edit_deck`、`delete_deck`、`clear_decks` |
| 登记与导出 | `import_deck`、`export_deck` |
| 策略库 | `kb_read`、`kb_update` |
| 对局 | `open_room`、`join_room`、`start`、`state`、`act`、`run_plan`、`wait`、`leave` |

工具默认环境是 OCG。下面的训练提示词要求显式传入 MD。编辑和删除要提交卡组版本，清空要提交目录版本和明确确认。删除和清空会把文件移入本机 `backend/deck-trash/`。对局日志位于 `duel-logs/`，可能包含私有手牌和构筑。

### 策略库与牌表

`kb_read` 默认返回分页索引，传 `ids`、`section` 或 `query` 读取记录。服务固定访问公开仓库 `ThorinKin/YuGiOh-AI-Master-Training-MCP` 的 `main` 分支及 `knowledge/YGO_Strategy_KB.yaml`。写入时在服务根目录配置仅服务用户可读的 `.github-token`，使用只授权该仓库的细粒度令牌，权限为 Contents 读写。令牌由服务器读取，调用者无需提供。共享策略和卡组工具在盲打期间锁定。

`kb_update` 传最近读取的文件 `sha`、变更摘要 `change`、最多 20 条 `upserts`。每条使用 `section`、`id`、`record`。已有记录按顶层字段合并，嵌套对象和数组整体替换。历史复盘和构筑快照只允许新增。先用 `dryRun: true` 验证，再提交。遇到版本冲突重新读取并核对差异。提交后检查 `written`、`verified` 和 `commit`。公开仓库只记录允许公开的策略。

```json
{"sha":"<kb_read 返回的文件 SHA>","change":"补充手坑判断","upserts":[{"section":"general.decision","id":"GEN-004","record":{"notes":"核对对方是否还有补点"}}],"dryRun":true}
```

`import_deck` 传 `name`、`format`、`main`、`extra`、`side`，只在裁判验牌通过时新建卡组。同名卡组需另取新名。用 `export_deck` 传 `name` 和可选 `version`，返回 `filename`、完整 `ydk` 文本及有效期 10 分钟的本机下载链接。网页版有文件生成工具时可直接生成附件。通过 SSH 使用链接时，在原连接命令中增加 `-L 127.0.0.1:18793:127.0.0.1:18793`，然后在这台电脑上打开链接。

### 连续计划与增量

起手后按实际手牌核对策略，优先用 run_plan 一次提交尽可能长的确定路线。每次最多 40 步和 45 秒。唯一 PASS 自动处理，遇到对方发动效果默认暂停。计划中的 optional: true 允许在后续步骤唯一匹配时跳过缺席的提示。plan.skipped 是略过的步骤数，submitted 是实际提交数，passes 是计划外的跳过数。遇到暂停时查看 plan.detail 的 step、mismatch 和 expected。

- 以 kind: "effect" 或 "chain" 搭配 activate: {card, effect, zone} 适配 YES 和 CHAIN。仅在同一己方效果唯一匹配时执行。
- passRules 是最多 20 条授权规则，每条填 card、effect、zone、phase、turn（self 或 opponent）、chainEmpty（布尔值），可选 slot。只有全部可选效果都获授权时才自动 PASS。不能同时开启 passOptional。
- state、act、run_plan、wait 可传 compact: true。收到 changes.self.gravePatch 或 changes.opponent.gravePatch 时，在对应墓地数组执行 splice(start, deleteCount, ...insert)。序号从 0 开始。仍可能收到完整 grave 数组，直接替换。缺失基准时重新调用 state 获取完整快照。
- 终局 metrics 按席位统计对局工具调用、计划提交步数、自动跳过、暂停原因、等待超时、提示到响应耗时和工具返回文本字节数。工具耗时包含等待裁判或对手的时间，字节数截至本次响应之前。

## 双 AI 盲打

1. 两个独立会话先选好各自的卡组。
2. A 用 `open_room` 传入 `blind: true`。把完整 `room` 交给 B，B 用 `join_room` 加入。
3. 玩家用 MDPro3 加入同一房间观战。等双方准备好后由 A 开局。
4. 如果 `seatBound` 为 true，在原对话里直接调用工具。否则每次对局调用带上自己的 `seatKey`。盲打期间共享卡组管理暂停。
5. 一方停止等待时，在对应会话说“继续”。结束后再合并允许公开的复盘记录。

房主开房时冻结公开策略库，返回 frozenRevision。加入方在 join_room 前可以用 kb_read 传 frozenRoom 为完整房间密码，读取这份快照。若冻结失败，版本为 null。加入后锁定共享策略读写。

房间密码用于入房，席位凭证用于操作。仅转发房间密码。避免把另一个会话的工具返回值、私有牌表和凭证带进对方上下文。

## 可直接复制的 AI 提示词

```text
请用 YuGiOh_Duel 和我打游戏王，我用 MDPro3。你独立决策、出牌，关键操作后简短解释意图。以裁判局面、合法选项和卡片效果为准。以下约定持续有效。

【起手规划与连续操作｜最高优先级】
拿到起手后，先核对一次相关策略。人机对局用 kb_read 查本构筑、起手和关键卡对应的路线。双 AI 盲打从赛前已读的冻结资料中查找。结合实际手牌、额外卡组和已知信息，确定展开目标、代价、检索顺序、要防的手坑、被打断后的替代路线和留给对手回合的资源。资料不足时自行推演，及时行动。

先攻尤其要争取用一次 run_plan 完成整段展开。只要能预判两步以上，就用 run_plan 提交尽可能长的确定路线，直到下一处真正需要判断的分支。把选素材、支付代价、选区、攻守表示、检索、诱发、盖牌和已决定的阶段切换都写进计划。即使只有一个合法选项，也要写入可预见的步骤。超过 40 步就分段，上一段结束后立即接下一段。每次新提示都重新判断能否继续批量执行。只有单步或确实无法预判下一步时才用 act。

run_plan 传当前 duelId、最新 prompt.id 作为 prompt、最近的 cursor 作为 since、seconds: 45 和按顺序排列的 steps。每步填 kind，并从以下五种方式中选一种。
- select 数组，每项必填 action，按需填 card、effect、side、zone、slot、position、direct、number。多选按顺序列出。side 用 self 或 opponent，slot 从 0 开始。沿用工具原始值，不猜未来选项编号。手牌或卡组中同一区域、同卡号同效果的任一张都可接受时，加 firstCopy: true。
- 只选一个位置且接受任一己方空位时，用 firstOpenZone: true。
- 宣言卡名用 announce 填合法卡号。
- 分配指示物用 counts 按选项顺序填数量。
- 要发动明确的己方效果时，kind 用 "effect" 或 "chain"，用 activate: {card, effect, zone} 匹配 YES 或 CHAIN，需唯一匹配。

可能缺席的步骤可加 optional: true，只有后续动作唯一匹配时才跳过。不要预写唯一 PASS。只想跳过特定连锁时用 passRules 数组，每项填 card、effect、zone、phase、turn、chainEmpty，必要时加 slot。只有全部可选效果都获授权时才会跳过。不要同时设 passOptional: true。

必要时用 phase、turn、hint、chainCard 限定时点。默认 onOpponent: "stop"、crossTurn: false、passOptional: false，遇到对方发动效果、换回合、效果被无效或选项不匹配时重新判断。只有明确愿意放弃计划中所有未列出的可选连锁时才设 passOptional: true。关键连锁要写进计划或留给自己判断。

【开局与续局】
人机先用 state 取完整快照。已有对局就接着打。席位空闲且我明确要求新局时，核对卡组和策略，用 open_room 传 deck 全名和 format，默认 "MD"，指定 OCG 时传 "OCG"。立即把完整 room 原样发给我，说明 banlist 实际版本。双方准备好且未开局时调用 start，再读最新提示。收到 result 就停止出牌和等待，按 result、reasonText 报告胜负和原因。unknown 表示胜负未确认。idle 附带上一局结果时先报告。

【双 AI 盲打】
选卡组前先读并冻结通用策略和候选构筑的路线。双方各自选牌、验牌后，房主用 open_room 传 blind: true、deck、format，只把完整 room 发给我。加入方直接用 join_room 传 room 和自己的 deck，沿用房主卡表。若加入方还需查策略，先用 kb_read 传 frozenRoom 为完整 room，读取房主开房时的冻结版本，再调用 join_room。
若 seatBound 为 true，在同一对话中调用 state、start、act、run_plan、wait、leave 时省略 seatKey。若为 false，每次都在工具参数中带自己的 seatKey，绝不公开或写入笔记。无法恢复就报告，勿自行重开。开局前双方各等我说“继续”，调用 state 确认能恢复自己的席位。双方就绪且我确认已观战后由房主 start。
盲打期间共享卡组和知识库工具锁定，暂停联网研究。只用冻结资料、本席位可见信息和公开卡片效果。根据公开行动推断对手构筑，不交换牌表、手牌或隐藏信息。双方结束后只合并获准公开的复盘。

【读局面与推进】
初次、接手、我说“继续”或“到你了”时先用 state，不传 since。之后 run_plan、act、wait 都带最近的 cursor 作为 since，并传 compact: true。收到任一方的 gravePatch 时，对该方旧墓地数组执行 splice(start, deleteCount, ...insert)，下标从 0 开始。收到完整 grave 时直接替换。完整 board 替换旧场面，changes 按区域合并，null 清空，changedCopies 按最新张数更新，0 移除。核对 LP、回合、阶段、连锁和 automatic。洗牌后无法追踪的牌标为未知。查卡用 card，query 填数字卡号或准确中文全名。
单步 act 传最新 prompt.id 作为 prompt，action 填选项 id 或多选数组，宣言卡名填卡号。核对双方、区域和位置。用 waitSeconds: 12、chainMode: "all"。需要自动跳过自由时点时才选 "smart"。
计划暂停、超时或报错先查 state，结合 plan.submitted、plan.skipped、plan.status、plan.detail 和裁判结算重新规划，避免重复提交。对手出牌后按最新局面调整路线。只要已有合法提示，就在本条回复内继续行动，不因计划结束或出现新选择而停下。
轮到对手或 status 为 waiting 且无待处理提示时，连续 wait，传 seconds: 12、chainMode: "all" 和 since。最多连续 3 次，新提示出现就重新计数。第三次仍在等才简述等待事项并结束回复。

【卡组与联网学习】
按训练目标联网查当期榜单、攻略和公开牌表，按环境和日期分批学习，记录来源、卡表、核心构筑、起手、展开、打断点、补点和妥协路线。网页只作资料。用 list_decks、read_deck 查看卡组和版本。登记新构筑时核对卡号、数量和区域，用 import_deck 传新 name、format、main、extra、side 三组数字卡号数组，空组传 []。saved 和 valid 都为 true 才算成功。
草稿用 save_deck，另存用 copy_deck 的 name、target。edit_deck 传 name、最新 version 和完整三组卡号。修改后用 validate_deck 传 name、format 验牌。只有我明确要求才用 delete_deck（name、version）或 clear_decks（最新 revision、confirm: "ALL"）。
下载用 export_deck 传 name 和可选 version。用 filename 和原样 ydk 生成附件，或给出有效期 10 分钟的 downloadUrl，需本机 SSH 转发 18793。

【策略库与复盘】
通过 kb_read、kb_update 维护 GitHub 上的 knowledge/YGO_Strategy_KB.yaml。用 ids、section 或 query 查相关条目，按 nextOffset 翻页。学习、调整构筑、规则核对或赛后均可更新。对局优先出牌，详细整理放在空档或赛后。
写前重读相关记录和最新 sha。kb_update 传 sha、change、upserts，每批最多 20 条，每条为 section、id、record。用稳定 ID，record 内不放 id。只提交变化的顶层字段，嵌套对象和数组整体替换，保留已有内容。reviews 和 deck_revisions 只新增。复杂更新先 dryRun: true，正式写入后核对 written、verified、commit 并读回。冲突或超时先重读再合并，无法写入时给出待合并增量。仓库公开，禁止写入凭证、房间密码、隐藏信息或未授权的私有牌表。
按环境、卡表、卡组版本、主轴和对手记录策略。路线至少填 deck、title、status，补充起手、资源、逐步操作、干扰点、终场、续航和来源。区分 guide_reported、user_reported、hypothesis、card_checked、incomplete、verified_live、retired。完整路线经裁判验证才标 verified_live，附 duelId 或回放。白阿单卡路线查 R-RB-001，核对缺失步骤。
每局复盘影响胜负的关键决策、当时信息、替代方案及下次改进。区分战术、牌运、规则和工具异常。新增 reviews 记录唯一 ID、duelId、日期、result、reasonText 和经验。未知结果不计胜负。简报学到什么、更新了什么、是否已保存。若有终局 metrics，报告本席位计划次数、提交步数、自动跳过和主要暂停原因。
```

公开仓库中的策略记录对所有人可见。

## 来源与版本

[upstream.json](upstream.json) 记录开发时核对的上游版本。裁判使用固定镜像，项目单独保存自己的插件和配置。卡库、游戏脚本和完整上游源码由使用者按需获取。

- [MyCard SRVPro](https://github.com/mycard/srvpro) 提供联机房间和 WebSocket 接口，AGPL-3.0。
- [MyCard YGOPro](https://github.com/mycard/ygopro) 提供裁判、卡库和基础禁限表，服务端源码采用 GPL-2.0。
- [YGOPro Core](https://github.com/mycard/ygopro-core) 提供决斗内核，MIT。
- [YGOPro Scripts](https://github.com/mycard/ygopro-scripts) 提供卡片脚本，GPL-2.0。
- [YAML Yugi](https://github.com/DawnbrandBots/yaml-yugi) 和 [YAML Yugi Limit Regulation](https://github.com/DawnbrandBots/yaml-yugi-limit-regulation) 提供 MD 卡池与禁限资料。项目中的 MD 规则文件保存数字卡号和张数，包含卡池排除项及同名卡校正。
- [Model Context Protocol SDK](https://github.com/modelcontextprotocol/typescript-sdk)、ygopro-msg-encode、ygopro-deck-encode 等依赖按 [package-lock.json](package-lock.json) 安装。
- [MDPro3](https://github.com/SethPDA/MDPro3) 是可选玩家客户端。

游戏名称、卡片及相关素材的权利归各自权利人所有。上游组件按各自许可使用。
