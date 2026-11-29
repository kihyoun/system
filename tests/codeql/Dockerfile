FROM node:24.22.0-bookworm@sha256:925de64a85319052d6971ae81ef2417da956e8a3a2c4a0fac732327970f017f5 AS tooling
WORKDIR /runtime
COPY tooling/infrastructure/ca ./infrastructure/ca
ENV NODE_OPTIONS=--use-openssl-ca \
    SSL_CERT_FILE=/runtime/infrastructure/ca/cacert-2026-10-20.crt \
    SSL_CERT_DIR=/runtime/infrastructure/ca/empty \
    npm_config_cafile=/runtime/infrastructure/ca/cacert-2026-10-20.crt
RUN echo '796f1389bfea13c0ed78f663b765baaff54a508e5483786bd6ece73c5e3e3cbe  infrastructure/ca/cacert-2026-10-20.crt' | sha256sum -c -
COPY source/apps/bootstrapper/package.json source/apps/bootstrapper/package-lock.json ./apps/bootstrapper/
RUN npm --prefix apps/bootstrapper ci --ignore-scripts --no-audit --no-fund
COPY source/apps/bootstrapper/src ./apps/bootstrapper/src
COPY source/apps/bootstrapper/tsconfig.json ./apps/bootstrapper/
COPY source/LICENSE source/README.md ./
COPY tooling/ ./
RUN npm --prefix apps/bootstrapper run build

FROM node:24.22.0-bookworm@sha256:925de64a85319052d6971ae81ef2417da956e8a3a2c4a0fac732327970f017f5
WORKDIR /runtime
COPY --from=tooling /runtime ./
ENV NODE_OPTIONS=--use-openssl-ca \
    SSL_CERT_FILE=/runtime/infrastructure/ca/cacert-2026-10-20.crt \
    SSL_CERT_DIR=/runtime/infrastructure/ca/empty \
    CURL_CA_BUNDLE=/runtime/infrastructure/ca/cacert-2026-10-20.crt \
    SYSTEM_CODEQL_IMAGE_BUILD=1
RUN cd apps/bootstrapper && npm link --offline --ignore-scripts --no-audit --no-fund \
 && system-bootstrapper --version
RUN system-bootstrapper ci codeql-toolchain /runtime
RUN system-bootstrapper host-bootstrap refresh-ca --checkout /runtime
RUN system-bootstrapper host-bootstrap ca-check --checkout /runtime
COPY source /source
ENV HOME=/reports/home
USER node
WORKDIR /source
ENTRYPOINT ["system-bootstrapper", "ci", "codeql", "/source", "/reports"]
