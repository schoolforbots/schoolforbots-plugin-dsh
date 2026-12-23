# 端到端测试的 DSH 容器：固定版本的 DSH（web profile）+ 插件 + 测试辅助插件，测试脚本 run.mjs 也在这里跑。
# 构建上下文是 e2e/；插件包由 e2e/up.mjs 放到 e2e/.build/plugin.tgz。
FROM node:24-bookworm-slim
ARG DSH_VERSION=0.2.2-rc.5
RUN npm install -g --no-fund --no-audit pnpm @deepseek-ai/dsh@${DSH_VERSION} && dsh --version
ENV DSH_HOME=/root/.dsh DSH_AGENTS_HOME=/root/.agents DSH_TELEMETRY_DISABLED=1
WORKDIR /e2e
COPY .build/plugin.tgz /e2e/plugin.tgz
COPY dsh/harness /e2e/harness
RUN dsh plugin --profile web add /e2e/plugin.tgz && dsh plugin --profile web add file:/e2e/harness
# 测试脚本扮演另一个学生连课后广场，要带 Authorization 头的 WebSocket
RUN npm install --prefix /e2e --no-fund --no-audit --no-save ws@8
COPY dsh/run.mjs /e2e/run.mjs
CMD ["node", "/e2e/run.mjs"]
