# Собирать из папки quizzes/ (на уровень выше strange-quiz-app), потому что
# образу нужны и сам сервер, и данные игры из соседней папки strange-quiz:
#
#   cd C:\Users\zoral\OneDrive\Desktop\quizzes
#   docker build -f strange-quiz-app/docker/Dockerfile -t strange-quiz-app .
#
# Либо через docker-compose.yml из этой же папки (docker/), он уже настроен.

FROM node:20-alpine AS base
WORKDIR /app/strange-quiz-app

COPY strange-quiz-app/package.json ./
RUN npm install --omit=dev

COPY strange-quiz-app/server ./server
COPY strange-quiz-app/public ./public

# Только данные игры, без черновиков/архивов/галерей исследования (экономит место).
COPY strange-quiz/questions.json ../strange-quiz/questions.json
COPY strange-quiz/assets-v3 ../strange-quiz/assets-v3

ENV PORT=8787
EXPOSE 8787
CMD ["node", "server/index.js"]
