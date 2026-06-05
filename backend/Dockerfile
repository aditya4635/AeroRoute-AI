# Stage 1: Build & Compile C++ Engine + TypeScript
FROM node:18-alpine AS builder

WORKDIR /app

# Install C++ build tools for compiling the core engine on Linux
RUN apk add --no-cache g++ make libc-dev

# Compile the C++ Physics Engine (context is repo root, so core-engine/ is accessible)
COPY core-engine ./core-engine
RUN cd core-engine && g++ -O2 -o core_engine main.cpp -lm
RUN cp core-engine/core_engine /app/core_engine

# Install Node dependencies (from backend/)
COPY backend/package*.json ./
RUN npm install

# Copy application source and compile TypeScript
COPY backend/src ./src
COPY backend/tsconfig.json ./
RUN npx tsc

# Stage 2: Lightweight Production Runtime
FROM node:18-alpine AS runner

WORKDIR /app

# Install libstdc++ and libgcc needed by the compiled C++ binary at runtime
RUN apk add --no-cache libstdc++ libgcc

# Copy production deps only
COPY backend/package*.json ./
RUN npm install --omit=dev

# Copy compiled JS and the C++ binary
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/core_engine ./core_engine

# Make the engine executable
RUN chmod +x ./core_engine

ENV NODE_ENV=production
ENV PORT=5000

EXPOSE 5000

CMD ["node", "dist/app.js"]
