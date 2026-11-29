FROM node:22-alpine AS builder

WORKDIR /srv/frontend
COPY app/frontend/package.json app/frontend/package-lock.json ./
RUN npm ci
COPY app/frontend/ ./
RUN npm run build

FROM nginx:1.27-alpine
COPY infra/docker/nginx/default.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /srv/frontend/dist /usr/share/nginx/html
EXPOSE 80
