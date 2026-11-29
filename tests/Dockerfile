# Isolated checks only: no Docker daemon, live credentials or private configuration.
FROM node:24.22.0-bookworm@sha256:925de64a85319052d6971ae81ef2417da956e8a3a2c4a0fac732327970f017f5 AS component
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
RUN cd apps/bootstrapper && npm link --offline --ignore-scripts --no-audit --no-fund \
 && system-bootstrapper --version
ENV SYSTEM_CLI_ARTIFACT=/candidate/assets/cli-companion/system-bootstrapper.tgz
RUN system-bootstrapper ci image-compatibility /candidate
RUN system-bootstrapper host-bootstrap refresh-ca --checkout /candidate
RUN system-bootstrapper host-bootstrap ca-check --checkout /candidate
RUN system-bootstrapper source-prepare /candidate --verify
ENV SYSTEM_TEST_ISOLATED=1
ENTRYPOINT ["node", "tests/run.js"]
CMD ["all"]

# Only the bootstrapper acceptance gate needs an independent kernel and OpenSSH.
FROM component AS isolated-backup-ssh
RUN apt-get update && apt-get install -y --no-install-recommends \
      busybox-static cpio e2fsprogs iproute2 kmod linux-image-amd64 openssh-server qemu-system-x86 \
 && find /etc/ssh -maxdepth 1 -type f -name 'ssh_host_*' -delete \
 && rm -rf /var/lib/apt/lists/*
ENV SYSTEM_TEST_PROFILE=backup-receiver-ssh

FROM component AS isolated
