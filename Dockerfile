ARG NODE_IMAGE=node:22-bookworm-slim
FROM ${NODE_IMAGE}
ARG DEBIAN_REPO=http://deb.debian.org
ARG NPM_REPO=https://registry.npmjs.org
WORKDIR /app
COPY package.json package-lock.json ./
# The slim image may lack system CAs. Use Node's bundled roots for the
# initial HTTPS apt request, keeping Debian's signed Release checks enabled.
RUN node -e "require('fs').writeFileSync('/tmp/apt-ca.pem',require('tls').rootCertificates.join('\\n'))" \
 && sed -i "s|http://deb.debian.org/|$DEBIAN_REPO/|g" /etc/apt/sources.list.d/debian.sources \
 && printf '%s\n' 'Acquire::https::CaInfo "/tmp/apt-ca.pem";' 'Acquire::Retries "3";' 'Acquire::https::Timeout "30";' > /etc/apt/apt.conf.d/80kosmo \
 && apt-get update -o APT::Update::Error-Mode=any \
 && apt-get install -y --no-install-recommends ca-certificates fonts-dejavu-core fonts-noto-cjk tar \
 && rm -rf /var/lib/apt/lists/* /tmp/apt-ca.pem /etc/apt/apt.conf.d/80kosmo
RUN npm ci --omit=dev --no-audit --no-fund --registry="$NPM_REPO" --fetch-retries=3 --fetch-timeout=60000 && npm cache clean --force
COPY server.mjs ./
COPY lib ./lib
COPY views ./views
COPY public ./public
COPY scripts ./scripts
COPY demo ./demo
RUN mkdir -p /app/data && chown -R node:node /app
USER node
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4173 DATA_DIR=/app/data
EXPOSE 4173
CMD ["node", "server.mjs"]
