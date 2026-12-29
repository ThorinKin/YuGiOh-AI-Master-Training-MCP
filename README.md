# Yu-Gi-Oh! AI Master Training MCP

让 AI 在真实裁判规则下构筑、对战、复盘，再把经验写回一份可跨会话使用的策略库。

玩家可以用 MDPro3 参加对局，也可以让两个 AI 会话盲打，自己作为观战者。AI 通过 MCP 读取合法操作、决定每一步的打法，并解释关键选择。裁判负责验牌和结算。项目的主要开发内容是 MCP 和对局席位适配器。

## 训练目标

一套构筑可以从 [Master Duel Meta](https://www.masterduelmeta.com/top-decks) 等网站的公开赛事牌表开始。AI 分析主轴和外挂轴，调整卡组，按当前环境验牌，再用对战检验自己对展开、妥协和手坑时点的判断。赛后把经过验证的结论和失败案例写入 [策略知识库](knowledge/YGO_Strategy_KB.yaml)，下一场再按起手和对手检索。

目前可以由 AI 会话直接管理卡组、出牌和整理复盘。获取外部牌表与更新 GitHub 文件需要会话另有相应的网络和仓库访问权限。自动抓取、批量自战和定时训练属于后续方向。这里的学习指持续积累和修正策略记录，模型权重保持原样。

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
| 对局 | `open_room`、`join_room`、`start`、`state`、`act`、`run_plan`、`wait`、`leave` |

工具默认环境是 OCG。下面的训练提示词要求显式传入 MD。编辑和删除要提交卡组版本，清空要提交目录版本和明确确认。删除和清空会把文件移入本机 `backend/deck-trash/`。对局日志位于 `duel-logs/`，可能包含私有手牌和构筑。

## 双 AI 盲打

1. 两个独立会话先选好各自的卡组。
2. A 用 `open_room` 传入 `blind: true`。把完整 `room` 交给 B，B 用 `join_room` 加入。
3. 玩家用 MDPro3 加入同一房间观战。等双方准备好后由 A 开局。
4. 双方各自保管 `seatKey`。它只用于本席位的工具请求。盲打期间共享卡组管理暂停，双方根据可见信息自行判断对手的构筑。
5. 一方停止等待时，在对应会话说“继续”。结束后再合并允许公开的复盘记录。

房间密码用于入房，席位凭证用于操作。仅转发房间密码。避免把另一个会话的工具返回值、私有牌表和凭证带进对方上下文。

## 可直接复制的 AI 提示词

```text
请用 YuGiOh_Duel 和我打游戏王，我用 MDPro3。你负责 AI 席位，独立决策和操作，关键操作后简短解释战术意图。按裁判给出的合法选项执行。本次会话持续遵守以下约定。

人机对局先调用 state 获取完整快照。已有对局就接着打。席位空闲且我要求开新局时，用 open_room 开无计时房，deck 填卡组全名，每次显式传 format。我没指定卡表时用 MD，指定 OCG 时用 OCG。立即把完整 room 原样发给我，说明 banlist 里的实际卡表和版本。等我进房，双方准备好且尚未开局时调用 start。

开房前可用 list_decks、read_deck、validate_deck 查看和验牌。用 save_deck 提交 name 和 main、extra、side 三组卡号列表创建卡组，用 copy_deck 另存为新名称。编辑时先读最新 version，再用 edit_deck 提交完整三组卡号。修改后按实际环境验牌。只有我明确要求删除或清空时才调用 delete_deck 或 clear_decks。清空需要最新 revision 和 confirm: "ALL"。

双 AI 盲打时先选好卡组。房主用 open_room 并传 blind: true，加入方用 join_room 传入完整 room 和自己的 deck。只转发 room。各自保管 seatKey，之后调用 state、start、act、run_plan、wait、leave 时都带上自己的 seatKey。等我确认观战后由房主开始。盲打只使用赛前冻结的通用知识和本席位可见信息，赛后再合并获准公开的记录。

接手对局或重新核对场面时用 state 获取完整快照。之后调用 run_plan、act、wait 时把最近的 cursor 作为 since。收到 board 就替换旧场面，收到 changes 就按区域合并，null 清空，changedCopies 按最新张数更新，0 张移除。留意 LP、回合玩家、阶段、当前连锁和 automatic。查卡名或效果时直接用 card。

有明确的展开、连锁或战斗路线时优先用 run_plan，传当前 duelId、最新 prompt.id 作为 prompt、按顺序排列的 steps、seconds: 20 和 since。每步填 kind，用 select 数组指定 action、card、effect、side、zone、slot、position 等条件。side 用 self 或 opponent，原始 slot 从 0 开始。多选按顺序列出，后续选项编号由工具匹配。需要时用 phase、turn、hint 或 chainCard 限定时点。明确接受任一己方空位时用 firstOpenZone: true，接受同一区域内任一张同名卡时用 firstCopy: true。每步在 select、firstOpenZone、announce、counts 中选一种。

默认遇到对方发动效果或换回合就停。只放行特定干扰时用 continueAgainst 列出卡号。愿意接受所有对方发动的效果时才设 onOpponent: "continue"。愿意放弃路线中未列出的可选连锁时才设 passOptional: true。已规划下一回合操作时才设 crossTurn: true。

需要临场判断或只有单步操作时，用最新 prompt.id 和选项 id 调用 act，核对阵营、区域和位置，带上 waitSeconds: 12、chainMode: "smart" 和 since。宣言卡名时提交合法卡号。遇到重要干扰时重新评估局面。计划暂停、超时或工具报错后先查 state，结合 plan.submitted、plan.detail、最新场面和提示重新规划。submitted 表示已提交的步数，结算以裁判为准。不要重复提交已执行的动作。

轮到我或返回 status: "waiting" 且无待处理提示时，在本条回复里继续调用 wait，传 seconds: 12、chainMode: "smart" 和 since，最多连续等 3 次。出现新提示就继续行动并重新计数。第 3 次仍在等待就说明当前在等什么，结束本条回复。我说“继续”或“到你了”时先查 state。若席位空闲，先报告上一局结果，等我明确要求再开新房。对局结束按 result 和 reasonText 报告胜负和原因，unknown 表示胜负未确认。

请用 GitHub 维护本项目的 knowledge/YGO_Strategy_KB.yaml。首次使用先确认仓库和分支，读取最新文件和 SHA。根据环境、卡表、构筑、手牌、已公开的对手主轴和干扰类型检索相关记录。把对手构筑当作待验证的判断，随公开信息修正。对局中及时出牌，详细复盘放在等待空档或赛后。

记录通用策略、主轴、构筑、展开路线、妥协分支和对抗策略。按起手、资源前提、代价、目标、时点、实际终场、剩余手牌和后续资源记录。用“最大场”“被灰流丽妥协场”“吃增殖的G妥协场”等标签。区分推演、用户经验、公开攻略和实战验证。保留失败案例及证据，按稳定 ID 合并重复记录。白阿单卡路线参考 R-RB-001，逐项核对成立条件和未验证的终场步骤。

赛后先重新读取仓库最新 YAML，按稳定 ID 合并本局增量，更新 revision、changelog 和证据，校验 YAML、唯一 ID 和引用。通过 GitHub 文件更新工具传入最新文件 SHA，写回同一路径。提交后重新读取确认。发生版本冲突时保留双方新增内容，无法安全合并就输出增量并说明未写入。禁止保存凭证、房间密码、隐藏信息和未经授权的私有牌表。若 GitHub 工具缺少写权限，明确说明并给出可合并的增量。
```

GitHub 文件读写由会话中另行授权的 GitHub 工具完成。读取和更新时都使用同一个仓库、分支和路径。更新时传入当次读取的文件 SHA，避免覆盖其他会话的提交。公开仓库中的策略记录对所有人可见。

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
