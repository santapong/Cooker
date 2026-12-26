# Multi-stage Dockerfile for Cooker
# Builds both frontend and backend into a single OCI-compliant image

# --- Frontend build ---
FROM node:24-alpine AS frontend-build
WORKDIR /app/frontend
COPY frontend/package.json frontend/package-lock.json* ./
RUN npm ci --ignore-scripts
COPY frontend/ ./
# Vite reads VITE_* env vars at build time and bakes them into the
# bundle. The OIDC provider URL and client ID are public values
# (the client secret is never used in the browser PKCE flow), so it
# is safe to bake them into the JS bundle.
ARG VITE_OIDC_ENABLED=false
ARG VITE_LOCAL_AUTH_ENABLED=false
ARG VITE_OIDC_AUTHORITY=
ARG VITE_OIDC_CLIENT_ID=
ARG VITE_OIDC_REDIRECT_URI=
ARG VITE_OIDC_POST_LOGOUT_REDIRECT_URI=
ARG VITE_OIDC_SCOPE=
# Leave empty for the normal single-binary same-origin deployment.
# Set to the API base URL (e.g. https://api.example.com) only when the
# SPA is hosted separately (split-origin, e.g. on Vercel).
ARG VITE_API_BASE_URL=
ENV VITE_OIDC_ENABLED=$VITE_OIDC_ENABLED \
    VITE_LOCAL_AUTH_ENABLED=$VITE_LOCAL_AUTH_ENABLED \
    VITE_OIDC_AUTHORITY=$VITE_OIDC_AUTHORITY \
    VITE_OIDC_CLIENT_ID=$VITE_OIDC_CLIENT_ID \
    VITE_OIDC_REDIRECT_URI=$VITE_OIDC_REDIRECT_URI \
    VITE_OIDC_POST_LOGOUT_REDIRECT_URI=$VITE_OIDC_POST_LOGOUT_REDIRECT_URI \
    VITE_OIDC_SCOPE=$VITE_OIDC_SCOPE \
    VITE_API_BASE_URL=$VITE_API_BASE_URL
RUN npm run build

# --- Backend build ---
FROM golang:1.27.5-alpine AS backend-build
WORKDIR /app/backend
COPY backend/go.mod backend/go.sum* ./
RUN go mod download
COPY backend/ ./
ARG VERSION=v0.1.0-dev
ARG COMMIT=none
ARG BUILD_DATE=unknown
RUN CGO_ENABLED=0 GOOS=linux go build \
    -ldflags "-s -w -X main.version=${VERSION} -X main.commit=${COMMIT} -X main.date=${BUILD_DATE}" \
    -o /cooker ./cmd/cooker/

# Build the pinned kubectl source with the same patched Go toolchain as
# Cooker. The upstream v1.37.4 executable still embeds Go 1.26.11 and x/net 0.62.
FROM --platform=$BUILDPLATFORM golang:1.27.5-alpine AS kubectl-build
ARG KUBECTL_VERSION=v1.37.4
ARG TARGETARCH
WORKDIR /src
RUN set -eu; \
    url="https://dl.k8s.io/release/${KUBECTL_VERSION}/kubernetes-src.tar.gz"; \
    wget -qO /tmp/src.tgz "$url"; \
    wget -qO /tmp/src.sha256 "$url.sha256"; \
    echo "$(cat /tmp/src.sha256)  /tmp/src.tgz" | sha256sum -c -; \
    tar -xzf /tmp/src.tgz; \
    rm /tmp/src.tgz /tmp/src.sha256
# Use the release's local staging modules and let Go verify the module
# graph. The bundled vendor directory contains the older transport library.
ENV GOWORK=off CGO_ENABLED=0 GOTOOLCHAIN=local
RUN set -eu; \
    go mod edit -require=golang.org/x/net@v0.64.0; \
    version="${KUBECTL_VERSION#v}"; minor="${version#*.}"; \
    pkg=k8s.io/component-base/version; \
    GOOS=linux GOARCH="${TARGETARCH:-amd64}" go build -mod=mod -trimpath \
      -ldflags "-s -w -X $pkg.gitVersion=${KUBECTL_VERSION}+cooker.1 -X $pkg.gitMajor=${version%%.*} -X $pkg.gitMinor=${minor%%.*} -X $pkg.gitTreeState=dirty" \
      -o /kubectl ./cmd/kubectl

# --- Final image ---
FROM alpine:3.24
# git:        used by internal/source/github to clone App repos
# docker-cli: Cooker shells `docker build/push` via a bind-mounted sock
# docker-cli-compose: native App Compose execution and readiness
# kubectl:    pinned static binary; internal/deployer/kubectl.go shells to it
#
# Runs as a non-root system user (UID/GID 65532 — the standard
# "nonroot" UID that aligns with distroless and K8s securityContext
# defaults). UAT compose passes the host's docker group GID via
# group_add so this user can still access the bind-mounted
# /var/run/docker.sock; see docker-compose.uat.yml and Makefile.
# Apply security revisions published after the base image was built.
RUN apk upgrade --no-cache \
 && apk add --no-cache ca-certificates git docker-cli docker-cli-compose \
      'busybox>=1.37.0-r35' 'busybox-binsh>=1.37.0-r35' 'ssl_client>=1.37.0-r35' \
 && docker compose version \
 && addgroup -g 65532 -S cooker \
 && adduser -u 65532 -S -G cooker -H -h /nonexistent cooker
COPY --from=kubectl-build --chmod=0755 /kubectl /usr/local/bin/kubectl
COPY --from=backend-build --chown=65532:65532 /cooker /usr/local/bin/cooker
COPY --from=frontend-build --chown=65532:65532 /app/frontend/dist /usr/share/cooker/static

# Precompress the hashed bundle once at build time; assetsHandler
# (internal/server/static.go) serves the .gz sibling to clients that
# accept gzip. -k keeps the originals for clients that don't.
RUN find /usr/share/cooker/static/assets -type f \
      \( -name '*.js' -o -name '*.css' -o -name '*.svg' -o -name '*.json' \) \
      -exec gzip -9 -k {} \; \
 && chown -R 65532:65532 /usr/share/cooker/static

EXPOSE 8080

# Liveness signal for runtimes that don't define their own probe
# (Compose has its own healthcheck on the service; K8s uses probes
# from the Deployment manifest). The /health endpoint is unauthenticated.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://localhost:8080/health > /dev/null || exit 1

LABEL org.opencontainers.image.title="Cooker"
LABEL org.opencontainers.image.description="CI/CD Management Tool for Docker & Kubernetes"
LABEL org.opencontainers.image.source="https://github.com/santapong/Cooker"

USER 65532:65532
ENTRYPOINT ["cooker"]
