# Stage 1: Build the frontend
FROM node:20-slim AS builder

WORKDIR /app

# Copy package files
COPY package*.json ./

# Install all dependencies (needed for build tools like vite, tsx, typescript)
RUN npm install

# Copy source code
COPY . .

# Set build-time environment variable for Vite
ARG VITE_GEMINI_API_KEY
ARG GEMINI_API_KEY
ENV VITE_GEMINI_API_KEY=$VITE_GEMINI_API_KEY
ENV GEMINI_API_KEY=$GEMINI_API_KEY

# Build the frontend assets
RUN npm run build

# Stage 2: Production runtime
FROM node:20-slim

WORKDIR /app

# Copy package files
COPY package*.json ./

# Install ALL dependencies (tsx is needed at runtime to run server.ts)
RUN npm install

# Copy the built frontend from builder
COPY --from=builder /app/dist ./dist

# Copy the server file and src directory (githubService.ts etc.)
COPY --from=builder /app/server.ts ./
COPY --from=builder /app/src ./src
COPY --from=builder /app/tsconfig.json ./

# Expose the application port (Cloud Run uses 8080 by default)
EXPOSE 8080

# Set production environment
ENV NODE_ENV=production
ENV PORT=8080

# Start the application using tsx
CMD ["npx", "tsx", "server.ts"]
