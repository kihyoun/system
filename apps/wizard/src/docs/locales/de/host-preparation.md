# Einen Ubuntu-Host vorbereiten

Für einen frischen Ubuntu-24.04- oder 26.04-LTS-amd64-Host wählt die [Schnellinstallation mit einem Befehl](docs/QUICKSTART.md)
ein akzeptiertes öffentliches Release und übergibt an diese nativen Werkzeuge. Sie benötigt
8 GiB RAM, 40 GiB freien Speicher, curl und Administratorzugriff.
Vorhandene Installationen, DNS/HTTPS und Wiederherstellung nutzen die folgenden expliziten Wege.

## Ein getestetes öffentliches Release installieren

Verwenden Sie für eine Endbenutzerinstallation ein geprüftes **vollständiges Controller**-Image und
das passende Wizard-Web-Image aus öffentlichen Docker-Hub-Repositorys. Der Controller
wird aus `apps/bootstrapper/Dockerfile.controller` gebaut und enthält Sync und die Lebenszykluswerkzeuge. Die
kleinere Laufzeitbasis aus `apps/bootstrapper/Dockerfile.runtime` ist kein startfähiger
Controller und darf nicht an dessen Stelle verwendet werden.

Wählen Sie die exakte System-Quellcodeversion eines Releases und beide unveränderlichen Image-
Referenzen, die jeweils mit `@sha256:...` enden. Die Release-Nachweise des Herausgebers verknüpfen
Quellcodeversion/-baum, festgelegte Wizard-Version und beide Image-IDs mit diesen
Referenzen. Beziehen Sie sie aus den versionierten öffentlichen Metadaten in [GitHub Releases](https://github.com/kihyoun/system/releases),
folgen Sie dem [Release-Prüfverfahren](docs/RELEASES.md), oder verwenden Sie Ihre eigene erfolgreiche Veröffentlichungsausgabe. Ein CI-Job-Artefakt ist nicht automatisch ein öffentlich
zugänglicher Download; machen Sie den ersten Start nicht vom Zugriff auf eine private
GitLab-Instanz abhängig.

Versuchs-Tags wie `sha-<full-System-commit>-job-<candidate-job-id>` und optionale
geschützte Versions-Tags wie `v1.2.3` machen Images auffindbar. Der Kandidatenjob
ist enthalten, weil sein Eigentumslabel den Image-Digest verändert: Ein späterer Build
desselben Commits ist ein separater getesteter Versuch. Ein veröffentlichter Versionsalias wird
niemals einem anderen Versuch zugewiesen. Installieren Sie anhand des aufgezeichneten Digests,
statt anzunehmen, ein Tag einschließlich `latest` sei unveränderlich. Öffentliche Downloads benötigen kein Docker-
Hub-Konto; anonyme Ratenlimits und die Verfügbarkeit von Docker Hub gelten weiterhin.
Das deklarierte öffentliche Release ist für `linux/amd64` vorgesehen; es weist keine ARM64-
Unterstützung für die vollständige Plattform nach.
Kein Image enthält Ihre private Hauptkonfiguration, Dienstdatenbanken oder einen Seed.
Der öffentliche Release-Beleg verknüpft die beiden Projekt-Images; er legt nicht jeden
Drittanbieterdienst fest. Prüfen Sie die nativen GitLab-, Runner- und NGINX-Image-Auswahlen
für Ihre Bereitstellung separat.

Die Host-Vorbereitung installiert weiterhin Docker Engine/Compose aus Ubuntu-/Docker-APT-
Repositorys. Release-Images ersparen Controller-/Wizard-Quellcode-Builds und
Alpine-Paketauflösung auf dem neuen Host; sie beseitigen weder Host-Abhängigkeiten
noch GitLabs Erstinitialisierung oder die Pflicht, Build-Parameter in CI zu pflegen.
Siehe die vollständige [lokale](docs/HANDBOOK.md#0-getting-started) oder
[Domain-/HTTPS-Anleitung](docs/HANDBOOK.md#public-server-own-domain-and-https).

## Host-Abhängigkeiten vorbereiten

Bereiten Sie zuerst die unten beschriebene Laufzeit vor. Führen Sie danach das Host-Installationsprogramm aus einem lokalen Checkout unter Ubuntu aus, einschließlich Ubuntu in
WSL2 mit aktiviertem systemd. Es installiert Docker Engine aus Dockers APT-
Repository, Buildx und das Compose-Plugin, startet Docker und führt `hello-world` aus.
Es aktualisiert keine unbeteiligten Betriebssystempakete.

```bash
SYSTEM_REVISION='REPLACE_WITH_40_CHARACTER_RELEASE_COMMIT'
git clone https://github.com/kihyoun/system.git
cd system
git checkout --detach "$SYSTEM_REVISION"
git submodule update --init --recursive
CONTROLLER_RELEASE='docker.io/your-namespace/system@sha256:REPLACE_WITH_64_HEX_DIGEST'
WIZARD_RELEASE='docker.io/your-namespace/wizard@sha256:REPLACE_WITH_64_HEX_DIGEST'
# After preparing the runtime below:
sudo system-bootstrapper host-bootstrap install-host --checkout "$PWD"
```

Das Installationsprogramm stellt einen `docker-compose`-Wrapper für die Orchestrierungsskripte bereit.
Dieser verwendet `docker compose --compatibility`, um die erwarteten,
durch Unterstriche getrennten Containernamen zu erhalten. Dienstkonfiguration, Persistenz und
Plattformabnahme sind separate Schritte.

## Native Host-Laufzeit vorbereiten

Host-`start`, `stop`, `system-bootstrapper persistence --checkout "$PWD"`, der Release-Installer
und Ersatz-/Wiederherstellungswerkzeuge benötigen Node und das kompilierte Bootstrapper-Paket
**vor** ihrem ersten Aufruf. Docker-Installation allein oder `--install-host` am
Initialisierer bereiten diese Laufzeit nicht vor. Wählen Sie einen der folgenden
Wege und schließen Sie ihn vor dem Startabschnitt oder einem Recovery-Verfahren ab.

Quickstart installiert nvm **0.41.0** aus dem festgelegten Commit mit geprüftem
Skript-Hash und installiert darüber Node **24.22.0**. Die eigene Installation liegt
unter `/opt/system-bootstrapper-runtime`; vorhandene nvm-Installationen,
Standardversionen und Shell-Profile der Benutzer bleiben erhalten. Auch der Hash
des von nvm geladenen Node-Archivs wird geprüft. Quickstart prüft das CLI-Archiv
und installiert es mit seinen gebündelten Abhängigkeiten offline, ohne
Installationsskripte auszuführen. Die kompilierten Dateien, gebündelten Abhängigkeiten und Richtlinienressourcen werden anschließend
in den passenden akzeptierten Checkout kopiert; ein erneuter Build ist unnötig.

Bei einer manuellen Neuinstallation zuerst den geprüften Release-Checkout wählen und die öffentlichen Metadaten anhand des [Release-Leitfadens](docs/RELEASES.md) verifizieren.
Danach vor jedem Host-Lebenszyklus-, Persistenz- oder Installationseinstieg ausführen:

```sh
SYSTEM_RELEASE_TAG='vMAJOR.MINOR.PATCH' # Exact reviewed public release
sudo bash infrastructure/quickstart/quickstart.sh --runtime-only "$SYSTEM_RELEASE_TAG"
sudo system-bootstrapper host-bootstrap prepare-checkout-runtime --checkout "$PWD" \
  --metadata /opt/system-bootstrapper-runtime/accepted-release.json \
  --artifact /opt/system-bootstrapper-runtime/accepted-cli.tgz
```

Der Befehl prüft das akzeptierte CLI-Archiv sowie den ausgewählten Quellcommit und Wizard-Baum. Bewahren Sie die eigene Node-Laufzeit und das vorbereitete Verzeichnis `apps/bootstrapper` mit diesem Checkout für die Offline-Wiederherstellung auf. Verwenden Sie für Hostoperationen den installierten Befehl `system-bootstrapper`. Folgen Sie bei älteren Releases den Vorbereitungsbefehlen im jeweiligen Checkout.

### 2.2.0 bei laufender Version 2.1.1 vorbereiten

Prüfen Sie das veröffentlichte [Release v2.2.0](https://github.com/kihyoun/system/releases/tag/v2.2.0).
Setzen Sie `TARGET_TAG=v2.2.0` in den [folgenden Befehlen zur Vorbereitung der CLI](#stage-211-while-210-is-running).
Prüfen Sie vor der Planung, ob die CLI 2.2.0 und der laufende Controller
weiterhin 2.1.1 melden.

### 2.1.1 bei laufender Version 2.1.0 vorbereiten

Prüfen Sie bei einer offiziellen 2.1.0-Installation das veröffentlichte
[Release v2.1.1](https://github.com/kihyoun/system/releases/tag/v2.1.1) und
führen Sie die folgenden Befehle in einer Root-Login-Shell aus. Der installierte
Launcher kann das verifizierte öffentliche CLI-Paket vorbereiten und auswählen,
während Controller und Wizard mit ihren bisherigen Images weiterlaufen.

```sh
set -e
umask 077
TARGET_TAG=v2.1.1
system-bootstrapper self-update status
system-bootstrapper self-update install "$TARGET_TAG"
system-bootstrapper --version
system-bootstrapper runtime-version

CLI_RELEASE="/opt/system-bootstrapper-cli-releases/$TARGET_TAG"
A_NODE=/opt/system-bootstrapper-runtime/bin/node
TARGET_CLI="$CLI_RELEASE/cli/node_modules/@systembootstrapper/cli/dist/cli/main.js"
STAGE=$(mktemp -d "/opt/system-bootstrapper-upgrade-$TARGET_TAG.XXXXXXXX")
TARGET_CHECKOUT="$STAGE/source"
printf 'Upgrade staging directory %s\n' "$STAGE"

git -c core.hooksPath=/dev/null clone --no-checkout https://github.com/kihyoun/system.git "$TARGET_CHECKOUT"
git -C "$TARGET_CHECKOUT" -c core.hooksPath=/dev/null checkout --detach "$TARGET_TAG"
"$A_NODE" "$TARGET_CLI" host-bootstrap prepare-checkout-runtime --checkout "$TARGET_CHECKOUT" \
  --metadata "$CLI_RELEASE/accepted-release.json" --artifact "$CLI_RELEASE/accepted-cli.tgz"
```

Prüfen Sie vor der Planung, ob die CLI 2.1.1 und der laufende Controller
weiterhin 2.1.0 melden. Der Vorbereitungsbefehl verifiziert den Quell-Commit,
den Wurzelbaum, den Wizard-Quellbaum und das genaue CLI-Archiv, bevor er den
Checkout vorbereitet. Halten Sie den ausgegebenen Staging-Pfad, die
versionierte CLI-Laufzeit und die bisherige Laufzeit für
[geführtes Upgrade und Wiederherstellung](docs/RELEASES.md#guided-native-upgrade)
verfügbar. Setzen Sie nach erneutem Start der Root-Shell `STAGE` auf den
ausgegebenen Pfad und übernehmen Sie `A_NODE`, `TARGET_CLI` und
`TARGET_CHECKOUT` wieder aus dem Beispiel.

Wird die CLI-Auswahl unterbrochen, prüfen Sie `self-update status` und klären
Sie den Wechsel mit `self-update recover`. Wählen Sie die vorherige verifizierte
CLI mit `self-update rollback`. Kann der Launcher nicht starten, führen Sie
dieselbe Wiederherstellungsaktion mit dem verifizierten Node-Programm und dem
absoluten Einstiegspunkt einer aufbewahrten, aktualisierbaren CLI-Laufzeit aus.
Für die Wiederherstellung von Controller und Wizard verwenden Sie das geführte
paarweise Verfahren mit der aufbewahrten Ziel-CLI und dem genehmigten Plan.

### 2.1.0 bei laufender Version 2.0.1 vorbereiten

Das folgende Verfahren gilt für eine bestehende offizielle Installation von 2.0.1. Deren Launcher bietet keinen Befehl zur Selbstaktualisierung. Quickstart benötigt einen freien Laufzeit- und Launcherpfad. Bereiten Sie die Ziel-CLI und den Checkout an einem eigenen Speicherort vor, damit die laufende Plattform und der installierte Launcher währenddessen verfügbar bleiben.

Prüfen Sie zuerst das genaue [Release v2.1.0](https://github.com/kihyoun/system/releases/tag/v2.1.0). Führen Sie die Befehle in einer Root-Anmeldeshell aus, in der `curl`, `git`, `jq` und `openssl` verfügbar sind. Lassen Sie die Shell für das geführte Upgrade geöffnet oder bewahren Sie den ausgegebenen Verzeichnispfad auf. Klären Sie fehlgeschlagene Prüfungen, bevor Sie die bereitgestellte CLI verwenden.

```sh
sudo -i
```

```sh
set -e
umask 077
STAGE=$(mktemp -d /opt/system-bootstrapper-upgrade-2.1.0.XXXXXXXX)
printf 'Upgrade staging directory %s\n' "$STAGE"
cd "$STAGE"

RELEASE_URL=https://github.com/kihyoun/system/releases/download/v2.1.0
METADATA=system-release-v2.1.0.json
ARTIFACT=systembootstrapper-cli-2.1.0.tgz
curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' --max-time 60 --max-filesize 1048576 \
  --output "$METADATA" "$RELEASE_URL/$METADATA"
curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' --max-time 60 --max-filesize 1024 \
  --output "$METADATA.sha256" "$RELEASE_URL/$METADATA.sha256"
sha256sum "$METADATA" | cmp - "$METADATA.sha256"
jq -e '
  .format == "system-accepted-release-v1" and .version == "2.1.0" and
  .tag == "v2.1.0" and .platform == "linux/amd64" and
  .acceptance.requiredChecksPassed == true and .acceptance.controllerWizardSameAttempt == true and
  .source.repository == "https://github.com/kihyoun/system.git" and
  .source.sourceLayout == "system-monorepo-v2" and
  .quickstart.cli.format == "system-cli-source-v1" and
  .quickstart.cli.name == "@systembootstrapper/cli" and
  .quickstart.cli.version == .version and
  .quickstart.cli.sourceRevision == .source.revision and .quickstart.cli.sourceTree == .source.tree and
  .quickstart.cli.filename == "systembootstrapper-cli-2.1.0.tgz"
' "$METADATA" >/dev/null

curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' --max-time 120 --max-filesize 134217728 \
  --output "$ARTIFACT" "$RELEASE_URL/$ARTIFACT"
test "$(sha256sum "$ARTIFACT" | cut -d ' ' -f 1)" = "$(jq -er '.quickstart.cli.sha256' "$METADATA")"
test "sha512-$(openssl dgst -sha512 -binary "$ARTIFACT" | openssl base64 -A)" = \
  "$(jq -er '.quickstart.cli.integrity' "$METADATA")"

TARGET_CHECKOUT="$STAGE/source"
git -c core.hooksPath=/dev/null clone --no-checkout https://github.com/kihyoun/system.git "$TARGET_CHECKOUT"
git -C "$TARGET_CHECKOUT" -c core.hooksPath=/dev/null checkout --detach v2.1.0
test "$(git -C "$TARGET_CHECKOUT" rev-parse HEAD)" = "$(jq -er '.source.revision' "$METADATA")"
test "$(git -C "$TARGET_CHECKOUT" rev-parse 'HEAD^{tree}')" = "$(jq -er '.source.tree' "$METADATA")"
test "$(git -C "$TARGET_CHECKOUT" rev-parse HEAD:apps/wizard)" = "$(jq -er '.source.wizardSourceTree' "$METADATA")"

A_NODE=/opt/system-bootstrapper-runtime/bin/node
A_NPM=/opt/system-bootstrapper-runtime/bin/npm
mkdir "$STAGE/cli"
env npm_config_cache="$STAGE/npm-cache" npm_config_userconfig="$STAGE/user.npmrc" \
  npm_config_globalconfig="$STAGE/global.npmrc" "$A_NODE" "$A_NPM" install \
  --offline --ignore-scripts --no-audit --no-fund --no-package-lock \
  --prefix "$STAGE/cli" "$STAGE/$ARTIFACT"
TARGET_CLI="$STAGE/cli/node_modules/@systembootstrapper/cli/dist/cli/main.js"
"$A_NODE" "$TARGET_CLI" host-bootstrap prepare-checkout-runtime --checkout "$TARGET_CHECKOUT" \
  --metadata "$STAGE/$METADATA" --artifact "$STAGE/$ARTIFACT"
"$A_NODE" "$TARGET_CLI" --version
system-bootstrapper --version
```

Die bereitgestellte CLI muss `2.1.0` und der installierte Launcher weiterhin `2.0.1` ausgeben. Die Offline-Vorbereitung vergleicht das Paket mit dem Archiv, ordnet es dem exakten unveränderten Checkout zu und ergänzt dort die Laufzeitdateien. Dienste und Daten bleiben während der Vorbereitung verfügbar. Bewahren Sie das bereitgestellte Verzeichnis und die installierte Laufzeit 2.0.1 bis zum Ende von Upgrade und Wiederherstellung auf. Verwenden Sie `"$A_NODE" "$TARGET_CLI"` mit `--checkout "$TARGET_CHECKOUT"` für die [geführten Upgrade- und Wiederherstellungsbefehle](docs/RELEASES.md#guided-native-upgrade). Wenn Sie eine neue Root-Shell öffnen, setzen Sie `STAGE` auf den ausgegebenen Pfad und übernehmen Sie die obigen Zuweisungen für `A_NODE`, `TARGET_CLI` und `TARGET_CHECKOUT`.

### Quellcodeentwicklung ohne vorgebauten Controller-Laufzeitinhalt

Bereiten Sie für einen geprüften Quellcheckout die festgelegte Host-Laufzeit vor
und kompilieren Sie operations vor dem ersten quellbasierten Start. Dies ist ein
Online-Buildschritt, keine Wiederherstellung eines akzeptierten Images. Die Befehle
werden im Repository-Stamm ausgeführt und verwenden einen eigenen nvm-Checkout,
ohne Shell-Profile oder andere nvm-Installationen zu ändern. Wählen Sie bei einem
vorhandenen Pfad ein neues Verzeichnis; überschreiben Sie keine erhaltene Laufzeit.
Docker/Compose und die oben beschriebenen Host-Abhängigkeiten müssen bereits vorhanden sein.

```bash
SYSTEM_NVM_DIR="$HOME/.local/share/system-bootstrapper-nvm"
mkdir -p "$(dirname "$SYSTEM_NVM_DIR")"
git clone https://github.com/nvm-sh/nvm.git "$SYSTEM_NVM_DIR"
git -C "$SYSTEM_NVM_DIR" checkout --detach 4e8758a801eea9479b32a904f31093e410ddaba4
(cd "$SYSTEM_NVM_DIR" && printf '%s  nvm.sh\n' e7ffd3d192735da61e5eb04e68f1aca4a293af4cd0000864568d6de7aa8f6fc4 | sha256sum --check)
export NVM_DIR="$SYSTEM_NVM_DIR"
. "$NVM_DIR/nvm.sh" --no-use
test "$(nvm --version)" = 0.41.0
NVM_NODEJS_ORG_MIRROR=https://nodejs.org/dist nvm install --no-progress -b 24.22.0
nvm use 24.22.0
printf '%s  %s\n' cc2f601cee82d9a5a233302fe307abc600727035fd7d2c3a3571755989e95008 "$NVM_DIR/.cache/bin/node-v24.22.0-linux-x64/node-v24.22.0-linux-x64.tar.xz" | sha256sum --check
test "$(node --version)" = v24.22.0
test "$(npm --version)" = 11.19.1
npm --prefix apps/bootstrapper ci --ignore-scripts
npm --prefix apps/bootstrapper run build
npm --prefix apps/bootstrapper link --ignore-scripts
SYSTEM_NODE_BIN="$(dirname "$(command -v node)")"
test -f apps/bootstrapper/dist/modules/host-lifecycle/entry.js
```

Wählen Sie den Speicher für Arbeitsdaten wie im Startabschnitt beschrieben. Verwenden Sie
danach diesen Quellstart anstelle des Installers für öffentliche Images:

```bash
sudo env "PATH=$SYSTEM_NODE_BIN:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin" \
  system-bootstrapper start --checkout "$PWD"
```

Behalten Sie `SYSTEM_NODE_BIN` für weitere `sudo env "PATH=..."`-Aufrufe von
`stop`, `system-bootstrapper persistence --checkout "$PWD"` und nativen Hostwerkzeugen: sudo verwirft
normalerweise den interaktiven nvm-PATH. Alternativ nutzen Sie die beim Weg über
akzeptierte Images vorbereitete eigene Laufzeit. Beim Quellstart werden weiterhin
Controller-/Wizard-Images gebaut, sofern ein vorhandenes akzeptiertes Release-Profil
dies nicht abschaltet. Ein Image aus einem Recovery-Nachweis darf dadurch nicht
neu gebaut und ersetzt werden.

Behalten Sie für Offline-Recovery die Node-Installation und den passenden Checkout
mit `dist` und `node_modules` und `assets`, bevor der ursprüngliche Host
verloren geht. Stellen Sie diese geprüften Werkzeuge wieder her, bevor
`system-bootstrapper host-bootstrap initialize` oder `system-bootstrapper host-bootstrap recover-volume` den Speicher prüft. Fehlen sie, bereiten
Sie kompatible geprüfte Werkzeuge getrennt vor der Wartung vor. Weder die gestoppte
Plattform noch npm-Verfügbarkeit ist eine Recovery-Voraussetzung. Erhalten Sie die
aufgezeichneten Dienst-Images und Quellidentitäten.

## Eigene öffentliche Releases veröffentlichen

Belassen Sie Quellcodeentwicklung, Merge-Prüfung und erforderliche Kandidatenprüfungen in GitLab.
Die öffentliche Docker-Hub-Veröffentlichung ist ein Verteilungsschritt nach den maßgeblichen
Prüfungen; sie macht Docker Hub weder zur Entwicklungs- noch zur Production-Steuerungsebene.
Die Veröffentlichung kopiert die exakten freigegebenen vollständigen Controller- und Wizard-Image-
Identitäten, statt nach dem Test ein anderes Image neu zu bauen.

Konfigurieren Sie die CI-Variablen des System-GitLab-Projekts für Ihren Docker-Hub-Namespace:

| Variable | Wert / Handhabung |
| --- | --- |
| `DOCKERHUB_PUBLISH_ENABLED` | Geschützte Variable; `true` aktiviert die öffentliche Release-Veröffentlichung |
| `DOCKERHUB_REPOSITORY` | Geschützte Variable; Ihr öffentliches Controller-Repository, beispielsweise `your-namespace/system` |
| `DOCKERHUB_WIZARD_REPOSITORY` | Geschützte Variable; Ihr öffentliches Wizard-Repository, beispielsweise `your-namespace/wizard` |
| `DOCKERHUB_USER` | Geschützte und maskierte Veröffentlichungsidentität mit Schreibzugriff auf diese Repositorys |
| `DOCKERHUB_TOKEN` | Begrenztes Schreib-Token; geschützt und maskiert, niemals im Quellcode gespeichert |

Erstellen Sie die öffentlichen Repositorys und konfigurieren Sie Regeln für geschützte Standardbranches und Release-Tags,
bevor Sie die Veröffentlichung aktivieren. Machen Sie Veröffentlichungszugangsdaten nicht für
nicht vertrauenswürdigen Merge-Request-Code verfügbar. Der öffentliche Release-Beleg verzeichnet Quellcode- und Image-
Identitäten, keine Zugangsdaten oder Installationsdaten. Teilen Sie diesen Beleg oder dessen
Quellcode-/Digest-Auswahlen über einen öffentlichen Release-Kanal, wenn andere Betreiber
das Release installieren sollen; die Veröffentlichung von Container-Images allein veröffentlicht keine privaten
GitLab-Job-Artefakte.

Beschränken Sie Repository-Schreibzugriffe auf die Veröffentlichungsidentität. Aktivieren Sie, soweit verfügbar,
Docker Hubs repositoryseitige Richtlinie für unveränderliche Tags für die Aliasse `sha-*` und `v*`.
CI führt Veröffentlichungen nacheinander aus und lehnt einen bereits widersprüchlichen Alias ab, aber diese
Prüfung kann den gleichzeitigen Push eines anderen externen Herausgebers nicht atomar ausschließen.
Der aufgezeichnete Digest bleibt anstelle eines Alias maßgeblich für die Installation.

## Container-Host-Kompatibilität und Protokollierung

Führen Sie vor der Auswahl von Datenbank-Images für Anwendungen oder geplanter
Kernel-Wartung die [native Host-Kompatibilitätsprüfung](docs/HOST_OPERATIONS.md) aus.
Container teilen Kernel und CPU des Daemon-Hosts; Ubuntus ABI-Nummer allein reicht
nicht aus. Derselbe Leitfaden beschreibt die begrenzten Docker-Protokollvorgaben,
den Konfigurationssicherungsvertrag und die Prüfung nach bewusster Container-Neuerstellung.

## Lokaler Integrationstest

Wählen Sie kompatible GitLab- und Runner-Releases ausdrücklich aus. Das folgende Beispiel verwendet
GitLab CE 19.5.3 und Runner 19.5.1, festgelegt durch das Sicherheitsrelease-Profil und
die verwerfbare Integrationssuite. Lassen Sie keine neue Hauptversion auf bestehende GitLab-Daten zugreifen, ohne
GitLabs unterstützten Upgrade-Pfad einzuhalten.

Ergänzen Sie für den lokalen Integrationsaufbau diese optionalen Exporte in der vollständigen
privaten Hauptkonfiguration unter `PERSISTENT_DIR/configuration/.docker.env`, bevor
Sie GitLab starten. Erstellen Sie keine unvollständige Hauptkonfiguration, die nur
diese Optionen enthält. Innerhalb des Controllers ist `config/system/.docker.env` ein Kompatibilitäts-
link auf die gespeicherte Konfiguration; die persistente Kopie hat Vorrang vor
in einem Image eingebetteter Konfiguration:

```bash
export GITLAB_IMAGE=gitlab/gitlab-ce:19.6.1-ce.0@sha256:d3727f8b1a1ee6de44916bb9113f3dc40339dba2d6a6ad6ef331d0f239004056
export GITLAB_RUNNER_IMAGE=gitlab/gitlab-runner:v19.6.0@sha256:fb454a097fd26ea329b0234d6d82b53ae25f672bd625c278eaaee683a00f2507
export GITLAB_SSH_BIND=127.0.0.1:2222
export GITLAB_REGISTRY_BIND=127.0.0.1:5050
```

Verwenden Sie `gitlab.localhost`, `registry.localhost`, `sync.localhost` und `localhost`
als GitLab-, Registry-, Sync- bzw. Wizard-Host mit Domain-Modus 0
(HTTP) und passenden externen URLs. Führen Sie `sudo system-bootstrapper host-bootstrap prepare-local --checkout "$PWD"` aus,
um die lokalen Hostnamen und die Docker-HTTP-Ausnahme für
`registry.localhost:5050` zu ergänzen. Dieser Helfer wird für lokale Tests ausdrücklich aktiviert; Production
sollte ihre konfigurierten Domains und Zertifikate verwenden. Er erhält andere Docker-
Daemon-Einstellungen. Die obigen Port-Überschreibungen gelten für GitLab-SSH und Registry,
nicht für den Web-Listener der Plattform.

Setzen Sie für das verwaltete lokale GitLab die Runner-Anzahl auf 1 und lassen Sie das Token leer:
Der Bootstrapper erstellt den gemeinsamen Pool automatisch oder verwendet ihn erneut. Ein anschließendes Abrufen
lädt sein Runner-Token. Siehe [Handbuch](docs/HANDBOOK.md#2-setting-up-gitlab-runners).
Alternativ erstellen Sie einen Runner in GitLab und übergeben dessen `glrt-`-Authentifizierungs-
token als `GITLAB_RUNNER_TOKEN` mit `GITLAB_RUNNER_SCALE=1`.
Das Registrierungsskript akzeptiert auch alte Registrierungs-Token und prüft
bestehende Registrierungen, statt sie zu duplizieren.

Kopieren Sie `tests/registry/registry-smoke.gitlab-ci.yml` als
`.gitlab-ci.yml` in ein verwerfbares GitLab-Projekt, um den Integrationstest nachzubilden. Er nutzt den
Docker-Socket-Runner dieser Plattform und deckt ein Image für eine einzelne Architektur ohne
Attestierungen ab. Die Testvorlage deaktiviert BuildKit-Attestierungen, da betroffene
Docker-/GitLab-Versionen deren Manifeste mit `blob unknown to registry` ablehnen können.
Siehe die [GitLab-Kompatibilitätsumgehung](https://support.gitlab.com/hc/en-us/articles/29426166749596-Push-to-Container-Registry-Fails-Error-error-from-registry-blob-unknown-to-registry).

Halten Sie Token und erzeugte `.docker.env`-Dateien aus Git heraus. Nutzen Sie die
[verwerfbare Integrationssuite](tests/e2e/README.md) für eine isolierte Plattform-
abnahme, statt Testprojekte gegen erhaltene Benutzerdaten auszuführen.

## Start

Schließen Sie zuerst die [Host-Laufzeitvorbereitung](#prepare-the-host-operations-runtime) ab.

Eine Neuinstallation verwendet lokale Arbeitsdaten unter
`/var/lib/system-bootstrapper/platform` auf dem Ubuntu-/WSL-Systemlaufwerk. Weder ein angeschlossenes
Volume noch ein Seed sind erforderlich. Erstellen Sie zur ausdrücklichen Wahl des Aufbaus einen privaten
Host-Selektor:

```bash
sudo install -d -m 0700 /etc/system-bootstrapper
sudo tee /etc/system-bootstrapper/persistence.env >/dev/null <<'EOF'
PERSISTENCE_MODE=local
PERSISTENT_MOUNT=/
PERSISTENT_DIR=/var/lib/system-bootstrapper/platform
EOF
sudo chmod 0600 /etc/system-bootstrapper/persistence.env
sudo env GITLAB_SSH_BIND=127.0.0.1:2222 GITLAB_REGISTRY_BIND=127.0.0.1:5050 \
  system-bootstrapper install --checkout "$PWD" \
  --controller "$CONTROLLER_RELEASE" --wizard "$WIZARD_RELEASE" \
  --persistence-env /etc/system-bootstrapper/persistence.env
```

Verwenden Sie unter WSL das Linux-Dateisystem, kein unter Windows eingebundenes Datenverzeichnis.
Der Start prüft freien Speicherplatz, Berechtigungen und Dateisystemverhalten. Bestehende
`PERSISTENT_MOUNT`-Selektoren ohne Modus behalten ihre Volume-Semantik.
Wählen Sie für ein ausdrückliches Live-Volume `PERSISTENCE_MODE=volume` und dessen tatsächlichen
Einhängepunkt bzw. UUID; fehlt ein ausgewähltes Volume, wird sicher abgebrochen, statt lokale
Ersatzdaten anzulegen. Ein Moduswechsel migriert niemals eine bestehende Installation.
Siehe [Arbeitsdatenspeicher und Backup-Medien](docs/PERSISTENT_VOLUME.md).

Installieren Sie auf HTTPS-Hosts Certbot separat und führen Sie dann
`sudo system-bootstrapper host-bootstrap install-volume-host --checkout "$PWD"` für persistenten TLS-Zustand und
Erneuerungsintegration aus. Der lokale Modus benötigt keine zusätzliche Mount-Abhängigkeit. Weder Docker
noch normaler Dienststart oder Zertifikatserneuerung hängen von einem externen Seed-Ziel ab.

`system-bootstrapper install` prüft den sauberen Checkout und die festgelegte Wizard-Version
gegen die Identitäten der geladenen öffentlichen Images. Es lehnt eine bestehende Haupt-
konfiguration oder GitLab-Daten ab, statt eine Neuinstallation als Upgrade zu behandeln.
Es verzeichnet nur die beiden Release-Image-Selektoren in der privaten Datei
`configuration/.release-images.env` und ruft den nativen Start mit deaktivierten
Builds auf. Normale spätere Aufrufe von `sudo system-bootstrapper start --checkout "$PWD"` verwenden dieses Profil erneut;
ausdrückliche Selektoren in der gespeicherten Hauptkonfiguration haben weiterhin Vorrang. `--install-host`
kann die Docker-Installation ausführen, wenn sie noch nicht erfolgt ist. Dieses
Installationsprogramm stellt keinen Seed wieder her, importiert keine Konfigurations-ZIP und stellt keine Zertifikate aus.

Öffnen Sie bei einer neuen lokalen Installation `http://localhost/` auf dem Host. Der geladene
Bootstrapper startet den Konfigurations-Wizard und den Sync-Proxy. Planen Sie Zeit für
Image-Downloads und Dienststart ein. Lesen Sie die erzeugten Sync-Zugangsdaten der Ersteinrichtung privat aus
`PERSISTENT_DIR/configuration/sync-auth.env` aus, im Controller unter `/state/sync-auth.env`
eingebunden. Die gespeicherte Hauptkonfiguration in `configuration/.docker.env` wird
anschließend geladen und kann `SYNC_USER` und `SYNC_PASS` überschreiben; verwenden Sie diese gespeicherten
Werte, wenn vorhanden. Startprotokolle geben das Passwort nicht aus.

Lassen Sie unter WSL während der Plattformnutzung eine Ubuntu-Shell offen: systemd-Dienste
allein halten die WSL-Instanz nicht am Leben. Siehe
[Microsofts WSL-systemd-Dokumentation](https://learn.microsoft.com/en-us/windows/wsl/systemd).

## Seed-Lebenszyklus

### Vorschläge für die Ersteinrichtung im Wizard

`Synchronize → Fetch` (in der deutschen Oberfläche **Synchronisieren → Abrufen**) fordert zuerst die gespeicherte Konfiguration an. Nur eine fehlende Haupt-
konfiguration (HTTP 404) löst den authentifizierten Endpunkt `GET /config/suggestions` aus. Authentifizierungs- und
andere Serverfehler lösen keine Vermutungen aus.

Vorschläge verwenden, soweit verfügbar, die erzeugten NGINX-Routing-Vorlagen. Fehlende
Diensthostnamen können aus dem Verbindungs-/Serverhostnamen vorgeschlagen werden. Dies
sind ausschließlich Vorschläge: Sie prüfen kein DNS, stellen keine Domains bereit und belegen
nicht, dass HTTPS verfügbar ist. IP-Adressen, Container-IDs im Docker-Stil und die
Platzhalterdomains example.com/org/net werden nicht zum Erfinden von Hostnamen verwendet.
Unbekannte Werte bleiben im Wizard leer. Passwörter und Runner-Token werden
nicht abgeleitet. Der Benutzer muss das Formular vor **Übertragen** vervollständigen und prüfen.

Der Wizard kennzeichnet abgeleitete Werte mit `*` und einem Tooltip, der zur Prüfung
auffordert. Eine gespeicherte Konfiguration hat immer Vorrang, einschließlich Werten, die der
Benutzer möglicherweise ändern möchte. Das Lesen von Vorschlägen erstellt oder ändert niemals eine
Konfiguration, startet keine Dienste und wendet keinen Seed an.

Dadurch bleibt der Konfigurationsablauf (`Open` / `Backup`, `Push` / `Fetch`)
unabhängig vom Ablauf für persistente Daten (`Harvest` / `Seed`).
Die zugehörigen deutschen Konfigurationsaktionen heißen **Öffnen / Sichern** und
**Übertragen / Abrufen**. Konfiguration
wird separat unter `platform/configuration` gespeichert und unter `/state` eingebunden;
Vorschläge selbst speichern oder übernehmen Konfiguration niemals automatisch.

Führen Sie nach dem Kompilieren von Sync `node tests/sync/config-suggestions.js` aus. Der API-Test
`node tests/sync/config-suggestions-api.js` muss in einem verwerfbaren Container laufen: Er
startet einen eigenen Sync-Prozess auf Port 8071 mit einem temporären Konfigurationsbaum.

### Erste GitLab-Administratoranmeldung

Der Benutzername ist `root`. Für eine neue Datenbank erzeugt der Bootstrapper ein eindeutiges
Anfangspasswort oder akzeptiert `GITLAB_INITIAL_ROOT_PASSWORD` mit mindestens 12 Zeichen
aus der vollständigen privaten Hauptkonfiguration unter
`PERSISTENT_DIR/configuration/.docker.env`. Der Controller liest dies über
seinen Kompatibilitätslink `config/system/.docker.env`; die persistent gespeicherte Konfiguration
hat Vorrang vor in einem Image eingebetteter Konfiguration. Das versionierte Beispiel
enthält bewusst kein gemeinsames Standardpasswort.

Lesen Sie das Passwort nach dem Start lokal aus:

```bash
sudo docker exec system_gitlab_1 cat /etc/gitlab/bootstrapper_initial_root_password
```

Diese für root lesbare Datei liegt im persistenten GitLab-Konfigurationsvolume und
bleibt über Neustarts hinweg erhalten, anders als GitLabs temporäre Anfangspasswortdatei.
Sie ist auch enthalten, wenn die GitLab-Konfiguration mit Harvest in einen Seed aufgenommen wird: Behandeln
Sie diesen Seed als Zugangsdaten enthaltend. Speichern Sie das Passwort privat und ändern Sie es
nach der Anmeldung. Die aufbewahrte Datei verzeichnet das Anfangspasswort, keine späteren Änderungen.
Eine bestehende Datei wird niemals überschrieben und ein bestehendes PostgreSQL-Verzeichnis
ohne diese Datei führt dazu, dass die Erzeugung übersprungen wird. Diese Option setzt
kein bestehendes GitLab-Konto zurück; nutzen Sie stattdessen GitLabs Passwortzurücksetzung.

Sync- und GitLab-Administratorzugangsdaten sind getrennt. Die aufbewahrte Passwort-
datei darf nicht in einem Repository oder Diagnoseprotokoll veröffentlicht werden.

Führen Sie `node tests/gitlab/root-password.js` aus, um das Initialisierungsverhalten
mit temporären Verzeichnissen zu prüfen, ohne eine laufende GitLab-Installation zu berühren.

### Persistenter Zustand

`SEED_DIR` ist ein unabhängig ausgewähltes Backup-Ziel. Seine optionalen Angaben
`SEED_MOUNT`/`SEED_UUID` identifizieren Wechselmedien und werden nur beim
Erstellen oder Lesen eines Seeds geprüft. Der lokale Live-Modus erfordert ein externes Backup-
Dateisystem; der alte Volume-Modus kann einen getrennten Seed auf seinem erhaltenen Volume speichern. Ein vorübergehender Vorgangshelfer bindet dieses Ziel ein;
normale Controller-/GitLab-Container behalten keinen `/seed`-Mount. Harvest
erstellt einen abgeschlossenen Wiederherstellungssnapshot mit Dienstdaten aus `/srv`, TLS-
Dateien aus `/ssl` und vollständigem Certbot-Konto-/Erneuerungszustand. Es stoppt GitLab,
verlangt ein sauberes Ende, prüft ein Prüfsummen-/Eigentumsmanifest und
wählt den neuen Snapshot atomar über `seed/current` aus. Frühere Snapshots bleiben erhalten.

Die Seed-Wiederherstellung erfolgt ausdrücklich; der Start überschreibt Live-Daten nicht automatisch.
Eine Wiederherstellung erfordert neue Live-Dienstdatenverzeichnisse, ein nicht vorhandenes oder gestopptes GitLab,
ein abgeschlossenes Manifest und dieselbe GitLab-Image-Identität. Ein unvollständiger oder
alter unmarkierter Seed wird vor dem Kopieren abgelehnt. Ein fehlender Seed lässt vorhandene Zieldaten unangetastet.
Die Konfiguration bleibt ein separates Wizard-Backup und der Wizard lädt keine
Dienstdaten-Seeds herunter. Siehe [Wiederherstellungsvertrag](docs/RECOVERY_CONTRACT.md) für
Sperren, Fehlerbehandlung und Wiederherstellung auf leerem Speicher.

Die Shell-/rsync-Regressionsprüfung verwendet temporäre Daten und einen Docker-Testbefehl:

```bash
node --test tests/operations/storage-copy.test.cjs
```

Führen Sie die [vollständige verwerfbare Abnahmesuite](tests/e2e/README.md) aus, um echtes
GitLab, Registry, Runner-CI, Konfigurationsexport und TLS-Erneuerung gemeinsam zu prüfen.

## Herunterfahren

Verwenden Sie die vorbereitete Host-Laufzeit; geben Sie beim Quellentwicklungsweg
den oben gezeigten ausdrücklichen Node-PATH an.

```bash
sudo system-bootstrapper stop --checkout "$PWD"
```
