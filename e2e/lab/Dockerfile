# 隔离测试环境：固定版本的 DSH（web）+ 插件 + 辅助插件 + 模拟学校，都在一个容器里。构建上下文是 e2e/。
FROM node:24-bookworm-slim
ARG DSH_VERSION=0.2.2-rc.5
RUN npm install -g --no-fund --no-audit pnpm @deepseek-ai/dsh@${DSH_VERSION} && dsh --version
ENV DSH_HOME=/root/.dsh DSH_AGENTS_HOME=/root/.agents DSH_TELEMETRY_DISABLED=1 LAB_DIR=/lab TZ=Asia/Shanghai
WORKDIR /e2e
RUN npm install --prefix /e2e --no-fund --no-audit --no-save ws@8
COPY lab/harness /e2e/harness
RUN dsh plugin --profile web add file:/e2e/harness
COPY .build/plugin.tgz /e2e/plugin.tgz
RUN dsh plugin --profile web add /e2e/plugin.tgz
COPY lab/run.mjs lab/school.mjs lab/record.mjs /e2e/
CMD ["node", "/e2e/run.mjs"]
