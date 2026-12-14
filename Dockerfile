# bayou in one image: the server, the built canvas and the projects in this repo.
FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY core/package.json core/
COPY canvas/package.json canvas/
RUN npm ci
COPY core core
COPY canvas canvas
RUN npm run build

FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4100 BAYOU_WORKSPACE=/app/projects BAYOU_DATA=/data
COPY package.json package-lock.json ./
COPY core/package.json core/
COPY canvas/package.json canvas/
RUN npm ci --omit=dev
COPY core/src core/src
COPY --from=build /app/canvas/dist canvas/dist
COPY projects projects
VOLUME /data
EXPOSE 4100
CMD ["node", "core/src/cli.ts", "serve"]
