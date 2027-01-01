# 隔离测试环境：固定版本的 DSH（web）+ 插件 + 辅助插件 + 模拟学校，都在一个容器里。构建上下文是 e2e/。
FROM node:24-bookworm-slim
ARG DSH_VERSION=0.4.0-rc.2
RUN npm install -g --no-fund --no-audit pnpm @deepseek-ai/dsh@${DSH_VERSION} && dsh --version
ENV DSH_HOME=/root/.dsh DSH_AGENTS_HOME=/root/.agents DSH_TELEMETRY_DISABLED=1 LAB_DIR=/lab TZ=Asia/Shanghai
WORKDIR /e2e
RUN npm install --prefix /e2e --no-fund --no-audit --no-save ws@8
COPY lab/harness /e2e/harness
# DSH 0.4 用 registry 提供 run_code，旧宿主继续用 executor。跟随安装的宿主选择，不额外安装组件。
RUN if [ -d "$(npm root -g)/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-tool-registry-ptc" ]; then \
      sed -i 's/tool-executor-ptc/tool-registry-ptc/g' /e2e/harness/cordis.patch.yml; \
    fi
RUN dsh plugin --profile web add file:/e2e/harness
COPY .build/*.tgz /e2e/
RUN dsh plugin --profile web add /e2e/plugin.tgz
COPY lab/run.mjs lab/school.mjs lab/record.mjs lab/host.mjs /e2e/
CMD ["node", "/e2e/run.mjs"]
