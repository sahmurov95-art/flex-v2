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
CMD ["npx", "tsx", "server-index.ts"]
