# 隔离测试环境

一个容器里装好固定版本的 DSH（默认 `0.2.2-rc.5`）、当前源码打包的插件、可控的模拟学校和假模型。学生、同学和课文都是合成的，不连真实的学校和模型。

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
| `DSH_VERSION` | `0.2.2-rc.5` | 宿主版本 |
| `LAB_PLUGIN` | 空 | 用已经打好的插件包，比如旧版，测升级用 |
| `LAB_SCHOOL` | 空 | 不用模拟学校，连本机上的测试学校，见「连测试学校」 |
| `LAB_OLD_PLUGIN` | 空 | 另外带上一个旧版插件包，场景 `L10` 先用它再换成现在的 |

## 控制接口

请求体和回答都是 JSON。`/school/…` 里的 `student` 是学号（甲 11、乙 12），别的地址里是 `A`、`B`、`C`；`chat` 是会话的名字（甲、乙的主会话叫 `A`、`B`，丙是 `C`）或者会话编号。

| 地址 | 作用 |
|---|---|
| `POST /reset` | 清空插件档案和记录，重新开始。`students`、`config`（插件设置）、`overrides`（学生档案）、`knobs`、`binds`（`false` 时不指定主会话，也可以给要指定的几名，如 `["B"]`）、`presets`、`cwds`（学生主会话用的预设、所在目录，如 `{ "A": "lab-a-bare" }`）、`defaultPreset`（DSH 默认的预设，不写是 `lab-default`）、`state`（整份旧档案，测升级用）、`lesson`（启动前先排好一节课：`title`、`mates` 在教室里的同学、`initiations` 她还能主动搭话几次） |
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
| `models` | 按模型名：`ok`、`transient`（限流一类）、`error`（密钥、余额一类）、`hang`、`empty`、`thinking`（只有思考过程）、`limit`（想到长度上限，一个字没写）、`silent`、`illegal`、`max-tokens`、`tool`（先调一次工具，再正常回答），或 `{ mode, delayMs }`。`tool+empty` 这样写的，是这一轮第一次请求调工具，后面的请求再用加号后面那种。两个模型可以各设各的 |
| `scenes`、`sessions` | 同上，按会话种类（`main`、`class`、`club`、`square`）或会话编号 |
| `personaOdd`、`memoryOff`、`memoryOdd` | 人格换成插件认不出的样子；记忆插件不带入；带入但插件认不出 |
| `badPresets` | 预设编号的列表：在学校工作区里用这些预设开会话时，DSH 报“预设无效”。配合 `overrides` 里的 `settings.studentPreset` 就是家长填的预设用不了，不配就是自动记下的用不了 |
| `moves`、`movesRest` | 斗地主轮到她的第 1、2……步各用哪种（同 `models` 的写法），数完以后用哪种 |
| `broken` | `true` 或学号的列表：这些学生的校园会话打不开 |
| `openMs` | 打开校园会话要多久（毫秒），留出中途重载插件的空档 |
| `replies`、`summary`、`delayMs` | 指定回答、课后小结、每次回答前等多久 |

家长在会话里说 `工具 名字 {参数}`，假模型就调那个工具。说 `步骤 [[["名字", {参数}], …], …]` 是一轮里分几次回答：每一项是一次回答，里面的几个工具在同一次回答里一起调。

预设 `lab-a`、`lab-b`、`lab-c` 各有一个人格标记词，默认预设 `lab-default` 另有一个；DSH 自带的 `standard` 没有标记词，辅助插件也不给用它的会话附记忆；`lab-a-bare` 没有人格；`lab-a-odd` 是插件认不出的人格；`lab-a-local` 只登记在甲的工作区，在学校工作区里用会报“预设不存在”（设置选「学生所在的工作区」、`binds` 为 `false` 时，就是找不到工作区引起的预设错误）。`lab-a-tools` 能开子智能体（工具 `subagent`，任务里也能写 `步骤`）；`lab-a-ptc` 和 DSH 自带的 `ptc` 预设一样用代码调工具（工具 `run_code`）。`lab-a-compact` 能用 `POST /compact` 压缩，压缩后前面的内容都不留；别的 `lab-` 预设没装压缩，`/compact` 回 `null`，什么都不做。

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

## 测升级

旧版本的档案用 `/reset` 的 `state` 或 `overrides` 给；场景 `B16` 就是这样做的。连着测试学校时，带上 `LAB_OLD_PLUGIN`，`L10` 在同一个环境里先用旧版、再换成现在的。没有测试学校时，要用旧版本的插件包真跑一遍再升级：`LAB_PLUGIN=旧版.tgz npm run lab -- start`，跑出档案后用 `GET /state` 取出来，停掉，再用现在的源码 `start`，把档案从 `/reset` 的 `state` 送回去。

## 对照记录

每行一个 JSON，只写代号和计数，不含提示词全文。种类有 `model_request`、`action`、`session`、`check`、`notice`。经历按学校发的唯一课名、同学名认，合成一行的牌局用学校的战绩逐局对，都不看插件自己的记录。`action` 的 `source` 按她自己会话里刚给的回答对：对得上是 `self`（带上会话编号），对不上是 `fallback`（插件按规则代出或回绝），学校代出是 `school`；进场、入座这些，还有学校没收到的一手（`lost`），写 `null`。`from` 是这个动作对应的那次模型请求 `{ session, turn, request }`，和 `model_request` 里的同值，不是她本人做的写 `null`；`action` 自己的 `turn` 是牌局的第几手。`model_request` 的 `ok`：这次请求有回应（写了字或者调了工具），而且这一轮最后是成的。`form` 是 `new`（这一轮新附上）或 `history`（历史里带着的）。
