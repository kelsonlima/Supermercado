# Imagem de produção do Paleta Delivery
FROM node:20-alpine

ENV NODE_ENV=production
WORKDIR /app

# Dependências primeiro (aproveita o cache do Docker)
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY . .
USER node

ENV PORT=3000
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.js"]
