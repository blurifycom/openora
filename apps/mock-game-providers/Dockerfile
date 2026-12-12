# syntax=docker/dockerfile:1
#
# mock-game-providers 开发镜像：一个进程模拟 10 家供应商，供操作方做游戏接入联调。
#
# 构建（上下文必须是仓库根，因为镜像要编译工作区依赖 @openora/core）:
#   docker build -f apps/mock-game-providers/Dockerfile -t openora/mock-game-providers:local .
# 运行:
#   docker run --rm -p 4310:4310 -e MOCK_OPERATOR_CALLBACK_URL=http://host.docker.internal:3001/mock openora/mock-game-providers:local
#
# 四个阶段与根 Dockerfile 相同：base -> prod-deps -> build -> runtime。
# prod-deps 只装生产依赖，让运行镜像里没有 typescript/vitest/tsx；build 阶段用完整依赖编译。
#
# NODE_IMAGE 用 ARG 是为了在镜像源不可直连的环境里覆盖（与根 Dockerfile 一致，版本取 .nvmrc）。

ARG NODE_IMAGE=node:26.13.1-alpine
ARG PNPM_VERSION=12.21.0

FROM ${NODE_IMAGE} AS base
ARG PNPM_VERSION

# Node 26 的官方镜像不再自带 corepack，用 npm 全局装 pnpm，版本与根 packageManager 一致。
ENV HUSKY=0
RUN npm install -g pnpm@${PNPM_VERSION}

WORKDIR /app

FROM base AS prod-deps

# 先 COPY 依赖解析所需的清单：根 .npmrc、锁文件、workspace 声明，以及两个参与包。
# 其余 workspace 成员不参与本镜像的安装，清单不进层，缓存命中率更高。
COPY .npmrc pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/mock-game-providers/package.json ./apps/mock-game-providers/package.json
COPY packages/core/package.json ./packages/core/package.json

# --prod：devDependencies 不进运行镜像；--frozen-lockfile：锁文件不一致直接失败；
# --ignore-scripts：跳过根 prepare（gen:agents / gen:catalog / husky），镜像里用不到。
RUN pnpm install --frozen-lockfile --ignore-scripts --prod

FROM base AS build

COPY .npmrc pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/mock-game-providers/package.json ./apps/mock-game-providers/package.json
COPY packages/core/package.json ./packages/core/package.json

# 这里不传 --prod：tsc 在 devDependencies 里，编译必须用完整依赖。
RUN pnpm install --frozen-lockfile --ignore-scripts

# 构建上下文由根 .dockerignore 收窄（node_modules、dist、.git、docs、*.md、tmp 均已排除）。
COPY . .

# 只构建 mock 应用及其工作区依赖（core 的 build 是 tsc + copy-drizzle）。
RUN pnpm --recursive --filter "@openora/mock-game-providers..." run build

FROM ${NODE_IMAGE} AS runtime

WORKDIR /app

# 不设 NODE_ENV=production：mock 的 config 在 production 下拒绝启动（需 MOCK_ALLOW_PROD=true），
# 而这个镜像本身就是开发工具。确实需要 production 语义时由运行方显式传两个变量。

# 容器内必须监听所有地址，否则 -p 4310:4310 从宿主机不可达；loopback 默认值只适用于裸进程。
ENV MOCK_PROVIDERS_HOST=0.0.0.0
ENV MOCK_PROVIDERS_PORT=4310

# 三处 node_modules 必须整树复制：pnpm 用符号链接组织依赖，
# apps/mock-game-providers/node_modules/@openora/core 指向 ../../../../packages/core。
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=prod-deps /app/packages/core/node_modules ./packages/core/node_modules
COPY --from=prod-deps /app/apps/mock-game-providers/node_modules ./apps/mock-game-providers/node_modules

# 运行期最小文件集：包声明 + 两端编译产物（mock 通过 @openora/core/contracts 读取 schema）。
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/packages/core/package.json ./packages/core/package.json
COPY --from=build /app/packages/core/dist ./packages/core/dist
COPY --from=build /app/apps/mock-game-providers/package.json ./apps/mock-game-providers/package.json
COPY --from=build /app/apps/mock-game-providers/dist ./apps/mock-game-providers/dist

# 官方镜像自带的 node 用户（uid 1000）；运行期不写文件，COPY 的文件属主 root 但全局可读。
USER node

EXPOSE 4310

HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.MOCK_PROVIDERS_PORT ?? 4310) + '/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

# exec form：node 成为 PID 1，直接收到 SIGTERM 后先 flush 回调再关闭。
CMD ["node", "apps/mock-game-providers/dist/main.js"]
