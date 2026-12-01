# Build stage
FROM node:18-alpine AS builder

WORKDIR /app
COPY package*.json ./
RUN npm ci

COPY . .
# We use build-all to compile PWA bundle and server.cjs
RUN npm run build

# Production stage
FROM node:18-alpine

WORKDIR /app
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/package*.json ./

# Only install production dependencies
RUN npm ci --only=production

# Expose port and run
EXPOSE 3000
CMD ["node", "dist/server.cjs"]
