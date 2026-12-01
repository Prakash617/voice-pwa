# Frontend build stage
FROM node:22-alpine AS frontend-builder
WORKDIR /frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ .
RUN npm run build

# Go backend build stage
FROM golang:1.24-alpine AS go-builder
WORKDIR /build
RUN apk add --no-cache ca-certificates tzdata
COPY backend/go.mod backend/go.sum ./
RUN go mod download
COPY backend/ .
RUN CGO_ENABLED=0 GOOS=linux go build -o /app/backend/server .

# Runtime stage (non-root)
FROM alpine:3.20
RUN apk add --no-cache ca-certificates tzdata \
  && addgroup -S appgroup \
  && adduser -S appuser -G appgroup

WORKDIR /app/backend
COPY --from=go-builder /app/backend/server /app/backend/server
COPY --from=frontend-builder /frontend/out /app/public
RUN mkdir -p /app/src /app/data && chown -R appuser:appgroup /app

USER appuser
ENV PORT=8000
EXPOSE 8000
CMD ["/app/backend/server"]
