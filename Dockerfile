# Node 24 includes stable built-in node:sqlite with zero native compilation
FROM node:24-slim

WORKDIR /app

# Copy application source
COPY package.json server.js ./
COPY src ./src
COPY public ./public

# Use non-root user for container security
ENV NODE_ENV=production
ENV PORT=8080
ENV DB_PATH=/tmp/detective.db

RUN chown -R node:node /app
USER node

EXPOSE 8080

CMD ["node", "server.js"]
