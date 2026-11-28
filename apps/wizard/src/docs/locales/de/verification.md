# Komponenten- und Plattformtests

Tests sind nach der geprüften Infrastrukturkomponente gruppiert. Native TypeScript-Dienste werden über Node-Fixtures geprüft. Der isolierte Runner führt nur das ausdrückliche [Manifest](manifest.json) aus; er entdeckt keine `live/`-Skripte und startet keine Plattform automatisch.

## Isolierte Prüfungen nachbilden

Aus einem sauberen versionierten Checkout mit verfügbarem Node, Git, tar und Docker:

```sh
npm --prefix apps/bootstrapper ci --ignore-scripts --no-audit --no-fund
npm --prefix apps/bootstrapper run build
CI_PIPELINE_ID=1 CI_JOB_ID=1 node apps/bootstrapper/dist/cli/main.js project-ci package "$PWD" "$PWD/assets/cli-companion"
export SYSTEM_CLI_ARTIFACT="$PWD/assets/cli-companion/systembootstrapper-cli-$(cat VERSION).tgz"
node apps/bootstrapper/dist/cli/main.js source-prepare "$PWD"
node apps/bootstrapper/dist/cli/main.js ci prepare-context "$PWD"
docker build -f tests/Dockerfile -t system-component-tests - < .test-context/context.tar
docker run --rm --network none system-component-tests all
docker run --rm --network none system-component-tests sync
```

Binde weder Docker-Socket noch private Konfiguration, Host-Netzwerk oder Plattform-Volumes in dieses Kind ein. Bereite die festgelegte Node-Laufzeit und das Operations-Paket vor der Quellpaketierung vor; der erste Quickstart ist der einzige Shell-Einstieg vor Node. Der Kontext enthält nur erlaubte Blobs aus dem aktuellen versionierten Git-Baum einschließlich des regulären `apps/wizard/`-Baums für `system-monorepo-v2`. Historische Gitlink-Quellen benötigen zusätzlich den validierten separaten Wizard-Snapshot und exakte rekursive Submodule (`git submodule update --init --recursive`). Er schließt Git-Metadaten, private/ignorierte/unversionierte Dateien und Arbeitskopieänderungen aus. Committe den beabsichtigten Code vor der Paketierung; kein Ersatzweg sendet den gesamten Checkout.

Das Image nutzt per Digest festgelegtes Node 24.22.0/npm 11.19.1 auf Debian Bookworm/glibc, mit Python für unabhängige ZIP-/TOML-Fixture-Orakel und Shell-/nativen Werkzeugen für Prozess- und historische Formatprüfungen. Eine Ruby-Testlaufzeit wird nicht installiert. Es installiert die versionierte Root-Lockdatei und baut die gemeinsame NestJS-Anwendung. Die schnellen Prüfungen führen ESLint und Prettier ohne automatische Korrektur aus. Laufzeit- und Bibliotheksversionen werden beim Bau ausgegeben. Diese Fixture-Abhängigkeiten implementieren keine Plattformoperationen.

Die Vorbereitung der Kandidaten-Images führt außerdem
`tests/wizard/configuration-routing-export.js` mit dem tatsächlichen
Konfigurationsexporter des gebauten Wizards vor dem Start der vollständigen Plattform aus.
Die Prüfung umfasst den ersten Save/Fetch/Backup-Rundlauf, den exakten Erhalt des
Serverbelegs und selektives Routing, wenn Fetch die abgeleiteten Repository-Metadaten ergänzt.
Für einen separaten Lauf bauen Sie den Wizard-Exporter mit `npm run build:config-export`
im committeten `apps/wizard/`-Verzeichnis und führen anschließend Folgendes aus:

```sh
node tests/wizard/configuration-routing-export.js --exporter apps/wizard/build-tools/export-configuration.cjs
```

Das Image setzt `SYSTEM_TEST_ISOLATED=1` und ruft `node tests/run.js` auf. Wählen Sie
`all` oder eines von `gitlab`, `sync`, `gitlab-runner`, `bootstrapper`, `nginx`, `wizard`,
`shared` und `performance`. Prüfungen laufen nacheinander mit erzwungenen Zeitlimits je
Eintrag. Fehler, Abbruch oder Zeitüberschreitung erzeugen ein Ergebnis ungleich null. Kind-
prozessgruppen werden bei Zeitüberschreitung beendet; Berichte werden nach jeder Prüfung aktualisiert.
Ein SIGKILL kann keine neuen Berichte schreiben, daher muss die Containergrenze dessen
verbleibende Prozesse bereinigen.

API-Prüfungen binden absichtlich Port **8071** im privaten Netzwerk-Namensraum.
Der Runner verlangt das Isolationskennzeichen, lehnt private Laufzeitkonfiguration
und einen eingebundenen Docker-Socket ab und prüft, ob der Port frei ist. Dieser Schutz
ersetzt den verwerfbaren Container nicht. NGINX-Testvorlagen rendern `/templates` ausschließlich
innerhalb dieses Containers.

JSON- und JUnit-Berichte erscheinen in `test-results/<selector>/`. Um sie aufzubewahren,
binden Sie ausschließlich ein neues Ausgabeverzeichnis ein:

```sh
mkdir -p test-results
docker run --rm --network none \
  -v "$PWD/test-results:/candidate/test-results" system-component-tests all
```

Die Testumgebungen für Host-Kompatibilität und Protokollierung laufen in der
Komponente `bootstrapper`. Die Vorbereitung des Kandidaten-Images führt zusätzlich
eine kleine echte Docker-Rotationsprüfung mit zwei eigenen verwerfbaren
Container-Generationen aus. Sie prüft die tatsächlichen Dateigrößen und die
Dateianzahl sowie das erneute Lesen der Protokolle. Die native
Wiederherstellungsprüfung prüft eigene Protokollierungseinstellungen mit dem
echten Konfigurationsexporter und einer Seed-Wiederherstellung. Umfang und
Befehle stehen im [Host-Betriebsleitfaden](../docs/HOST_OPERATIONS.md).
Die ausdrücklich aktivierte Prüfung `node tests/bootstrapper/paused-controller-docker.js --allow-local-daemon`
verifiziert außerdem mit einem einzelnen ressourcenbegrenzten Container, dass das native Compose
den Controller der Public-Upgrade-Testumgebung nach manuellem Austausch und beim abschließenden Zurücksetzen erkennt und neu erstellt.

## Testorganisation

| Verzeichnis | Umfang |
| --- | --- |
| `gitlab/` | Root-Passwortinitialisierung, Start, Projekte/Vorlagen, Rails-Adapter für Quellcode/Build/Umgebung/Production, private Wiederherstellungszugangsdaten und GitHub-Backup-Transporte |
| `sync/` | Vorschläge, Authentifizierung/Token-Erneuerung, Multipart-Konfigurationsrundläufe und Push-Antwort vor automatischem Neustart |
| `gitlab-runner/` | Bereitstellung des gemeinsamen Pools, Endpunktmigration, managerspezifische persistente Konfiguration/Home und Identitätswiederverwendung |
| `bootstrapper/`, `persistence/`, `seed/` | Dienstverfügbarkeit, Mount-Schutz, persistente Konfiguration, Image-Wiederherstellung, abgeschlossener kalter Harvest/Restore und Dauerhaftigkeit unterbrochener Vorgänge |
| `nginx/` | Standard-Wizard-Routing und zugehörige Review-/Beta-Routenfragmente |
| `wizard/` | Quellcodepaketierung/-import, Build-Rezepte/Bereinigung, API-Abläufe, Upgrades, Review/Beta und bewusste Production-Freigabe/Rollback |
| `shared/` | Runner-/Kontextverträge, Bereinigung/Fehlerweitergabe, Lebenszyklus privater Daemons, Wiederherstellung nur aus Nutzdaten und lokale ACME-Testumgebungen |
| `performance/resources/` | Offline-Verträge zur Ressourcenerfassung und ausdrückliche Messwerkzeuge |

Kaltkopie-/Wiederherstellungsfehlerfälle sind in `tests/operations/storage-copy.test.cjs` zusammengefasst und laufen in der bestehenden Operations-Laufzeitprüfung. Sie verwenden echtes rsync, native find-/runit-Befehlsfixtures und Subprozess-Zeitlimits; Docker/GitLab bleiben kontrollierte Transporte.
Die Operations-Laufzeitprüfung führt höchstens zwei isolierte Testdateiprozesse parallel
aus, jeweils mit unabhängigen temporären Verzeichnissen. Testumfang und Zeitbudget im
Manifest bleiben unverändert; der übergeordnete Ablauf führt die Manifesteinträge
weiterhin nacheinander aus.

`storage-reconciliation.test.cjs` und `storage-checkpoints.test.cjs` laufen in
derselben Bootstrapper-Prüfung. Sie decken überprüfte Selektoränderungen,
abweichende Host- und Controller-Bindungen, aktive Sperren, Prüfpunktsintegrität
und das Ablaufen nach erneuter Prüfung ab. Die Prüfpunkt-Fixtures erwerben die
in Produktion verwendete Dateisystemsperre auf temporären Live-Wurzeln.
Die Host-Migrationsfixtures liefern kontrollierte Mount- und Docker-Beobachtungen.

Die Bootstrapper-Komponente in CI führt den Abnahmetest für externe
Sicherungen per SSH auch in einem QEMU-Gast mit 768 MiB RAM und zwei vCPUs
aus. Der Gast hat kein Netzwerkgerät und verwendet weder VM-Beschleunigung
noch privilegierte Mounts oder Blockgeräte des Hosts. Er prüft die tatsächlich
installierte, an den Quellstand gebundene CLI und verwendet ein neues
64-MiB-ext4-Abbild. Der äußere Runner kann daher ein Overlay-Dateisystem
verwenden. Bauen Sie das eigene Ziel aus demselben vorbereiteten Testkontext, um
den Job zu reproduzieren. Setzen Sie für einen lokalen Lauf beim ersten
Erstellen des CLI-Begleitpakets `CI_PIPELINE_ID=1 CI_JOB_ID=1` für
`project-ci package`. Diese IDs kennzeichnen ein Testartefakt.

```sh
docker build -f tests/Dockerfile --target isolated-backup-ssh -t system-backup-ssh-tests - < .test-context/context.tar
docker run --rm --network none --memory 2g --cpus 2 system-backup-ssh-tests bootstrapper
```

Der SSH-Abnahmetest für externe Sicherungen benötigt ein entbehrliches Linux-System mit Root-Rechten, OpenSSH-Client und -Server, rsync, util-linux und der geprüften CLI unter `/usr/local/bin/system-bootstrapper`. Verwenden Sie ein eigenes Netzwerk mit ausschließlich Loopback, ein leeres SSH-Heimatverzeichnis für root, ein isoliertes `/etc` und keinen Docker-Socket. Setzen Sie `SYSTEM_TEST_BACKUP_MOUNT` auf einen leeren, nur für diesen Test bestimmten Mount, dessen Dateisystem-UUID das native `findmnt` anzeigt. Ein separat eingebundenes leeres Verzeichnis auf einem identifizierbaren ext4- oder XFS-Dateisystem genügt. Ein Container-Overlay ohne gemeldete Dateisystem-UUID kann die Mount-Prüfung des Empfängers nicht belegen. Führen Sie den Test nach dem Bau der CLI aus dem Checkout aus.

```sh
SYSTEM_TEST_ISOLATED=1 SYSTEM_TEST_BACKUP_MOUNT=/backup-medium \
  node --test tests/bootstrapper/backup-receiver-ssh.js
```

Der Test erzeugt temporäre SSH-Schlüssel, startet einen eigenen Server auf Loopback und hängt das Testziel aus, um die Verweigerung bei fehlendem Medium zu prüfen. Er verwendet den installierten erzwungenen Befehl und echte rsync-Gegenstellen. Verwenden Sie dafür ausschließlich ein entbehrliches Ziel ohne echte Sicherungen. Jeder Sendevorgang verwendet für Vorbereitung, Übertragung und Verifikation das Abbruchsignal des auf 180 Sekunden begrenzten Node-Tests. Für den Gast gelten insgesamt 240 Sekunden, im Testmanifest sind 270 Sekunden vorgesehen.

`guided-upgrade.test.cjs` prüft das kompilierte Hostmodul, genehmigte direkte Übergänge, die geschützte Sicherung vor der Migration, getrennte Rollback-Grenzen, die Wiederholung der abschließenden Sicherung und den Abgleich temporärer Zugangsdaten. Kontrollierte Testadapter stellen Release-, GitLab- und Sicherungszugriffe bereit.

Das Manifest ist maßgeblich für exakte Prüfnamen, Voraussetzungen und Budgets.
Tests verwenden temporäre Dateien, synthetische Git-Repositorys, nachgebildete Rails-/Docker-/API-
Transporte und isolierte HTTP-Prozesse. Ein erfolgreicher Test belegt nicht,
dass ein echtes Registry-Image, ein Browser, Runner oder eine GitLab-Pipeline erfolgreich war.

`sync/push-restart-api.js` prüft eine authentifizierte Multipart-Konfigurations-ZIP:
Eine erfolgreiche Antwort endet, bevor Sync sich beendet, um den Controller-
Neustart auszulösen, während ein fehlgeschlagener Import Dienste verfügbar lässt.

Die Quellkontextverträge prüfen Binärinhalte/Ausführungsmodi, versionierte
Parameter, Snapshot-Hashes, Monorepo-Baumidentitäten und historische Gitlinks und den Ausschluss geänderter/privater Dateien. Übergeordnete
Verträge decken Prüfsummen-/Versionsprüfungen vor Docker, exakte zugehörige Bereinigung,
Erhalt des Hauptfehlers und Diagnose nicht erreichbarer Daemons ab. Wiederherstellungs-
verträge decken vollständige Nutzdatenprüfung vor destruktivem Kopieren, GitLab-Image-
Identität, sauberes Herunterfahren, Zertifikats-Leases und dauerhafte Wiederherstellungsmarker ab.

Der Image-Build bewahrt begrenzte Standard- und Fehlerausgabe im Job-Artefakt
`build.log` auf und schwärzt bekannte Zugangsdaten aus der privaten Umgebung.
Fehlgeschlagene Builds zeigen außerdem das Ende dieser Diagnose im Job-Log;
die Bereinigung erhält den ursprünglichen Buildfehler. Private Konfiguration
gelangt nicht in die aus versionierten Quellen erzeugten Build-Kontexte.

## GitLab-CI-Grenzen

Vertrauenswürdige Docker-Jobs installieren die CLI vor der anfänglichen Bereinigung, prüfen
die Kapazität und räumen die von ihnen erzeugten Ressourcen bei Abschluss oder Unterbrechung
auf. Der [Leitfaden zu Bereinigung und Kapazität](../docs/operations/cleanup.md) erläutert
Schwellenwerte, Runner-Zugriff, Berichte und die Wiederaufnahme nach einem Ausfall.

Die Root-Pipeline verwendet bei Merge Requests und auf dem Standardbranch zwei Kategorien:

- **Dokumentation:** Änderungen, die auf `AGENTS.md`, `README.md`,
  `Prepare-Host.md` im Stammverzeichnis oder Markdown-/PNG-/JPG-/JPEG-/SVG-Dateien unter `docs/` beschränkt sind, führen
  `check:documentation` aus. Es prüft den versionierten Diff mit `git diff --check`
  und validiert geändertes Markdown als regulären UTF-8-Text. Es initialisiert keine
  Submodule, installiert keine Pakete, veröffentlicht keine Laufzeit-Images und startet keine Testplattform.
- **Laufzeit:** Jeder andere Pfad, gemischte Dokumentations-/Codeänderungen und unbekannte
  Pfade behalten die vollständigen nachfolgenden Komponenten-, Image- und Kaltwiederherstellungsprüfungen.
  CI-Konfiguration und Helfer, Infrastruktur, Tests und Wizard-Quellen
  gehören zu dieser Kategorie. Umbenennungen berücksichtigen alten und neuen Pfad; auch das Löschen
  von Laufzeitdateien erhält die vollständige Abdeckung.

Natives `rules:changes:regexp` verlangt GitLab ab Version 19.2. Die gemeinsame Regel erfasst
jeden Pfad außerhalb der Dokumentationsfreigabeliste; eine passende README überstimmt niemals
eine Laufzeitänderung. MR-Vergleiche verwenden die Ziel-Diff-Basis, Standardbranch-
Pushes den vorherigen Branch-Stand. Erste Pushes und Ereignisse ohne Änderungs-
vergleich wählen vorsichtshalber vollständige Prüfungen. Geplante/manuelle Standardbranch-
Durchläufe behalten ebenfalls den vollständigen Pfad. Geschützte Merges verlangen weiterhin eine erfolgreiche aktuelle
Pipeline und aufgelöste Review-Diskussionen. Ein geschützter Standardbranch-Push kann
bei Aktivierung beide Kategorien zu GitHub spiegeln; die Veröffentlichung von Laufzeit-Images bleibt
bedingt und die Production-Freigabe manuell.

`check:documentation` verwendet den bestehenden vertrauenswürdigen `docker`-Runner-Pool der Plattform;
weder ein separater Dokumentationsrunner noch eine Koordinatorregistrierung sind erforderlich. Sein
versionierter Elternprozess `system-bootstrapper ci documentation "$CI_PROJECT_DIR"` nutzt die Docker-Befugnis dieses Runners,
um ein kurzlebiges, per Digest festgelegtes Node-Kind als Benutzer 1000 ohne Netzwerk,
Host-Socket, Bind-Mounts, zusätzliche Fähigkeiten oder geerbte CI-Zugangsdaten zu starten. Dies
isoliert die eigentliche Prüfung, nicht den vertrauenswürdigen Elternprozess: Beliebiger ungeprüfter Code
darf nicht auf einem gemeinsamen Socket-Runner eingeplant werden.

Das Kind erhält nur die Git-Objekte der beiden erforderlichen versionierten Snapshots, eine
neue Repository-Konfiguration und die versionierte Prüfung. Private Remote-URLs, Git-
Zugangsdaten/-Konfiguration/-Hooks, unbeteiligte lokale Referenzen, geänderte Dateien und Elternumgebung
werden nicht kopiert. Nur ausdrückliche nicht geheime CI-Diff-Selektoren und eine feste Git-
Safe-Directory-Einstellung gelangen ins Kind; eine leere Docker-Clientkonfiguration
verhindert implizite Proxy-Variableninjektion. Die Prüfung behält ihre strenge Socket-
Ablehnung bei. Der Elternprozess lädt das festgelegte öffentliche Image mit seinen normalen Zugangsdaten,
kopiert den bestehenden Bericht `test-results/documentation/` zurück und entfernt nur seinen
identitätsgeprüften Job-Container. Ein separates `after_script` wiederholt die begrenzte Bereinigung.
Der Dokumentationspfad behält sein dreiminütiges Job-Budget und hat keine Laufzeit-
Artefakte, Builds, Plattformtests oder langlebigen Ressourcen. Bestehende `docker`-Runner-
Tags und Ressourcengrenzen bleiben für vollständige Prüfungen unverändert.

Bilde Auswahl- und Dokumentationsregressionen mit dem festgelegten Operations-YAML-Parser, Node und Git nach, ohne Docker oder zusätzliche Lint-Pakete:

```sh
npm --prefix apps/bootstrapper ci --ignore-scripts --no-audit --no-fund
node tests/gitlab/ci-selection.js
node tests/gitlab/check-documentation.js
```

Diese Tests decken geänderte Pfade, Ereignis-/Veröffentlichungsrollen und echte Git-Diffs ab;
sie ersetzen weder GitLab CI Lint noch die erforderliche Laufzeitpipeline, wenn
CI selbst geändert wird. MR-Commits und zusammengeführte Standardbranch-Commits erhalten eigene Prüfungen;
die Pipeline verwendet kein früheres Kaltwiederherstellungsergebnis anhand gleicher Baumidentität wieder.

Der Laufzeitpfad bereitet den exakten gemeinsamen Wizard-Baum (bei historischen Quellen den
rekursiven Wizard-Gitlink) und die minimalen Build-Kontexte in `prepare:wizard-source` vor. Nachgelagerte Jobs verlangen, dass Archiv-
prüfsumme und aufgezeichnete Version zu `CI_COMMIT_SHA` passen; fehlende, beschädigte oder
veraltete Artefakte führen vor der Docker-Ausführung zum Fehler.

Acht Komponentenmatrix-Jobs laufen vor der Veröffentlichung. Jeder ist ein vertrauenswürdiger Elternprozess
mit festgelegter Docker CLI, `services: []` und dem bestehenden Runner-Tag `docker`.
Er ruft `system-bootstrapper ci isolated "$CI_PROJECT_DIR" "$COMPONENT"` auf, baut aus dem geprüften stdin-
Archiv und führt dann ein socketfreies, netzwerkdeaktiviertes Kind ohne geerbte CI-
Zugangsdaten aus. Berichte verlassen es über `docker cp`, da der Checkout-Pfad eines Jobs
auf dem Docker-Host nicht existieren muss.

Der bestehende Socket-Runner gibt dem Elternprozess Host-Docker-Befugnis; das Deaktivieren von
DinD-Diensten entfernt diese Befugnis nicht. Dieser Aufbau ist für vertrauenswürdigen Code,
nicht für feindliche Merge Requests auf einem gemeinsamen privilegierten Runner. Die Tests
stellen keinen zusätzlichen Runner bereit.

`prepare:wizard-source` prüft vor der Paketierung auch die gebündelten Docs gegen die vollständigen öffentlichen
Anleitungsquellen. Bearbeiten Sie zur Aktualisierung des Readers die Originalanleitungen,
bauen Sie das festgelegte Operations-Paket, führen Sie `system-bootstrapper docs export` aus und committen Sie den erzeugten Wizard-Katalog
im selben System-Commit. `system-bootstrapper docs check` prüft Quellabweichung und
Volltexterhalt; `node tests/wizard/docs-source.js` prüft auch den gemeinsamen nativen
Exporter sowie Kapitel-, Link- und Offline-Bildabdeckung.
`system-bootstrapper docs export --check` vergleicht den vollständig erzeugten Katalog.

Der erforderliche Job `test:wizard-browser` verarbeitet einen separat prüfsummengesicherten Kontext
aus demselben versionierten Wizard-Baum; historische Gitlink-Eingaben behalten ihre getrennte Identität. Sein vertrauenswürdiger Elternprozess baut die Browser-
Werkzeuge und führt die vollständige native Playwright-Suite in einem netzwerkdeaktivierten Kind
ohne Host-Socket, private Konfiguration oder Job-Zugangsdaten aus. Das Kind hat
2 GiB Arbeitsspeicher, zwei CPUs und ein Limit von 512 Prozessen. Berichte und JUnit verlassen es über
`docker cp`; die identitätsgeprüfte Bereinigung entfernt ausschließlich Kind und Image dieses Jobs.
Dies erhält Browserabdeckung in derselben System-Pipeline, wenn ein gemeinsames Release
keine separate Wizard-Quellcodepipeline nutzt.

Namen enthalten numerische Projekt-/Job-IDs. Traps und `after_script` entfernen ausschließlich die
exakt dem Job zugehörigen Container/Images. Das achtminütige Skriptbudget lässt Bereinigungs-
reserve innerhalb des zehnminütigen Jobs und jeder Bereinigungsbefehl ist begrenzt. Separate
JSON-Belege beim Ende und nach dem Skript unterscheiden erfolgreiche Abwesenheit von Daemon-
oder Entfernungsfehlern. Ein Bereinigungsfehler lässt ein sonst erfolgreiches Skript fehlschlagen,
während ein bestehender Fehler erhalten bleibt. GitLab macht aus einem Haupterfolg nicht allein deshalb einen
Fehler, weil `after_script` fehlschlägt; bewahren Sie daher dessen separate Diagnose auf.
SIGKILL oder Host-Verlust können beide Hooks verhindern; wiederholen Sie anhand der aufbewahrten zugehörigen Belege,
sobald der Daemon erreichbar ist. Ersetzen Sie dies niemals durch globale Docker-Bereinigung.

## Schranken für Gesamtsystem und Plattform

`test:candidate-image` baut `apps/bootstrapper/Dockerfile.controller` aus versionierten Laufzeit-Blobs
und dem validierten Wizard-Snapshot unter Verwendung von `.candidate-context/`. Beide Kontext-
paketierer unterstützen GNU- und BusyBox-tar. Das vollständige Image installiert festgelegte Sync-
Abhängigkeiten und kompiliert Sync. Ein Container ohne Netzwerkzugriff und Docker-Socket prüft,
ob das Paketmanifest neben der kompilierten Laufzeit bytegenau mit dem Manifest aus dem Quellcode
übereinstimmt. Er prüft außerdem die Laufzeitversionen sowie Lint, Compiler, Compose und
den Snapshot. Die Artefakte dokumentieren den Quellcode,
exakte Image-Identität und JUnit-Ergebnisse.

Bilden Sie Paketierung und Bau nach Vorbereitung des Wizard-Snapshots nach:

```sh
system-bootstrapper ci prepare-candidate "$PWD"
docker build -f apps/bootstrapper/Dockerfile.controller -t system-candidate:local - < .candidate-context/context.tar
```

`test:platform-candidate` führt dann einen separat autorisierten privilegierten verwerfbaren
Docker-Daemon aus und blockiert die Veröffentlichungsphase. Es baut Controller/Wizard aus
versionierten Parametern und lädt festgelegte GitLab-/Runner-/Helfer-/NGINX-Images vor. Sein vollständiges
Szenario deckt echtes GitLab-/Runner-/Registry-CI, eine bewusste Fehlerschranke,
Konfigurationsexport, kalten Harvest, Entfernung des Originalhosts und Wiederherstellung aus
Konfigurations-ZIP plus abgeschlossenem Seed in andere leere Pfade ab. Es prüft
ungecachte private Wizard-Image-Wiederherstellung und tatsächliche lokale ACME-Erneuerung/-Bereitstellung.
Siehe [Integrationsanleitung](e2e/README.md) für ausdrückliche Parameter, Ressourcengrenzen,
Bereinigung und Grenzen; weder bestehende Host-Daten noch private Konfiguration sind Eingaben.

Registry-Prüfung, privates Wizard-Derivat und der Root-GitLab-Veröffentlichungsbuild
verwenden `--provenance=false --sbom=false`: Betroffene Docker-/GitLab-Kombinationen lehnen
eine vor ihrem Gegenstand hochgeladene Attestierung mit `blob unknown to registry` ab. Siehe
[Docker-Attestierungsdokumentation](https://docs.docker.com/build/metadata/attestations/).
Registry-Digest-, Pull-/Run- und Artefaktprüfungen bleiben erforderlich; diese Wege
beanspruchen keine Attestierungsprüfung. Anderes Metadatenverhalten von Kandidaten-Images bleibt
unverändert.

## Statische Sicherheitsprüfung

Merge Requests mit Laufzeitänderungen und Builds des Standardbranches führen den
erforderlichen Job `test:codeql` parallel zu den Komponentenprüfungen aus. Er prüft
den versionierten System-Quellcode und den exakten eingebetteten Wizard-Baum (oder historischen Gitlink-Snapshot) mit CodeQL 2.27.4
und dessen offizieller Standard-Code-Scanning-Suite für JavaScript/TypeScript.
Jeder ausgegebene Befund, auch unterdrückte oder Baseline-Ergebnisse, lässt den Job
fehlschlagen; es gibt keine Ausnahmen für Abfragen oder Schweregrade. Das festgelegte
öffentliche CLI-Bundle wird vor der Verwendung anhand seiner Prüfsumme geprüft.
Der Scan-Kindcontainer hat weder Netzwerk noch Docker-Socket oder Zugangsdaten
und kann keine Anwendungs-Builds ausführen.

Der Scan analysiert die kanonischen eigenen Quellen. Aktuelle v3-Kontexte lassen
nur das unveränderliche historische Artefakt
`templates/project-bootstrap/wizard-build/typed-v6/runtime/project-ci.cjs` aus,
nachdem dessen fester SHA-256, regulärer Dateimodus und Lizenz-Hash geprüft wurden.
Pfade und Hashes bleiben in `scan-source.json`; die reguläre CLI und alle eigenen
TypeScript-Quellen werden analysiert. Alte v2-Kontexte behalten die strenge
Prüfung aller drei Kopien samt Producer und Lizenzen. Unvollständige, geänderte
oder verlinkte Artefakte werden abgelehnt; weitere generierte Pfade erhalten
diese Ausnahme nicht.

`tests/operations/project-ci-artifact.test.cjs` prüft unabhängig das reguläre
npm-Paket, den Nachweis, die Prüfsumme und die Quellbindung einschließlich
abweichender Quellen und Archivbytes. CLI-Adaptertests prüfen den Aufruf ohne
HTTP-Dienst. Die Browserausführung bleibt ein separates erforderliches Gate.

Damit entfällt bewusst die doppelte SAST-Prüfung generierten Codes und eingebetteter
Fremdbibliotheken. Der eingebettete Bibliothekscode wird durch diese Bundles nicht
erneut analysiert. Exakte Regenerierung belegt Übereinstimmung, keine Freiheit von
Sicherheitslücken; behalten Sie [Abhängigkeitsaudits](../docs/DEPENDENCY_SECURITY.md)
für die festgelegten Abhängigkeiten bei.

Für die CodeQL CLI gelten eigene [Lizenzbedingungen](https://github.com/github/codeql-cli-binaries/blob/main/LICENSE.md).
Die kostenlose automatisierte Nutzung setzt eine auf GitHub gehostete und gepflegte
Open-Source-Codebasis voraus; ein externer GitLab-Runner wird unterstützt. Ein privater
oder ausschließlich auf GitLab gepflegter Fork muss seine Lizenzberechtigung vor
Ausführung dieses Jobs klären. Die MIT-Lizenz des Projekts gewährt keine CodeQL-Lizenz,
und der Job schließt kein Abonnement ab. Rechenleistung und Speicher des Runners
liegen weiterhin in der Verantwortung des Betreibers.

`system-bootstrapper ci prepare-codeql "$PWD"` paketiert nach der normalen Wizard-Quellvorbereitung
die versionierten Eingaben. `system-bootstrapper ci codeql-parent "$CI_PROJECT_DIR"` führt diesen geprüften Kontext
auf dem ausgewählten vertrauenswürdigen Docker-Runner mit dessen üblichen
CI-Identitätsvariablen aus. Der Kindcontainer ist auf 6 GiB RAM und zwei CPUs
begrenzt. Für die Image-Vorbereitung und den Scan gilt das Zeitlimit des GitLab-Jobs.
Der übergeordnete Prozess wartet auf das Ende des Scanners und sammelt die Berichte,
bevor er die Ressourcen freigibt. SARIF-Ergebnisse,
Extraktionsabdeckung, Quellidentitäten und Bereinigungsnachweise werden unter
`test-results/codeql/` aufbewahrt. Fehlende Abdeckung oder ein beliebiger Befund
lassen den Job fehlschlagen. Bei Befunden zeigt das Jobprotokoll deren Anzahl und
den Pfad zum SARIF-Bericht. Schlägt ein Scannerbefehl oder das Einsammeln eines
Berichts fehl, nennt das Protokoll den betroffenen Schritt. Auch Fehler beim Erstellen und Starten des Containers
halten begrenzte, von Zugangsdaten bereinigte Ausgaben sowie Phase und Exit-Status
fest, bevor ein Scan beginnen kann. Breitere Qualitätssuites können getrennt zur
Einzelfallprüfung ausgeführt werden; ihre zusätzlichen Heuristiken sind nicht
mit dieser Standard-Sicherheitsprüfung gleichzusetzen.

## Ausdrückliche Live-Adapter

Skripte unter `*/live/` benötigen eine vom Betreiber vorbereitete verwerfbare Plattform. Einige verwenden feste `system_*`-Namen, localhost-Routen, vorbereitete Nutzdaten und private Zugangsdaten. Sie dürfen weder Production noch eine Arbeitsplatzinstallation ansprechen. Native Prüfungen laufen im geprüften Controller und verwenden die bestehende einsatzbereite Automatisierungskennung ohne Initialisierung oder Erneuerung. Runner-Änderungen verlangen ausdrückliche Zustimmung zu einem verwerfbaren Projekt und ein unveränderliches Job-Image. Der isolierte Runner führt sie niemals durch Glob-Suche aus.

`wizard/live/build.js` verlangt `SYSTEM_WIZARD_LIVE_ACCEPTANCE=true` und ein ausdrückliches
numerisches `SYSTEM_WIZARD_EXPECTED_PROJECT`. Übergeben Sie Sync-Zugangsdaten privat in
der Kandidatenumgebung, nicht in Befehlsargumenten oder Protokollen. Es importiert Quellcode und
aktiviert echtes CI in diesem verwalteten Repository, prüft wiederholte Quellcode-/Pipeline-
Identität und erforderliche Build-/Browser-/Digest-Nachweise und erhält die Production-
Adresse. Es ruft niemals Bereitstellungs-, Reset-, Seed-, Push- oder Neustart-Endpunkte auf.
Seine private Nachweisdatei ist `/tmp/wizard-build-live-evidence.json` und sein Gesamt-
budget beträgt 65 Minuten. Es erneuert Zugriffstoken vorbeugend und wiederholt ein
GET mit Authentifizierungsfehler einmal; verändernde POSTs werden niemals blind wiederholt.

`wizard/acceptance-driver.js` prüft diese Polling-/Erneuerungs-/Fristverträge
mit Offline-Transporten. Build-Abnahme allein belegt weder MR-Fehler,
Review/Beta noch Production-Freigabe oder Rollback. Verwenden Sie die entsprechenden
[Umgebungs-](../templates/project-bootstrap/wizard-environments/README.md) und
[Production-Verfahren](../templates/project-bootstrap/wizard-production/README.md) für
diese ausdrücklichen Vorgänge.

Host-Release-Regressionsprüfungen rufen kompilierte gemeinsame Nest-Dienste über `tests/bootstrapper/paired-native-fixture.cjs` und bestehende `tests/operations/host-*.test.cjs`-Suiten auf. Docker/Git und Bereitschaftsports sind kontrollierte Fixtures; echtes Dateisystem, Git, Prozesseigentümerschaft und Advisory-Sperren werden weiterhin lokal geprüft. Fehlermatrizen decken Quell-/Image-Autorität, Ablehnungen vor Änderungen, unterbrochene Eigentümerschaft, Konfigurationsabweichungen, Kalt-Checkpoints und Wiederherstellungsfehler ab, ohne für jede Ablehnung eine weitere Plattform aufzubauen.

`tests/bootstrapper/public-controller-update.cjs` und `public-upgrade.cjs` prüfen Paar-Update, Plan/Apply/Wiederherstellung und API-unabhängigen Rollback über die gemeinsamen Dienste. Die vollständige Matrix für ruhende Controller liegt in `tests/operations/host-runtime-inspection.test.cjs`. Öffentliche Upgrade-Fixtures wählen die passende Release-Checkout-Version einschließlich historischer Veröffentlichungen; sie leiten Datenbankmigrationsnachweise niemals aus einem neueren Checkout ab.

Das Szenario zum Erhalt der Paar-Pins setzt auch sein exakt beibehaltenes Paar zurück und baut daher kein identisches erfolgreiches Update in einem separaten Rollback-Kurztest. Eine erfolgreiche Reparatur bei gestopptem Controller prüft, dass Routen, authentifiziertes Sync und Runner-Kontakte nach dem Start ausgeführt werden. Ein Bereitschaftsfehler nach dem Start prüft die erhaltene Lease-/Journalgrenze; direkte native Laufzeittests prüfen falsche Wizard-Routen und veraltete Runner-Kontakte, ohne für jeden entfernten Bereitschaftsport eine ganze Reparatur zu wiederholen.
