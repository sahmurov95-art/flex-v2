FROM node:22-slim
WORKDIR /app
# ffmpeg encodes text-to-speech audio (PCM → MP3) for /v1/tts
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production
COPY package.json ./
RUN npm install --include=dev
COPY . .
RUN npm run build
ENV PORT=8080
EXPOSE 8080
# one node process (no npx wrapper) so Railway's SIGTERM reaches the app and answers in progress can finish
CMD ["node", "--import", "tsx", "server-index.ts"]
