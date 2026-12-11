FROM node:22-alpine

ENV NODE_ENV=production
ENV PORT=8787
WORKDIR /app

COPY --chown=node:node server.js index.html app.js styles.css ./
RUN mkdir -p /app/data && chown node:node /app/data

USER node
EXPOSE 8787
CMD ["node", "server.js"]
