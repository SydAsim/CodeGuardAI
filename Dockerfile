# Stage 1: Build the frontend
FROM node:20-slim AS builder

WORKDIR /app

# Copy package files
COPY package*.json ./

# Install all dependencies
RUN npm install

# Copy source code
COPY . .

# Build the frontend assets
RUN npm run build

# Stage 2: Production runtime
FROM node:20-slim

WORKDIR /app

# Copy package files
COPY package*.json ./

# Install production dependencies only
RUN npm install --omit=dev

# Copy the built frontend from builder
COPY --from=builder /app/dist ./dist

# Copy the server file
COPY --from=builder /app/server.ts ./

# Expose the application port
EXPOSE 3000

# Set production environment
ENV NODE_ENV=production

# Start the application
# Note: Using tsx to run server.ts directly as per the project structure
# In a standard Node environment with TS support, this works.
CMD ["npx", "tsx", "server.ts"]
