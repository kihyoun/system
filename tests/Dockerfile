# Isolated checks only: no Docker daemon, live credentials or private configuration.
FROM node:24.22.0-bookworm@sha256:925de64a85319052d6971ae81ef2417da956e8a3a2c4a0fac732327970f017f5
WORKDIR /candidate
COPY infrastructure/ca ./infrastructure/ca
ENV NODE_OPTIONS=--use-openssl-ca \
    SSL_CERT_FILE=/candidate/infrastructure/ca/cacert-2026-10-20.crt \
    SSL_CERT_DIR=/candidate/infrastructure/ca/empty \
    npm_config_cafile=/candidate/infrastructure/ca/cacert-2026-10-20.crt
RUN echo '796f1389bfea13c0ed78f663b765baaff54a508e5483786bd6ece73c5e3e3cbe  infrastructure/ca/cacert-2026-10-20.crt' | sha256sum -c -
RUN node --version && npm --version && git --version && ldd /usr/local/bin/node
RUN apt-get update && apt-get install -y --no-install-recommends python3 rsync unzip zip openssl \
 && rm -rf /var/lib/apt/lists/*
COPY apps/bootstrapper/package.json apps/bootstrapper/package-lock.json ./apps/bootstrapper/
RUN npm --prefix apps/bootstrapper ci --ignore-scripts --no-audit --no-fund
COPY . .
RUN npm --prefix apps/bootstrapper run build
RUN npm --prefix apps/bootstrapper link --offline --ignore-scripts --no-audit --no-fund
ENV SYSTEM_CLI_ARTIFACT=/candidate/assets/cli-companion/system-bootstrapper.tgz
RUN ln -s apps/bootstrapper/dist /candidate/dist \
 && ln -s apps/bootstrapper/node_modules /candidate/node_modules \
 && system-bootstrapper ci image-compatibility /candidate
RUN system-bootstrapper host-bootstrap refresh-ca --checkout /candidate
RUN system-bootstrapper host-bootstrap ca-check --checkout /candidate
RUN system-bootstrapper source-prepare /candidate --verify
ENV SYSTEM_TEST_ISOLATED=1
ENTRYPOINT ["node", "tests/run.js"]
CMD ["all"]
