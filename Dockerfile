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

HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8080) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "server.js"]
