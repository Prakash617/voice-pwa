# Build stage
FROM golang:1.23-alpine AS builder
WORKDIR /build
RUN apk add --no-cache ca-certificates tzdata
COPY backend/go.mod backend/go.sum ./
RUN go mod download
COPY backend/ .
RUN CGO_ENABLED=0 GOOS=linux go build -o /app/server .

# Runtime stage
FROM alpine:3.20
WORKDIR /app
RUN apk add --no-cache ca-certificates tzdata
COPY --from=builder /app/server /app/server
COPY public /app/public
COPY src /app/src
ENV PORT=8000
EXPOSE 8000
CMD ["/app/server"]
