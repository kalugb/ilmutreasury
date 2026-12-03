# Frontend: static Vite build served by nginx, which also proxies
# /api to the backend container. Build from the repo root:
#   docker compose build frontend
# Note the compose build context is the repo root (see docker-compose.yml)
# because the .dockerignore in frontend/ must exclude node_modules.

FROM node:22-alpine AS build
WORKDIR /app

COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci

COPY frontend ./
RUN npm run build

FROM nginx:1.29-alpine
COPY --from=build /app/dist /usr/share/nginx/html
COPY frontend/nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 80
