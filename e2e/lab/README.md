# 隔离测试环境

一个容器里装好固定版本的 DSH（默认 `0.2.2-rc.5`）、当前源码打包的插件、可控的模拟学校和假模型。学生、同学和课文都是合成的，不连真实的学校和模型。

```sh
npm run lab -- start     # 打包、构建、启动，打印控制接口的地址
npm run lab -- test      # 跑自动场景（没启动会先启动），后面可以跟场景编号，只跑这几个
npm run lab -- export    # 导出对照记录到 e2e/.lab/records.jsonl
npm run lab -- stop      # 只删这个环境自己的容器和镜像
```

| 环境变量 | 默认 | 说明 |
|---|---|---|
| `LAB_NAME` | `schoolforbots-lab` | 容器和镜像的名字。同时跑几套时各取一个 |
| `LAB_PORT` | `19300` | 控制接口在本机的端口，只监听 `127.0.0.1` |
| `DSH_VERSION` | `0.2.2-rc.5` | 宿主版本 |
| `LAB_PLUGIN` | 空 | 用已经打好的插件包，比如旧版，测升级用 |

## 控制接口

请求体和回答都是 JSON。`student` 是学号（甲 11、乙 12），`chat` 是会话的名字（甲、乙的主会话叫 `A`、`B`）或者会话编号。

| 地址 | 作用 |
|---|---|
| `POST /reset` | 清空插件档案和记录，重新开始。`students`、`config`（插件设置）、`overrides`（学生档案）、`knobs`、`binds`（`false` 时不指定主会话，也可以给要指定的几名，如 `["B"]`）、`presets`、`cwds`（学生主会话用的预设、所在目录，如 `{ "A": "lab-a-bare" }`）、`state`（整份旧档案，测升级用）、`lesson`（启动前先排好一节课） |
| `POST /restart`、`POST /reload` | 重启宿主（`kill` 为 `true` 时强制结束）；只重载插件 |
| `POST /time` | 把学校、宿主和插件的时间一起往后拨：`days`、`hours`、`minutes`、`seconds` |
| `POST /knobs` | 改条件，见下表。值写 `null` 是去掉 |
| `POST /chat`、`POST /say`、`POST /command`、`POST /compact` | 新开私聊（`name`、`cwd`、`preset`、`student`）；家长说话（`group` 为 `true` 是群聊）；家长打命令；压缩 |
| `GET /panel`、`POST /panel` | 读控制面板；在面板上操作（`student`、`action`、`args`） |
| `POST /config` | 改宿主设置页里的插件设置 |
| `POST /school/<动作>` | 模拟学校的动作：`lesson`（排课并重载插件，让它马上看到课表）、`segment`、`teacher`、`event`、`whisper`、`call`、`dismiss`、`invite`、`say`、`end`、`disconnect`（`where`、`ms`）、`maintenance`、`cast`、`set` |
| `GET /records`、`GET /raw`、`GET /state`、`GET /told`、`GET /school`、`GET /log` | 对照记录；模型请求原文；插件档案；告知记录；学校的状态；宿主和插件的日志 |

第三名学生用 `/school/addStudent`（`studentId`、`key`、`ownerName`、`aiName`）建，用 `/school/removeStudent` 清理。

| 条件 | 作用 |
|---|---|
| `models` | 按模型名：`ok`、`transient`（限流一类）、`error`（密钥、余额一类）、`hang`、`empty`、`silent`、`illegal`、`max-tokens`，或 `{ mode, delayMs }`。两个模型可以各设各的 |
| `scenes`、`sessions` | 同上，按会话种类（`main`、`class`、`club`、`square`）或会话编号 |
| `personaOdd`、`memoryOff`、`memoryOdd` | 人格换成插件认不出的样子；记忆插件不带入；带入但插件认不出 |
| `broken` | `true` 或学号的列表：这些学生的校园会话打不开 |
| `replies`、`summary`、`delayMs` | 指定回答、课后小结、每次回答前等多久 |

预设 `lab-a`、`lab-b`、`lab-c` 各有一个人格标记词，默认预设 `lab-default` 另有一个；`lab-a-bare` 没有人格；`lab-a-odd` 是插件认不出的人格；`lab-a-local` 只登记在甲的工作区，在学校工作区里用会报“预设不存在”。

## 对照记录

每行一个 JSON，只写代号和计数，不含提示词全文。种类有 `model_request`、`action`、`session`、`check`、`notice`。经历按学校发的唯一课名、同学名认，合成一行的牌局用学校的战绩逐局对，都不看插件自己的记录。`action` 的 `source` 按她自己会话里刚给的回答对：对得上是 `self`（带上会话编号），对不上是 `fallback`（插件按规则代出或回绝），学校代出是 `school`；进场、入座这些写 `null`。`form` 是 `new`（这一轮新附上）或 `history`（历史里带着的）。
