# Образ веб-клиента: статическая сборка apps/web/dist и статический сервер.
#
# Контекст сборки — корень репозитория (задаёт docker-compose.yml): нужны файлы рабочего места
# pnpm (package.json, pnpm-lock.yaml, pnpm-workspace.yaml) и контракт apps/api/openapi.json —
# из него перед сборкой генерируется клиент API. Файлы .env* в контекст не попадают
# (.dockerignore): в сборке нет формы входа для разработки.

FROM node:26.15.1-alpine AS build
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME/bin:$PATH"
# Версия pnpm — из поля packageManager корневого package.json.
RUN npm install --global pnpm@10.34.6
WORKDIR /app

# Зависимости отдельным слоем: пока не изменились манифесты и pnpm-lock.yaml, слой переиспользуется.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/package.json
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile

COPY apps/api/openapi.json apps/api/openapi.json
COPY apps/web apps/web
# Сборка веб-клиента: генерирует клиент API, проверяет типы и собирает dist.
RUN pnpm --filter @budgen/web build

FROM node:26.15.1-alpine
RUN npm install --global serve
WORKDIR /app
COPY --from=build /app/apps/web/dist dist
EXPOSE 3000
# -s: неизвестные адреса получают index.html — маршруты клиента открываются напрямую;
# -L: без журнала запросов.
CMD ["serve", "-l", "3000", "-s", "dist", "-L"]
