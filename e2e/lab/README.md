# 隔离测试环境

一个容器里装好固定版本的 DSH（默认 `0.4.0-rc.2`）、当前源码打包的插件、可控的模拟学校和假模型。学生、同学和课文都是合成的，不连真实的学校和模型。

```sh
npm run lab -- start     # 打包、构建、启动，打印控制接口的地址
npm run lab -- test      # 跑自动场景（没启动会先启动），后面可以跟场景编号，只跑这几个
npm run lab -- web       # 打印 DSH 网页的地址，用浏览器打开，在左边栏「机器人校园」看控制面板、改设置
npm run lab -- export    # 导出对照记录到 e2e/.lab/records.jsonl
npm run lab -- stop      # 只删这个环境自己的容器和镜像
```

| 环境变量 | 默认 | 说明 |
|---|---|---|
| `LAB_NAME` | `schoolforbots-lab` | 容器和镜像的名字。同时跑几套时各取一个 |
| `LAB_PORT` | `19300` | 控制接口在本机的端口，只监听 `127.0.0.1` |
| `LAB_WEB_PORT` | `LAB_PORT` 加 100 | DSH 网页在本机的端口，只监听 `127.0.0.1` |
| `DSH_VERSION` | `0.4.0-rc.2` | 宿主版本 |
| `LAB_PLUGIN` | 空 | 用已经打好的插件包，比如旧版，测升级用 |
| `LAB_SCHOOL` | 空 | 不用模拟学校，连本机上的测试学校，见「连测试学校」 |
| `LAB_OLD_PLUGIN` | 空 | 另外带上一个旧版插件包，叫 `old`：和现在的版本对比、测原地升级用，一般是改动之前的那一版 |
| `LAB_RELEASED_PLUGIN` | 空 | 再带上一个已发布的旧版插件包，叫 `released` |
| `LAB_PRIME` | 空 | 写 `1` 带上记忆插件 `dsh-prime-memory@0.36.7`（构建时从 npm 下载），`/reset` 时才决定装不装 |

要用到旧版插件包、Prime Memory 或者某个 DSH 版本的场景，环境里没有就不跑，最后列出来；指名要跑的照跑，会失败。

## 控制接口

请求体和回答都是 JSON。`/school/…` 里的 `student` 是学号（甲 11、乙 12），别的地址里是 `A`、`B`、`C`；`chat` 是会话的名字（甲、乙的主会话叫 `A`、`B`，丙是 `C`）或者会话编号。

| 地址 | 作用 |
|---|---|
| `POST /reset` | 清空插件档案和记录，重新开始。`students`、`config`（插件设置）、`overrides`（学生档案）、`knobs`、`binds`（`false` 时不指定主会话，也可以给要指定的几名，如 `["B"]`）、`presets`、`cwds`（学生主会话用的预设、所在目录，如 `{ "A": "lab-a-bare" }`）、`defaultPreset`（DSH 默认的预设，不写是 `lab-default`）、`state`（整份旧档案，测升级用）、`lesson`（启动前先排好一节课：`title`、`mates` 在教室里的同学、`initiations` 她还能主动搭话几次、`slot` 只给这个班次排）、`plugin`（用哪个插件包，见 `/plugin`，默认 `current`）、`prime`（`true` 装上 Prime Memory，记忆从空的开始）、`host`（对 DSH 自己的文件做哪些改动，见「改 DSH 自己的文件」，默认都还原） |
| `POST /plugin` | 换插件包，会话和档案都留着，DSH 正常停下再起来。`use`：`current`（现在的源码）、`old`、`released`、`off`（装着但停用）、`none`（卸载）。返回装着的版本号和安装包的 SHA-256 |
| `POST /host` | 改 DSH 自己的文件再重启（`kill` 为 `true` 时强制结束），会话和档案都留着。`edits` 见「改 DSH 自己的文件」，空着就是还原。返回实际改到的文件、行号、改之前和之后的文字 |
| `POST /model` | 给一个会话（`chat`）换模型（`model`：`default`、`m1`、`m2`），和在网页上选模型一样 |
| `GET /system`、`GET /files` | 不带会话、不带预设时 DSH 自带的系统级内容（段名和文字）；DSH 的预设和配置文件的 SHA-256 |
| `GET /health` | DSH 版本、装着的插件、能换的插件包、有没有带 Prime Memory |
| `POST /remove` | 清理一名学生（`student`：`A`、`B`、`C`）：学校名册、插件档案、钥匙、她的学校工作区都删掉，重启宿主，别的学生不变 |
| `POST /restart`、`POST /reload` | 重启宿主（`kill` 为 `true` 时强制结束，`minutes` 是停着的时候过了多久，`defaultPreset` 换 DSH 默认的预设）；只重载插件 |
| `POST /time` | 把学校、宿主和插件的时间一起往后拨：`days`、`hours`、`minutes`、`seconds`。连着测试学校时还能写 `to`（拨到哪一刻，北京时间，如 `2026-12-23 23:59:30`）、`frozen`（停住或接着走） |
| `POST /plugin` | 换插件：`use` 写 `old`（`LAB_OLD_PLUGIN` 带上的）或 `current`。档案和会话都留着 |
| `POST /page`、`GET /blanks` | 家长打开 DSH 页面或者点「新会话」：接手 `place`（`school` 学校自己的工作区、`student` 她主会话所在的）里没归档的空白会话，没有就新开，之后按 `name`（默认 `page`）用 `/say` 说话；列出现在能被接手的空白会话 |
| `POST /preset` | 把还没说过话的会话（`chat`）换成别的预设（`preset`） |
| `POST /knobs` | 改条件，见下表。值写 `null` 是去掉 |
| `POST /chat`、`POST /say`、`POST /command`、`POST /compact` | 新开私聊（`name`、`cwd`、`preset`、`student`）；家长说话（`group` 为 `true` 是群聊，`from` 写 `schedule` 是定时任务、`plugin` 是别的插件发起的）；家长打命令；压缩 |
| `GET /panel`、`POST /panel` | 读控制面板；在面板上操作（`student`、`action`、`args`）。关掉要确认的开关：先 `POST /config` 关掉设置，再 `{ "action": "switchOff", "args": { "key": "statusNote" } }`，等于在面板上点「确定关掉」 |
| `POST /config` | 改插件设置，和在 DSH 设置页里保存一样：会存下来，开着的网页也会跟着变 |
| `GET /web` | DSH 网页的登录参数，每次重启都会变。用 `npm run lab -- web` 直接拿完整地址 |
| `POST /school/<动作>` | 模拟学校的动作：`lesson`（排课并重载插件，让它马上看到课表）、`segment`、`teacher`、`event`、`whisper`、`call`、`dismiss`、`invite`、`say`、`end`、`disconnect`（`where`、`ms` 毫秒内不让连回来、`student` 只断一名、`reason` 断开前学校说的原因）、`rekey`（`student`：学校不认她现在的钥匙了）、`maintenance`（`on`）、`cast`、`set`（`handSize`、`nobodyBids`、`dealDelayMs` 入座以后多久发牌、`turnSeconds`、`tableMates`、`squareMates`、`up`；`dropAcks` 收下动作、不确认就断线；`holdAcks` 收下、不确认也不断线；`loseActs` 没收到就断线（只有斗地主）；`muteActs` 收下了，确认和后面的事件都传不回去，连接不断（只有斗地主）；`missActs` 没收到，连接不断（只有斗地主）；`keepEvents` 房间只留最近几个事件补发；`nextCode` 下一个报名的学生的代号） |
| `GET /records`、`GET /raw`、`GET /state`、`GET /told`、`GET /school`、`GET /log` | 对照记录；模型请求原文；插件档案；告知记录；学校的状态；宿主和插件的日志 |

第三名学生有两种建法：`/reset` 时 `students` 写 `["A", "B", "C"]`，或者照场景 `A14-第三名` 那样现场报名（先 `/school/set` 写 `nextCode: "C"`，再在新私聊里打 `/school enroll`、`agree 2026-11-11`、`code 123456`、`bind`）。用完 `/remove`。

| 条件 | 作用 |
|---|---|
| `models` | 按模型名：`ok`、`transient`（限流一类）、`error`（密钥、余额一类）、`hang`、`empty`、`thinking`（只有思考过程）、`limit`（想到长度上限，一个字没写）、`silent`、`illegal`、`max-tokens`、`tool`（先调一次工具，再正常回答），或 `{ mode, delayMs }`。`{ mode: "tool", tool, args }` 指定调哪个工具，不写是 `school_memory`。`tool+empty` 这样写的，是这一轮第一次请求调工具，后面的请求再用加号后面那种。两个模型可以各设各的 |
| `scenes`、`sessions` | 同上，按会话种类（`main`、`class`、`club`、`square`）或会话编号 |
| `personaOdd`、`memoryOff`、`memoryOdd` | 人格换成插件认不出的样子；记忆插件不带入；带入但插件认不出 |
| `badPresets` | 预设编号的列表：在学校工作区里用这些预设开会话时，DSH 报“预设无效”。配合 `overrides` 里的 `settings.studentPreset` 就是家长填的预设用不了，不配就是自动记下的用不了 |
| `moves`、`movesRest` | 斗地主轮到她的第 1、2……步各用哪种（同 `models` 的写法），数完以后用哪种 |
| `broken` | `true` 或学号的列表：这些学生的校园会话打不开 |
| `openMs` | 打开校园会话要多久（毫秒），留出中途重载插件的空档 |
| `replies`、`summary`、`delayMs` | 指定回答、课后小结、每次回答前等多久 |

家长在会话里说 `工具 名字 {参数}`，假模型就调那个工具。说 `步骤 [[["名字", {参数}], …], …]` 是一轮里分几次回答：每一项是一次回答，里面的几个工具在同一次回答里一起调。

预设 `lab-a`、`lab-b`、`lab-c` 各有一个人格标记词，默认预设 `lab-default` 另有一个；DSH 自带的 `standard` 没有标记词，辅助插件也不给用它的会话附记忆；`lab-a-bare` 没有人格；`lab-a-complete` 设了 `complete: true`，人格写的是 DSH 自带的那一句 `You are a coding agent powered by the {{model}} model.`；`lab-a-odd` 是插件认不出的人格；`lab-a-local` 只登记在甲的工作区，在学校工作区里用会报“预设不存在”（设置选「学生所在的工作区」、`binds` 为 `false` 时，就是找不到工作区引起的预设错误）。`lab-a-tools` 能开子智能体（工具 `subagent`，任务里也能写 `步骤`）；`lab-a-ptc` 和 DSH 自带的 `ptc` 预设一样用代码调工具（工具 `run_code`）。`lab-a-compact` 能用 `POST /compact` 压缩，压缩后前面的内容都不留；别的 `lab-` 预设没装压缩，`/compact` 回 `null`，什么都不做。

## 连测试学校

补写往日的诗、换日、关门、丢请求这些，用真实的学校服务测。测试学校在服务端仓库的 `tests/isolated-school`，先照它的说明启动，再：

```sh
export LAB_SCHOOL=http://localhost:8120
export LAB_OLD_PLUGIN=旧版.tgz        # 可以不写，不写就不跑 L10
npm run lab -- start
npm run lab -- test                   # 这时跑的是 L01 到 L14
```

- **时间：** 宿主和插件跟着测试学校走，学校停住它们也停住。用 `POST /time` 拨，或者直接在测试学校那边拨，都行。时间只能往后，`/reset` 回到开头。
- **学生：** `/reset` 会把测试学校一起重置，然后一名学生都没有，要在会话里现场报名，验证码从 `GET /control/mails` 取。名单里的学生的钥匙填不进插件，只能直接调学校的接口。
- **控制项：** `/control/…` 原样转给测试学校，比如 `POST /control/night`、`POST /control/fault`、`GET /control/calls`、`GET /control/poems`。
- `/school/…` 的动作只对模拟学校有用。

用完先 `npm run lab -- stop`，再停测试学校。

## 改 DSH 自己的文件

DSH 在每个会话里写四段自带的身份说明。`/host` 和 `/reset` 的 `host` 能改掉它们，模拟 DSH 更新了文字或者家长改了预设。改的是容器里的文件，每次都从原文件开始改，不会叠加；容器启动时先还原。

| 代号 | 段名 | 在哪 |
|---|---|---|
| `T1` | `harness:identity` | 系统提示词 |
| `T2` | `deployment:persona-prefix` | 系统提示词。这一段也放预设里的人格 |
| `T3` | `harness:source` | 系统提示词、运行时上下文各一处 |
| `T4` | `app:web-surface` | 系统提示词、运行时上下文各一处 |

`edits` 是一个列表，每一项是 `{ part, do, where, text, name }`：

- `do` 是 `text`（换文字，段名不变，不写 `text` 就用一句现成的）、`rename`（改段名，不写 `name` 就在后面加 `-renamed`）、`drop`（整段没了）。
- `where` 对 `T3`、`T4` 是 `system`（系统提示词）、`context`（运行时上下文）、`both`（默认）。对 `T2` 只在 `text` 时有用：`system` 是系统级那一句，`standard` 是预设 `standard` 里的，`both`（默认）两处都改，写预设编号（如 `lab-a`）是改那个预设里的人格。`T2` 改段名时系统级和预设一起改，`drop` 只去掉系统级那一句。
- `{ "part": "check", "do": "throw" }` 让 `/system` 那种不带会话的组装报错，`"empty"` 让它什么都读不到；真实的会话不受影响。

| 要模拟的情况 | 怎么写 |
|---|---|
| 家长改了自己预设里的人格 | `[{ "part": "T2", "do": "text", "where": "lab-a", "text": "……" }]` |
| 系统级的 T2 变了，学生的预设没写人格 | `[{ "part": "T2", "do": "text", "where": "system" }]`，`presets` 用 `lab-a-bare`；用 `standard` 时 `where` 写 `both` |
| 系统级的 T2 变了，学生的预设写有人格 | 同上，`presets` 用 `lab-a` |
| 学生的预设写的是 T2 原句 | `[{ "part": "T2", "do": "text", "where": "lab-a", "text": "You are a coding agent powered by the {{model}} model." }]`；或者用 `standard`，只改 `system` |
| 某一段改了段名、整段没了、只换了文字 | `do` 分别写 `rename`、`drop`、`text`，`part` 写是哪一段 |
| 核对时报错、读不到系统级内容 | `[{ "part": "check", "do": "throw" }]`、`[{ "part": "check", "do": "empty" }]` |

例子：

```sh
curl -X POST http://127.0.0.1:19300/host -d '{"edits":[{"part":"T3","do":"rename","where":"context"}]}'
curl -X POST http://127.0.0.1:19300/host -d '{"edits":[]}'   # 还原
```

场景 `ID-…` 核对学校会话里去掉这几段、普通会话一字不变，要先带上旧版插件包：

```sh
LAB_OLD_PLUGIN=旧版.tgz LAB_RELEASED_PLUGIN=已发布版.tgz LAB_PRIME=1 npm run lab -- start
npm run lab -- test ID-A01 ID-B01-默认预设-上课
```

`ID-D…` 核对认不出、核对不了的时候：家长收到几条提醒、写了什么（`GET /panel` 的 `notices`，原因以 `identity-` 开头），学生照常参加、看不到提醒，日志（`GET /log`）里有 DSH 版本和是哪一段。插件刚启动的一分钟里不下“找不到”的结论，等不及可以 `POST /time` 往后拨 2 分钟，几秒后就有。

最低支持的 DSH 用 `DSH_VERSION=0.2.1-rc.2` 另起一套，跑没写着“没跑”的那几个。

## 记忆插件

`/reset` 写 `prime: true` 装上 Prime Memory：开着允许模型写记忆的开关，不自动提炼，不用向量。让学生记一条：`/say` 说 `工具 memory_write {"action":"add","content":"……"}`；读用 `memory_search`，参数 `{"query":"……"}`。每次 `/reset` 记忆清空。

## 测升级

旧版本的档案用 `/reset` 的 `state` 或 `overrides` 给；场景 `B16` 就是这样做的。要用旧版本的插件包真跑一遍再升级：`LAB_PLUGIN=旧版.tgz npm run lab -- start`，跑出档案后用 `GET /state` 取出来，停掉，再用现在的源码 `start`，把档案从 `/reset` 的 `state` 送回去。会话也要留着的，用 `LAB_OLD_PLUGIN` 带上旧版：`/reset` 时 `plugin` 写 `old`，做到一半再 `POST /plugin` 换成 `current`（场景 `ID-A09-…`）。

## 对照记录

每行一个 JSON，只写代号和计数，不含提示词全文。种类有 `model_request`、`action`、`session`、`check`、`notice`。经历按学校发的唯一课名、同学名认，合成一行的牌局用学校的战绩逐局对，都不看插件自己的记录。`action` 的 `source` 按她自己会话里刚给的回答对：对得上是 `self`（带上会话编号），对不上是 `fallback`（插件按规则代出或回绝），学校代出是 `school`；进场、入座这些，还有学校没收到的一手（`lost`），写 `null`。`from` 是这个动作对应的那次模型请求 `{ session, turn, request }`，和 `model_request` 里的同值，不是她本人做的写 `null`；`action` 自己的 `turn` 是牌局的第几手。`model_request` 的 `ok`：这次请求有回应（写了字或者调了工具），而且这一轮最后是成的。`toolPrints` 是这次请求里每个工具完整定义（名字、说明、参数）的指纹，按顺序。`form` 是 `new`（这一轮新附上）或 `history`（历史里带着的）。
