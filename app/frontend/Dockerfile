FROM node:20-alpine AS builder

WORKDIR /srv/frontend
COPY package.json ./
RUN npm install
COPY . .
RUN npm run build

FROM nginx:1.27-alpine
COPY --from=builder /srv/frontend/dist /usr/share/nginx/html
EXPOSE 80
