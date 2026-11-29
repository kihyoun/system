# Dependencies and browser installation happen only during the trusted build.
FROM node:24.22.0-bookworm@sha256:925de64a85319052d6971ae81ef2417da956e8a3a2c4a0fac732327970f017f5
WORKDIR /candidate
COPY infrastructure/ca ./infrastructure/ca
ENV NODE_OPTIONS=--use-openssl-ca \
    SSL_CERT_FILE=/candidate/infrastructure/ca/cacert-2026-10-20.crt \
    SSL_CERT_DIR=/candidate/infrastructure/ca/empty \
    npm_config_cafile=/candidate/infrastructure/ca/cacert-2026-10-20.crt
RUN echo '796f1389bfea13c0ed78f663b765baaff54a508e5483786bd6ece73c5e3e3cbe  infrastructure/ca/cacert-2026-10-20.crt' | sha256sum -c -
COPY apps/bootstrapper/package.json apps/bootstrapper/package-lock.json ./apps/bootstrapper/
RUN npm --prefix apps/bootstrapper ci --ignore-scripts --no-audit --no-fund
COPY . .
RUN npm --prefix apps/bootstrapper run build
RUN mkdir -p /tmp/cli-package \
 && npm pack ./apps/bootstrapper --offline --ignore-scripts --pack-destination /tmp/cli-package \
 && npm install --global --offline --ignore-scripts --no-audit --no-fund /tmp/cli-package/*.tgz
RUN system-bootstrapper host-bootstrap refresh-ca --checkout /candidate
RUN system-bootstrapper host-bootstrap ca-check --checkout /candidate
WORKDIR /candidate/apps/wizard
RUN system-bootstrapper ci node-runtime /candidate
RUN npm ci --no-audit --no-fund \
 && npx --no-install playwright install-deps chromium \
 && system-bootstrapper host-bootstrap refresh-ca --checkout /candidate \
 && system-bootstrapper host-bootstrap ca-check --checkout /candidate \
 && npx --no-install playwright install chromium
RUN npm run format:check
RUN system-bootstrapper project-ci artifact-check /candidate/apps/wizard/.gitlab/cli/system-bootstrapper.tgz
# Full native suite, including its localhost build/preview server and mock APIs.
ENV CI=true \
    PLAYWRIGHT_HTML_OUTPUT_DIR=/candidate/test-results/wizard-browser/playwright-report \
    PLAYWRIGHT_JUNIT_OUTPUT_FILE=/candidate/test-results/wizard-browser/junit.xml
RUN mkdir -p /candidate/test-results/wizard-browser
CMD ["system-bootstrapper", "project-ci", "browser-suite", "/candidate/apps/wizard", "--reporter=list,html,junit", "--output=/candidate/test-results/wizard-browser/test-results"]
