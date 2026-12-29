FROM node:20-alpine AS build
WORKDIR /app
RUN apk add --no-cache git zip && npm i -g pnpm@8.15.9

COPY package.json pnpm-lock.yaml .npmrc ./
RUN pnpm install --no-frozen-lockfile

COPY . ./
RUN pnpm exec vitest run src/backend/providers/checkStream.test.ts src/backend/providers/startupQueue.test.ts src/backend/providers/audioVerification.test.ts src/backend/providers/fetchers.test.ts src/backend/providers/extraSources.test.ts src/backend/providers/providerOverrides.test.ts src/backend/providers/sourceHealth.test.ts src/backend/providers/sourceScout.test.ts src/backend/providers/runBest.test.ts src/backend/providers/subtitles.test.ts src/backend/metadata/tmdb.test.ts src/utils/subtitleWordSync.test.ts src/utils/audioPcm.test.ts src/utils/language.test.ts src/components/player/display/base.test.ts src/components/player/utils/audioMode.test.ts src/components/player/utils/hlsAudioAnalysis.test.ts server/hlsProxy.test.mjs server/netlifyProxy.test.mjs server/feedback.test.mjs server/proxyHeaders.test.mjs server/transcribe.test.mjs
RUN zip -qr /tmp/papi-tv-netlify.zip . -x "node_modules" "node_modules/*" "dist" "dist/*" ".env" ".env/*" ".env.*" ".env.*/*"
RUN pnpm run build:pwa
RUN cp /tmp/papi-tv-netlify.zip /app/dist/

FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=8080
COPY --from=build /app/dist ./dist
COPY server.mjs ./server.mjs
COPY server ./server
EXPOSE 8080
CMD ["node", "server.mjs"]
