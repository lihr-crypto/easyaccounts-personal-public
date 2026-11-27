FROM node:24-alpine
WORKDIR /app
COPY *.mjs package.json ./
COPY public/ public/
COPY third-party/ third-party/
ENV PORT=3000 BRIDGE_DATA_DIR=/data
EXPOSE 3000
CMD ["node", "server.mjs"]
