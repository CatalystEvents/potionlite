FROM oven/bun:1.3.10 AS build
WORKDIR /app
COPY package.json bun.lock bunfig.toml ./
RUN bun install --frozen-lockfile
COPY src src
COPY scripts scripts
COPY views views
RUN bun run build:http

FROM oven/bun:1.3.10-slim AS cloudrun
WORKDIR /app
COPY --from=build /app/dist/http.js .
USER bun
ENTRYPOINT ["bun","/app/http.js"]

FROM cloudrun AS lambda
COPY --from=public.ecr.aws/awsguru/aws-lambda-adapter:0.9.1 /lambda-adapter /opt/extensions/lambda-adapter
ENV AWS_LWA_PORT=8080 AWS_LWA_READINESS_CHECK_PATH=/login
