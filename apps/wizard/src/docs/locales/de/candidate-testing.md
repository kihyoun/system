# Plattformabnahme in einer verwerfbaren Umgebung

`candidate.js` führt ein ausdrückliches Smoke- oder vollständiges Plattformszenario mit privatem Daemon aus.
Es ist vom isolierten Manifest getrennt; Offline-Transporte prüfen seinen
Lebenszyklusvertrag, ohne Docker zu starten. Die erforderliche Root-CI-Plattformschranke
führt das vollständige Szenario aus, einschließlich nativer gemeinsamer System-Einrichtung und Beta-Lebenszyklen,
Konfigurations-plus-Seed-Wiederherstellung, ungecachter Beschaffung privater
Wizard-Images und lokaler ACME-Erneuerung.

## Grenze und Voraussetzungen

Verwenden Sie einen vertrauenswürdigen Linux-Treiber mit Node 24 und Docker-CLI-Zugriff auf den vorgesehenen
äußeren Docker-Daemon. Weder eine bestehende System-Installation noch ein WSL-Konto, lokaler Seed,
private Konfiguration, global benannter Plattformcontainer oder Arbeitsplatzpfad sind
Eingaben. Der Treiber kann innerhalb eines CI-Containers laufen: HTTP-Anfragen werden durch
Node im privaten Kandidaten-Bootstrapper ausgeführt, nicht über das
Loopback des CI-Containers. Auf dem äußeren Daemon wird kein Port veröffentlicht. HTTP-Prüfungen laufen durch Node innerhalb
des zugehörigen Kandidaten über dessen privates Bridge-Gateway und privates NGINX.

Der Treiber erstellt einen zufällig benannten, mit Eigentumslabel versehenen **privilegierten DinD**-
Container, ein zugehöriges Netzwerk und ein Docker-Datenvolume. DinD hat seinen eigenen Unix-
Socket; der Host-Socket wird niemals hinein eingebunden. Feste `system_*`-Namen, innere
Docker-Netzwerke, Ports 80/8071/5050 und Dienst-Volumes bleiben auf diesen Daemon beschränkt.
Der innere Bootstrapper erhält diesen **inneren** Socket, weil der normale System-
Start ihn benötigt. Verwenden Sie dieses Testgerüst niemals für nicht vertrauenswürdigen Kandidatencode:
Privilegierte Docker-Ausführung teilt den Host-Kernel und garantiert keine Host-
Isolation. Auf der äußeren Plattform wird kein zusätzlicher GitLab-Runner bereitgestellt.

Prüfen Sie vor jedem echten Durchlauf den exakten Kandidaten und das DinD-Image, beschaffen Sie die
Ressourcen-Lease des Koordinators und vereinbaren Sie ein Testfenster. Der DinD-Container ist
auf vier CPUs und 12 GiB RAM begrenzt. Planen Sie zusätzliche Reserve auf dem äußeren
Host, für Image-Archive, Image-Entpackung und GitLabs Datenvolume ein; Dockers Volume
erzwingt keine Speicherplatzquote. Speicherplatz-/RAM-Prüfungen und eine Lease müssen außerhalb
dieses Treibers vor dessen Aufruf erfolgen. Smoke-Szenarien verwenden ein internes
äußeres Netzwerk. Das geführte Szenario verwendet den exakten bestehenden System-
Kandidatencommit aus einem privaten Git-Bundle. Es prüft Commitbaum und nativen
`apps/wizard/`-Baum, pusht mit `ci.skip` ausschließlich in sein bestehendes eigenes
Testprojekt und verwendet die vorgebauten Helper-/Wizard-Images. Es erzeugt keinen
zusätzlichen System-Build oder Kandidatenpipeline. Normale Anwendungs-Review-/Beta-Tests bleiben.

GitLab, Sync, Wizard und System Beta verwenden exaktes Host-TLS über die bestehende
lokale ACME-Stelle. Die Registry behält den privaten HTTP-Endpunkt auf Port 5050;
das Szenario behauptet keine HTTPS-Registry-Verifikation.

Sobald GitLab und sein Runner bereit sind, vergleicht `operational-cli-observation`
die Status- und Protokollausgaben der installierten CLI mit den Daten des
Docker-Daemons zu den verwalteten Diensten. Die Prüfung vergleicht die
Container-Identitäten vor und nach den Befehlen. Bei einem Dienst ohne Docker-
Zustandsprüfung steht in der JSON-Ausgabe `null` als Zustandswert. Schlägt ein
Docker-Befehl fehl, nennt der Prüfbericht den Vorgang. So bezeichnet
`operational-cli-services-before-failed` die erste Dienstinspektion und
`operational-cli-logs-json-failed` die Abfrage der Protokolle im JSON-Format.
Befehlsausgaben und Protokollinhalte bleiben außerhalb des Prüfberichts.

Nach der geführten HTTPS-Konfiguration führt der ursprüngliche Kandidat
`firewall-candidate-https-dns-hairpin` aus. Die Prüfung bestätigt zunächst
die Identität des inneren Docker-Daemons und seines Netzwerk-Namensraums sowie
von Controller, Runner, Webproxy und privatem ACME-Netzwerk. Sie installiert
die produktiven Firewallregeln im Netzwerk-Namensraum dieses Daemons. Der
Controller löst den GitLab-Namen über den DNS-Server der Testumgebung auf und
ruft `/users/sign_in` per TLS mit dem Stammzertifikat der ausstellenden Stelle
ab. Ein Kernelzähler muss die Adressumsetzung zum privaten Bridge-Gateway
bestätigen. Nach dem Entfernen der Umsetzung wiederholt die Prüfung den
GitLab-Aufruf vom inneren Daemon, von einem Container an der Bridge und aus dem
Netzwerk-Namensraum des Runners. Der Daemon prüft zusätzlich die HTTP-Anmelderoute
und das ACME-Verzeichnis. Der ACME-Client identifiziert sich bei der Anfrage
und prüft die Antwort auf das Feld `newNonce`. Siehe [RFC 8555, Abschnitt 6.1](https://www.rfc-editor.org/rfc/rfc8555.html#section-6.1).

Die Firewallregeln bleiben während Einrichtung, Deployment und Stopp der
geführten Beta aktiv. `firewall-candidate-rules-active-through-ci` prüft sie
anschließend erneut. `firewall-candidate-rules-cleanup` bestätigt auch nach
einem fehlgeschlagenen Routenaufruf, dass beide Tabellen der Testumgebung
entfernt wurden. Bricht die Prüfung früher ab, können spätere Stufen im
Prüfbericht fehlen.

Bei einem Fehler steht der Grund unter `reason` in der jeweiligen Stufe von
`results.json`. `firewall-web-rules-install-kernel-check-failed` bezeichnet
die nft-Prüfung vor dem Schreiben. Ein `kernel-commit`-Fehler tritt beim
Schreiben auf. Meldet nft eine exakt übereinstimmende Regel, kann der Grund
auch die Anweisung zur Protokollierung oder Adressumsetzung benennen.
`firewall-web-controller-probe-dns-request-failed` bezeichnet die
DNS-Abfrage des Controllers. Die Endung `unrecognized-exit` kennzeichnet
eine bestätigte Prozessbeendigung ohne passende Diagnose. Bei einem
Transportfehler kann ein Systemfehler wie `ETIMEDOUT` hinzukommen. Scheitert
auch die Bereinigung, erscheint deren eigener Fehlergrund in der Bereinigungsstufe.

Bevor der ursprüngliche Kandidat GitLabs TLS-Konfiguration ändert, wartet er auf
den Abschluss der asynchronen Registrierung des Standard-Wizards. Die HTTPS-
Beta-Basisprüfung bestätigt die Registrierung erneut. Ein abgelehnter Commit für
die verwaltete CI behält seine bisherige öffentliche Fehlermeldung; Sync
protokolliert ausschließlich eine geprüfte numerische HTTP-Statusmarkierung.
Nur bei diesem Fehler liest der Kandidat einen begrenzten Log-Ausschnitt und
bewahrt den festen Statuscode auf, niemals die Antwort der Gegenstelle oder
übrige Log-Inhalte. Weder die Bereitschaftsprüfung noch die Diagnose wiederholen
eine fehlgeschlagene Registrierung oder starten eine Pipeline.

Die v2-Nachweisgrenze lautet `native-lifecycle-with-contract-verifier`. Echte native
Einrichtung reserviert Beta im gemeinsamen Projekt; echte Bindung, Docker-Deployment,
Image-Eigentum, TLS, Stop und Bereinigung laufen auf der eigenen Plattform.
Positive und negative Vertragstests des unveränderten Production-Prüfers prüfen
die Pipelineautorisierung. Der Test-Helper wählt ausdrücklich `contract-fixture`;
die Production-Runtime hat keinen Fixture-Schalter. Pipeline-/Job-Identitäten sind
als Fixtures gekennzeichnet und werden nie als erfolgreiche native CI veröffentlicht.
Der übergeordnete Kandidat läuft noch, sein Abschluss kann ihn daher nicht selbst
autorisieren. Production-Konfiguration und laufendes Image müssen stets unverändert bleiben.

Der Veröffentlichungsvalidator akzeptiert dieses explizite v2-Schema und erhält
die historische v1-Prüfung. Weder Offline-Harness-Tests noch reine Betreiber-Vorprüfung
belegen einen abgeschlossenen nativen wegwerfbaren Lauf. Alle nativen Phasen teilen
die feste absolute Frist mit begrenzter Bereinigung und ohne automatische Verlängerung.


Verwerfbare GitLab-Instanzen verwenden `puma['worker_processes'] = 2` über die
offizielle Umgebungsvariable `GITLAB_OMNIBUS_CONFIG`. Verschachtelte Container können
die Ressourcen des äußeren Hosts statt der Grenzen des privaten Daemons erkennen.
Der ursprüngliche und der wiederhergestellte Controller übergeben dieselbe Einstellung;
der native GitLab-Start reicht sie bei der ersten Erstellung, beim Upgrade und beim Rollback weiter.
Dabei werden die deklarierten unveränderten GitLab-Images verwendet. Der gewöhnliche Start
bleibt unverändert, wenn die Variable nicht gesetzt oder leer ist. Die Einstellung wird vor
`gitlab.rb` ausgewertet und nicht in diese Datei geschrieben. Deshalb muss sie bei jeder
Controller-Erstellung übergeben werden. Siehe GitLabs [Docker-Konfiguration](https://docs.gitlab.com/install/docker/configuration/#pre-configure-docker-container)
und [Puma-Dimensionierung](https://docs.gitlab.com/administration/operations/puma/).

## Ausdrückliche Parameter

Erstellen Sie eine öffentliche JSON-Spezifikation mit `daemonImage` als exaktem Docker-DinD-
Release **und geprüftem sha256-Digest**. Es gibt bewusst keinen beweglichen oder
erfundenen Standardwert. `images` muss genau diese Rollen enthalten:

| Rolle | Eingabe | Tag im privaten Daemon |
| --- | --- | --- |
| `candidate` | Vollständiges System-Kandidaten-Image einschließlich seiner festgelegten Wizard-Dateien und installierten Sync-Abhängigkeiten | `system-candidate:under-test` |
| `wizard` | Vorbereitetes Wizard-Web-Image | `systembootstrapper/wizard` |
| `gitlab` | Ausgewähltes unterstütztes GitLab-Image | `candidate-gitlab:under-test` |
| `runner` | Kompatibles GitLab-Runner-Image | `candidate-runner:under-test` |
| `nginx` | Ausgewähltes NGINX-Image | `nginx:latest` (nur ein innerer Kompatibilitätsalias) |

Jede Rolle besitzt `archive`, eine absolute treiberlokale reguläre Image-Archivdatei,
erstellt mit `docker image save`, und `id`, die exakte `sha256:`-Image-ID, ermittelt
mit `docker image inspect --format '{{.Id}}' IMAGE`. Dies sind **Image-IDs**,
keine Registry-Manifest-Digests. Der Daemon wird per Registry-Digest festgelegt; jede
geladene Rolle wird anhand der Image-ID geprüft, bevor ihr erwarteter lokaler Alias zugewiesen wird.
Die Archive müssen alle erforderlichen Schichten der Dienst-Images enthalten. Der Treiber streamt
nur diese ausdrücklichen Dateien, nicht Checkout, Host-Docker-Speicher oder vorhandene Daten.
Der Bootstrap ruft den versionierten Speicherschutz `prepare-local` mit dem
zugehörigen privaten Host-Stammverzeichnis auf, erstellt Live-Verzeichnisse unter `/candidate-data/platform`
im Stammdateisystem dieses Daemons und bindet Konfiguration unter `/state` ein. Ein separater
journalisierter leichtgewichtiger Eigentümer liefert ein externes Backup-Volume unter `/seed-device`;
der konfigurierte Backup-Mount `/external-seed` fehlt beim normalen Start. Dies sind verwerfbare Kandidatenpfade, niemals das
angeschlossene Production-Volume. Jeder Docker-Vorgang wird sowohl durch das verbleibende
Gesamtbudget als auch sein eigenes Zeitlimit begrenzt.
Verwenden Sie Kandidaten-Images, die ohne private Konfiguration oder Zugangsdaten gebaut wurden.

Beispielsweise hat eine Rolle diese Form:

```json
{"archive":"/job/images/candidate.tar","id":"sha256:<64 verified hexadecimal characters>"}
```

`readinessMilliseconds` ist optional: 1.000–1.200.000, Standard 1.200.000 pro Smoke-
Bereitschaftsschranke. Normale Smoke-Tests haben ein zwanzigminütiges Budget;
ACME ohne GitLab-Upgrade teilt ein fünfundzwanzigminütiges Budget unter allen
Eigentümern. Ein GitLab-Upgrade ohne geführte Vorschauen hat sechzig Minuten.
`guidedPreviewAcceptance === true` und `gitlabUpgradeAcceptance === true`
wählen zusammen fünfundsiebzig Minuten; eine zusätzlich vorbereitete `publicUpgrade`-
Testumgebung wählt 360 Minuten für die zusätzlichen nativen öffentlichen CLI-,
Sicherungs- und Wiederherstellungsprüfungen. Jedes Szenario verwendet eine absolute Frist, die zwischen begrenzten Docker-/HTTP-
Vorgängen geprüft wird. Normale Docker-Aufrufe der vollständigen Abnahme nutzen
das verbleibende gemeinsame Budget statt eines konkurrierenden Transportlimits.
Native Vorgangsfristen gelten weiterhin. Bereitschaftsabfragen, ausdrückliche
Diagnoseaufrufe und eigene Bereinigung behalten ihre separaten Grenzen. Normale
Smoke-Tests behalten zehn Minuten je Archivimport und standardmäßig zwei Minuten
je Docker-Aufruf. Einzelne HTTP-Anfragen behalten ihre bestehenden Grenzen
(normalerweise zehn Sekunden). Ein ausdrückliches Abgeben der Ereignisschleife
vor jedem Docker-Vorgang liefert wartende Signal-Callbacks aus. Abbruch wird
zwischen Vorgängen beachtet, sodass ein synchroner Aufruf den kooperativen Abbruch
bis zu seiner wirksamen Frist verzögern kann. CI muss den Beleg aufbewahren und
nach erzwungener Beendigung geschützte Bereinigung zulassen.

Aus einem versionierten LF-Checkout; das signierte Beispiel muss unverändert validieren:

```sh
SYSTEM_DISPOSABLE_CANDIDATE=I_ACCEPT_PRIVILEGED_DISPOSABLE_EXECUTION \
  node tests/e2e/candidate.js /job/candidate-spec.json
```

Temporäre zufällige GitLab-root- und Sync-Zugangsdaten werden im Speicher erzeugt und
nur über stdin in den verwerfbaren Daemon/Kandidaten geschrieben. Sie fehlen
in Befehlsargumenten, öffentlicher Spezifikation und Berichten. Konfiguration wird
aus dem öffentlichen Beispiel erzeugt, wobei nur benannte Zuweisungen nach der
Signatur geändert werden; ein ungültiger Cube führt zum sicheren Abbruch. Private Host-Konfiguration wird nicht gelesen.

## Native Bereinigung und begrenztes Wachstum

`test:platform-candidate` fügt die Phase `cleanup-native-controlled-growth`
im ursprünglichen Daemon hinzu, bevor Plattformdienste starten. Sie prüft
die Bestandsaufnahme der tatsächlichen Bereinigungs-CLI im Probelauf und
verwendet anschließend denselben Dienst und dieselben Docker-Adapter in
drei Build- und Bereinigungszyklen. Jeder Zyklus baut ohne Netzwerkzugriff ein
kleines `FROM scratch`-Image und erstellt einen isolierten Container, ein
Netzwerk, ein mit Daten gefülltes Volume und einen Runner-Cache. Die Prüfung
bestätigt deren Entfernung und vergleicht den Bestand des Daemons mit dem
Ausgangsbestand. Ressourcen aktiver Jobs, darunter ein laufender
BuildKit-Worker, fremde und ähnlich aussehende Ressourcen sowie geschützte
Produktions- und Wiederherstellungs-Fixtures bleiben bei jedem Durchlauf
erhalten. Ein unabhängiger Prozess stellt fest, dass ein anderer Prozess
die Daemon-Sperre hält. Danach wird der sperrende Prozess beendet. Der
wartende Prozess muss eine neue Sperre übernehmen, sie freigeben und prüfen,
dass sie entfernt wurde. Die drei Durchläufe verwenden die Vorbereinigung.
Eine separate Nachbereinigung prüft, dass ein als aktuell bestätigter Job
seinen eigenen entbehrlichen Container entfernen kann.

Der Nachweis nennt `isolated-job-state-fixture` als Quelle für den
Job-Status und die Zulässigkeit der Runner-Bereinigung. Die Prüfung des
CI-Job-Tokens läuft über den tatsächlichen CI-Bereinigungseinstieg.
Der Kandidat misst nach der Bereinigung die tatsächliche Kapazität und
speichert für jeden Zyklus die vorzeichenbehaftete Differenz der freien
Bytes im Docker-Volume-Dateisystem. Andere Vorgänge auf dem zugrunde
liegenden Dateisystem können diese Nettoänderung beeinflussen. Das Entfernen
der Docker-Objekte und das begrenzte Bestandswachstum werden separat anhand
des Bestands geprüft, der nach Einrichtung des gemeinsamen
Kapazitätsprüfvolumes erfasst wurde.

Reservieren Sie für einen eigenständigen Lauf dieselben Ressourcen wie für
den vollständigen Kandidatentest. Bauen Sie den Controller aus dem
[versionierten Kandidatenkontext](../README.md#full-system-and-platform-gates)
und exportieren Sie das Image mit `docker image save`. Verwenden Sie für den
vorbereitenden Daemon einen containerd-basierten Docker-Image-Speicher, damit
die exakten OCI-Deskriptoren bei der Übergabe erhalten bleiben. Der folgende
Befehl legt die festgelegten Node- und BuildKit-Images in einem vorhandenen
privaten Verzeichnis ab und gibt die beiden Datensätze für
`cleanupImages` aus:

```sh
node -e 'console.log(JSON.stringify(require("./tests/e2e/cleanup-native").prepare(process.argv[1])))' /absolute/private/images
```

Verwenden Sie diese Datensätze und die exakte Controller-Image-ID in einer
privaten JSON-Spezifikation:

```json
{
  "daemonImage": "docker:29.9.2-dind@sha256:9e79b879b177fbd72c34376a3dd3d91747da5db49e1f560f76aea59561471977",
  "images": { "candidate": { "id": "sha256:<controller-id>", "archive": "/absolute/private/images/controller.tar" } },
  "cleanupImages": {
    "node": { "id": "sha256:<node-id>", "archive": "/absolute/private/images/cleanup-node.tar" },
    "buildkit": { "id": "sha256:<buildkit-id>", "archive": "/absolute/private/images/cleanup-buildkit.tar" }
  }
}
```

```sh
SYSTEM_DISPOSABLE_CANDIDATE=I_ACCEPT_PRIVILEGED_DISPOSABLE_EXECUTION \
  node tests/e2e/candidate.js cleanup-native /absolute/private/spec.json
```

Dieser Modus erstellt und entfernt seinen eigenen im Journal erfassten
Daemon und sein internes Netzwerk. Er lädt ausschließlich den Controller
und die beiden Fixture-Images. Bei der Vorbereitung werden die
Fixture-Archive direkt anhand ihrer Digests exportiert. Der private
Daemon prüft die geladenen Deskriptoren und Image-IDs, bindet jedes
Repository an seinen verifizierten Digest und prüft die exakten
festgelegten Referenzen, bevor die Testumgebung läuft. Die Testumgebung
erhält nur den privaten Socket. Bei älteren Docker-Archiven, die die
festgelegten OCI-Deskriptoren nicht erhalten können, schlägt die Übergabe
fehl. Ergebnisse erscheinen in denselben JSON- und JUnit-Nachweisen wie
die übrigen Kandidatentests.

## Nachweise und Bereinigung

Die ersten Smoke-Schranken verlangen eine geroutete HTML-Antwort vom Wizard, eine echte
Sync-Anmeldung und authentifizierten Fetch der signierten Hauptkonfiguration mit
denselben temporären Sync-Zugangsdaten. Dies belegt weder Browserdarstellung noch
GitLab-/Runner-/Registry-Betriebsbereitschaft. Es aktiviert keine Wizard-Quellcode-/Build-Abläufe,
erstellt keine Bereitstellungspipelines und führt keinen Production-Rollout aus. Die normale
standardmäßige Wizard-Registrierung beim Bootstrap erfolgt nur im verwerfbaren Kandidaten.

`test-results/e2e/<run-id>/results.json` verzeichnet begrenzte Phasenergebnisse, exakte
zugehörige Ressourcenidentitäten und Image-IDs; `junit.xml` liefert CI-Testnachweise.
Weder rohe Docker-Protokolle noch rohe HTTP-Antwortinhalte, Token, Zugangsdaten oder Fehlerausgaben von Unterprozessen
werden veröffentlicht. Nutzen Sie die bereinigten Phasen-/Fehlercodes zur Diagnose. Der
Beleg wird als Checkpoint
vor jeder Erstellung einer äußeren Ressource gespeichert, damit eine unterbrochene Erstellung abgeglichen werden kann.
Jeder Beleg wird vollständig in eine eindeutige temporäre Datei im selben Verzeichnis geschrieben,
per fsync synchronisiert, geschlossen und atomar über den vorherigen Beleg umbenannt. Ein unterbrochener
oder durch volles Laufwerk gescheiterter Schreibvorgang erhält den vorherigen vollständigen Beleg einschließlich eines ausstehenden
Erstellungsnamens, falls der folgende Checkpoint mit vollständiger ID scheiterte. Ein abrupter Prozessabbruch
kann eine kleine unvollständige `.tmp`-Datei hinterlassen; die Bereinigung liest nur `results.json`.
Auf dem Linux-Treiber synchronisiert ein Checkpoint nach jedem Umbenennen auch das enthaltende Verzeichnis per fsync.
Berichtsverzeichnisse und ihre Vorfahren werden vom
Blatt bis zur Dateisystemwurzel vor der Ressourcenerstellung synchronisiert, einschließlich bestehender
Pfade, die ein früherer fehlgeschlagener Checkpoint möglicherweise ohne dauerhafte Speicherung erstellt hat.
Jeder Synchronisierungsfehler bricht den Checkpoint ab. Diese Garantien hängen davon ab,
dass Dateisystem und Speicher fsync einhalten; bewahren Sie Belege auf persistentem Speicher auf.
Native Windows-Tests prüfen atomaren Ersatz bei Prozessabsturz, aber Nodes
Windows-Dateisystem-API bietet nicht dieselbe Verzeichnis-fsync-Garantie.
Erfolgreiche Windows-Tests dürfen nicht als Nachweis für Dauerhaftigkeit bei Stromausfall dargestellt werden.

Bereinigung läuft bei Erfolg, Fehler und kooperativem SIGINT/SIGTERM. Sie listet auch gestoppte
Container auf, unterscheidet fehlende Ressourcen von einem unerreichbaren Daemon und
prüft vor Entfernung exakte Namen, Eigentumslabels und vollständige IDs. Ein fehlgeschlagener oder
fremder Container blockiert den Abbau abhängiger Volumes/Netzwerke. Ein Bereinigungsfehler
macht Erfolg zu Fehler und niemals einen Hauptfehler zu Erfolg.
Sie verwendet kein globales Prune und berührt keine Ressourcen anderer Durchläufe.

Bewahren Sie nach SIGKILL, Stromausfall oder nicht verfügbarem Daemon den Beleg auf und wiederholen Sie
nur diesen Bereinigungseinstiegspunkt, sobald der vorgesehene äußere Daemon verfügbar ist:

```sh
SYSTEM_DISPOSABLE_CANDIDATE=I_ACCEPT_PRIVILEGED_DISPOSABLE_EXECUTION \
  node tests/e2e/candidate.js cleanup test-results/e2e/RUN_ID/results.json
```

Eine ausstehende Erstellung ohne ID wird anhand ihres eindeutigen journalisierten Namens geprüft;
Eigentümerschaft und resultierende vollständige ID müssen vor dem Löschen nachgewiesen sein. Unbekannte oder
fremde Instanzen werden abgelehnt. Die Bereinigung übernimmt, kopiert oder zerstört keine
bestehende System-Installation. Erzwungene Prozessbeendigung kann keine
sofortige Bereinigung garantieren; CI muss Belege aufbewahren und einen unabhängigen Bereinigungs-Hook ausführen.

## Offline-Lebenszyklusverträge

Native Node-Offline-Tests decken Befehlsaufbau, Socket-
Grenze des privaten Daemons, Loopback-Bindung, exakte Image-Identität, erfolgreichen und abgelehnten Fetch,
Signaturerhalt, Trennung temporärer Zugangsdaten und Berichte, Zeitlimit und
Abbruch, gestoppte/fehlende Ressourcen, Wiederherstellung ausstehender Erstellung, Ablehnung fremder Ressourcen
und Daemon-/Entfernungsfehler ab. Regressionen beenden außerdem einen Kindprozess während
eines teilweisen Belegschreibens, lassen den ID-Checkpoint nach Erstellung scheitern, stellen den vorherigen
ausstehenden Beleg wieder her und liefern zwischen Kopieren und Laden einen Makrotask-SIGTERM-Handler aus.
Geordnete Tests mit injizierter Ein-/Ausgabe prüfen zusätzlich Linux-Verzeichnispersistenz und die
Ablehnung der Ressourcenerstellung nach Synchronisierungsfehlern bei Vorfahren oder nach dem Umbenennen.
Sie rufen weder Docker noch Live-HTTP auf:

```sh
node tests/shared/disposable-candidate-contract.js
```

Diese Offline-Tests belegen weder privilegierte Kandidatenausführung noch eine echte
GitLab-Pipeline. Führen Sie für dieses Verhalten die erforderliche vollständige Plattformschranke aus. Bestehende
`*/live/`-Skripte werden nicht automatisch importiert; ihre Annahmen fester Namen
müssen ausdrücklich an den zugehörigen privaten Daemon angepasst werden.

## Erforderliches vollständiges Plattform-CI

`test:platform-candidate` läuft nach jedem isolierten/Image-Test und blockiert die
bestehende Veröffentlichungsphase. Sein vertrauenswürdiger Node-24-/Alpine-Elternprozess installiert dieselben
festgelegten CLI-Werkzeuge wie System, baut den vollständigen System-Kontext und den Wizard
aus dem validierten festgelegten Snapshot und lädt die festgelegten Dienst-Images vor.
Der Job wird mit einer GitLab-Ressourcengruppe serialisiert. Die Image-Vorbereitung
hat ein separates begrenztes Budget. Die kombinierte Ausführung geführter Vorschauen
und des GitLab-Upgrades mit öffentlicher Release-Upgrade-Testumgebung hat ein festes
gemeinsames Limit von 360 Minuten für ursprünglichen Host, wiederhergestellten Host,
ACME-Stelle und weitere Ressourceneigentümer. Ohne diese zusätzliche Testumgebung
behält das kombinierte Szenario fünfundsiebzig Minuten. Das Runner-Skript erlaubt
390 Minuten, die separate Bereinigung zehn Minuten und der gesamte Job 405 Minuten.
Der Runner-Host benötigt zwölf GiB Kandidaten-RAM zusätzlich zu seiner bestehenden Plattform-/Job-
Reserve und genügend freien Speicher für Image-Archive, Entpackung und GitLab-Zustand.

Die CI-Spezifikation setzt ausdrücklich `fullAcceptance: true` und liefert ein
passendes festgelegtes Runner-Helfer-Image über `supportImages.helper`. Zusätzlich
zu geroutetem HTML und authentifiziertem signiertem Fetch prüft der vollständige Treiber ein neues
GitLab und einen Runner, wiederholt die Registrierung ohne doppelte Pools oder aktive Einrichtungs-
Zugangsdaten, erstellt ein zugehöriges privates Projekt, führt eine echte Docker-Build-/Push-/
Pull-/Run-Pipeline mit Artefaktlieferung aus und belegt, dass ein bewusst fehlgeschlagener Job
den nachgelagerten Lieferjob blockiert. Er widerruft seine temporären API-Zugangsdaten
und bestätigt HTTP 401, bevor Dienste für den Seed-Zyklus stoppen. Der nachfolgende Konfigurations-plus-Seed-Wiederherstellungsadapter prüft den Lebenszyklus vom externen
Backup zu neuem lokalem Speicher und dessen Fehlerschutz innerhalb desselben Durchlaufs.
Ein Production-Rollout erfolgt nicht.

Das Manifest verzeichnet einzelne Phasenergebnisse und bereinigte numerische Pipeline-/
Job-/Projektidentitäten. Fehlgeschlagene Pipelines erhalten bereinigte Job-Status/-Gründe,
ohne rohe Traces, Zugangsdaten, Konfiguration oder Docker-Ausgaben. Sowohl Shell-
Traps als auch GitLab-`after_script` wiederholen eigentumsgeprüfte Bereinigungsbelege. Nur
gebaute Image-Tags mit Job-Label werden entfernt; gemeinsame festgelegte öffentliche Image-Caches
bleiben erhalten. Es wird kein globales Prune verwendet. Erzwungener Host-Verlust verlangt weiterhin die Wiederholung anhand
des aufbewahrten Belegs, sobald der Daemon erreichbar ist.


## Kalte Wiederherstellung aus Konfiguration plus Seed

Die Image-Vorbereitung verlangt `recovery.js`, wenn der versionierte Quellcode die
Seed-Manifestimplementierung enthält, aktiviert `recoveryAcceptance` und extrahiert
das tatsächliche Wizard-Konfigurationsexport-Modellbundle aus dem frisch gebauten Wizard-
Image. Der Exporter ist eine ausdrückliche private Dateieingabe, geprüft anhand von SHA-256 und der
festgelegten Wizard-Quellcodeversion. Seine ZIP verwendet dasselbe Modell und denselben Generator wie die Aktion **Sichern**;
sie enthält ausschließlich Konfiguration.

Der Adapter verzeichnet synthetische GitLab-Benutzer, Repository-Stand, ein Issue, eine verschlüsselte
CI-Variable und einen bestehenden Registry-Digest. Er erstellt außerdem einen separaten Quell-
branch und Entwurfs-MR mit Diskussion und Antwort; der Standardbranch bleibt unverändert
und sein kleiner Test-Commit überspringt CI. Ohne lokales ACME erstellt er ein
synthetisches TLS-Zertifikat und Konto-/Erneuerungsstruktur; mit dieser Phase verwendet er ein
echtes von der Testumgebung ausgestelltes Zertifikat. Er lädt gespeicherte Haupt-/Projektkonfiguration
über die authentifizierte API und prüft im ursprünglichen Daemon, dass das Wizard-Modell
ausschließlich die Konfiguration exportiert.

Der ursprüngliche Kandidat sendet genau eine authentifizierte Anfrage für ein koordiniertes
Backup. In der Phase `recovery-seed-observer-disconnect` wird der TLS-Socket des Clients
nach den HTTP-202-Headern geschlossen. Danach liest die Phase das dauerhaft gespeicherte
Vorgangsjournal. Dieses muss zeigen, dass der Vorgang weiterläuft. Eine separate Verbindung
liest denselben Vorgang anhand seiner ID weiter, bis der Hilfscontainer fertig ist. Die
Phase `recovery-seed-pair` prüft, dass genau ein Vorgang und ein Seed entstanden sind. Sie
stellt außerdem sicher, dass die heruntergeladene ZIP-Datei, der gespeicherte Status und das
aktuelle Seed-Manifest dasselbe Backup beschreiben. Der Kandidat liest das abgeschlossene
Vorgangsjournal mit derselben Funktion, die auch die API für Statusabfragen verwendet.
Sie berechnet `elapsedMs` aus der Startzeit und dem Zeitpunkt, zu dem der Hilfscontainer
fertig wurde. Der Kandidat vergleicht die vollständige JSON-Antwort mit diesem unabhängig
gelesenen Status und prüft anschließend die Identität des Seeds und die heruntergeladenen
Bytes. Nach diesem Nachweis und der Erfassung
der Archive hält der Bericht `evidence.backupObserverDisconnectVerified` fest. Nur die
zugehörige ZIP-Datei und der abgeschlossene markierte Seed verlassen den ursprünglich
zugeordneten DinD-Daemon als Wiederherstellungseingaben. Binärübertragungen verwenden
Dateideskriptoren und Prüfsummen begrenzte Puffer. Bei einer fehlgeschlagenen Paarprüfung
nennt der Bericht den betroffenen Vorgang. Zum Beispiel bezeichnet
`recovery-seed-pair-status-projection-failed` den Vergleich mit dem Vorgangsjournal.
Bei `recovery-seed-pair-archive-digest-proof-invalid` konnte der Kandidat die Prüfsumme
der übertragenen ZIP-Datei anhand des Backup-Paars nicht bestätigen.
Private Archive haben Modus 0600 unter einem temporären Verzeichnis mit Modus 0700; sie gelangen niemals
in öffentliche CI-Artefakte oder Berichte.

Ursprünglicher Daemon, Docker-Datenvolume und zugehöriges Backup-Volume werden entfernt, bevor ein neuer zugehöriger
Daemon startet. Die Wiederherstellung verwendet ein anderes leeres Datenstammverzeichnis und lädt nur die
aus versioniertem Quellcode gebauten ausdrücklichen Images und festgelegten öffentlichen Abhängigkeiten erneut.
Sie bereitet neuen lokalen Live-Speicher über den versionierten Host-Stammverzeichnisschutz vor,
importiert die echte ZIP vor Bereitstellung und extrahiert nur den abgeschlossenen Seed
auf einen separat zugehörigen Backup-Mount. Fehlender Backup-Speicher muss laufende
Dienste unverändert lassen. Die globale Sperre für die Live-Daten verhindert gleichzeitige
Vorgänge auch bei unterschiedlichen Backup-Zielen. Der Helfer weist ein nicht leeres
Wiederherstellungsziel zurück. Für den Beschädigungstest erstellt der Kandidat einen kleinen,
eigenständigen Seed auf demselben Backup-Mount und führt die Vorprüfung für die Wiederherstellung
aus. Dann beschädigt er eine Datei in diesem Seed. Der Helfer muss ihn ablehnen, bevor er
Live-Daten schreibt. Der ursprüngliche Seed steht mit seiner zugehörigen ZIP weiter zur Verfügung.

Der temporäre Helfer stellt das ursprüngliche Paar wieder her. Der Kandidat passt die
Certbot-Erneuerungspfade an und trennt den konfigurierten Backup-Mount vor dem Start der
Dienste. Ein authentifizierter Push derselben ZIP muss ohne Controller-Neustart abschließen.
Anschließend startet der Test den Controller ausdrücklich neu und prüft Fetch und den
Zugriff auf die Dienste bei getrenntem Backup-Mount. Als Wiederherstellungseingaben dienen
ausschließlich die deklarierten Images, die ZIP und der Seed. Mit den erwarteten Zugangsdaten
und Identitäten prüft der Test die wiederhergestellten Dienste.

Die wiederhergestellte Instanz muss CA-geprüftes HTTPS mit erwartetem Host/SNI,
authentifizierten Konfigurations-Fetch, Erhalt von Konto/Zertifikat/Erneuerungspfad
und GitLab-Benutzer-/Projekt-/Repository-/Issue-/Verschlüsselungseinstellungs-/Registry-Identitätsprüfungen bestehen.
Die Testumgebung exportiert eine ausdrückliche Einstellung `WIZARD_ALIASES`. Ihr Alias muss
HTTP- und CA-geprüfte HTTPS-`308`-Weiterleitungen zum konfigurierten kanonischen Wizard liefern,
wobei kodierter Pfad, wiederholte Abfrageschlüssel und kodierte Abfragewerte exakt erhalten bleiben.
Beide Protokolle müssen die zugehörige HTTP-01-Challenge direkt bedienen, mit `404` und
ohne `Location` bei fehlender Challenge. Diese Prüfungen laufen vor **Sichern**, nach
Neurendern/Neuladen und Neustart des Eingangsproxys, erneut auf dem wiederhergestellten Host und nachdem
der wiederhergestellte Konfigurations-Push den Controller neu gestartet hat. Das synthetische
Zertifikat enthält den Alias-SAN; eine Weiterleitung allein kann einen Hostnamen-
Prüffehler nicht verbergen.
Die MR-Wiederherstellung prüft den exakten Quellbranch-Commit, MR-Identität, Titel, Beschreibung,
Zustand, Autor und Erstellungszeitstempel sowie IDs, Text, Autoren,
Zeitstempel und Auflösungskennzeichen beider Diskussionsnotizen. Der Bericht gibt nur den booleschen Wert
`mergeRequestRecoveryVerified` aus; privater Testinhalt ist kein öffentliches Artefakt.
Der wiederhergestellte Beleg veröffentlicht sechs begrenzte boolesche Werte unter `evidence.storage`:
`localLiveVerified`, `externalSeedRestored`, `backupDetached`,
`missingBackupGuardVerified`, `globalLeaseVerified` und
`invalidRestoreGuardVerified`. Ihre erforderlichen wiederhergestellten Phasen sind
`storage-global-live-lease`, `storage-refuse-nonempty-and-corrupt-restore` und
`storage-detached-backup-normal-operation`. Dies sind tatsächliche native Schranken, keine
aus der gewählten Speicherkonfiguration abgeleiteten Behauptungen.

Er wiederholt echtes Runner-/Registry-CI und dessen Fehlerschranke und führt anschließend einen weiteren echten
CI-Job aus, der den vor Harvest erfassten ursprünglichen Registry-Blob lädt und ausführt.
Beide Lebenszyklen teilen ursprüngliche Gesamtfrist und Abbruchkennzeichen. Jeder hat
einen unabhängigen Eigentums-/Checkpoint-Beleg und eine Bereinigung; ein Bereinigungsfehler lässt die
Abnahme fehlschlagen und erhält private Eingaben zur gezielten Wiederherstellung.

Ein ausschließlich synthetisches TLS verwendender Durchlauf meldet bewusst `acmeRenewalVerified: false`:
Wiederhergestellte Erneuerungsdateien sind kein Nachweis einer Certbot-/ACME-Erneuerung. Das lokale ACME-
Szenario unten muss ebenfalls erfolgreich sein, um tatsächliche Erneuerung/Bereitstellung nachzuweisen.
Die Offline-Adaptertests enthalten tatsächliches kurzlebiges HTTPS mit einer vertrauenswürdigen CA,
Ablehnung falscher Hosts und fremder CAs, Lebenszyklusreihenfolge, Abbruch, Stream-
Grenzen und Behandlung fehlgeschlagener Bereinigung. Sie belegen keinen erfolgreichen kalten Durchlauf.


Der kalte Basistest verwendet sein ausdrücklich aus Quellcode gebautes lokales Wizard-Image.
Die Erfassung erhält bestehende `WIZARD_IMAGE`-, GitLab-/Runner-Versions- und Host-
Bindungszuweisungen, statt diese Entscheidungen durch Teststandardwerte zu ersetzen.
Ohne das ausdrückliche Szenario `privateWizardRecovery` scheitert eine wiederhergestellte private Wizard-
Registry-Festlegung mit `wizard-pin-recovery-artifact-not-declared`; sie wird niemals
still auf das lokale Test-Image geändert.

Im vollständigen geführten Szenario verwendet die private Image-Wiederherstellung
den exakten vorgebauten Wizard-Kandidaten aus der privaten Registry des eigenen
gemeinsamen Projekts. Sie prüft kanonische Bindung, Registry-Digest, Image-ID und
Quelllabel. Es wird weder ein zusätzlicher Build noch eine erfolgreiche Pipeline
behauptet. Der wiederhergestellte Daemon lässt das Wizard-Archiv weg und lehnt jede
andere Archivrolle mit derselben ID ab. Die nicht geführte Fixture behält ihren
bestehenden eigenen CI-Branch und die Markerschicht. Die tatsächlich exportierte
Konfiguration legt den Registry-Digest fest.


Der neue Daemon darf vor dem Start weder dessen Digest-Referenz noch dessen private Image-ID
besitzen. Nach der Seed-Wiederherstellung beschafft der Starthelfer aus neuem Quellcode
das exakte Image mit einem temporären projektbegrenzten `read_registry`-Deploy-Token.
Der Adapter prüft die exakte Image-ID und Quellrevision des laufenden Wizards
(oder den Marker des älteren Testfalls) und bestätigt, dass
kein aktives reserviertes Wiederherstellungs-Token verbleibt. Erst dann darf der Bericht
`privateWizardPinVerified: true` melden. Die Testumgebung liefert weder eine alte Docker-Anmeldung
noch ein privates Image-Archiv oder Ersatz-Image. Dieses Szenario erfordert tatsächlich erfolgreiche
Kandidatenausführung; Komponentenverträge sind kein Integrationsnachweis. Ein neuer Host darf nicht von einer alten Docker-Anmeldung abhängen,
und erfolgreiche Wiederherstellung eines lokalen Images allein prüft den privaten Festlegungsfall nicht.

## Lokale ACME-Ausstellung und -Erneuerung

`local-acme.js` implementiert die Phase `acmeRenewalAcceptance`, aktiviert durch die Image-
Vorbereitung, wenn vollständiger Adapter, Vertrauensdateien und Host-Skripte vorhanden sind.
Ein unvollständiger Vertrag scheitert vor der Plattformerstellung.
`prepare-acme-images.js` bereitet ausschließlich die drei exakten öffentlichen Image-Festlegungen vor,
die dieses Modul deklariert; sein Rückgabewert ist das erforderliche `spec.acmeImages`. Das festgelegte
Certbot-Archiv hat eine ausdrückliche Image-ID und SHA-256. Das versionierte öffentliche Pebble-
TLS-Vertrauenszertifikat besitzt separate Herkunfts-/Hash-Dokumentation in
`acme-fixture/README.md`; es wird niemals in einem allgemeinen Truststore installiert.

Zertifizierungsstelle und DNS-Server verwenden 192 MiB bzw. 64 MiB auf einer unabhängig zugehörigen
internen Docker-Bridge ohne veröffentlichten Port. Sie überstehen die Löschung des ursprünglichen Plattform-
Daemons. Jeder verwendet bestehendes Eigentumsjournal und geschützte Bereinigung
mit höchstens einem Container/Netzwerk/Volume je Eigentümer. Ein kurzer Initialisierer läuft
ohne Netzwerk und überschreibt im Image deklarierte Volumes mit tmpfs. Jeder Eigentümer
erbt absolute Frist und Abbruch des ursprünglichen Kandidaten. Ein Szenario
`acmeRenewalAcceptance: true` ohne GitLab-Upgrade hat ein gemeinsames
Lebenszyklusbudget von 1.500 Sekunden einschließlich beider Plattformhosts und
dieser Testeigentümer. GitLab-Upgrades verwenden das sechzigminütige Budget oder
fünfundsiebzig Minuten, wenn geführte Vorschauen ebenfalls aktiviert sind.
Die zusätzliche öffentliche Release-Upgrade-Testumgebung wählt für dieses kombinierte
Szenario 360 Minuten.
Normale Smoke-Tests behalten 1.200 Sekunden. Weder eine neue Phase noch ein
Hostwechsel setzt die Frist zurück oder verlängert sie automatisch.
Äußere Skript- und CI-Job-Limits müssen darüber hinaus Reserve für Vorbereitung, Veröffentlichung
und unabhängige Bereinigung erhalten. Bereinigung nach erzwungenem Beenden
muss schwere Plattformeigentümer vor diesen Testeigentümern entfernen.

Die DNS-Testumgebung lässt Testdomains auf die private Bridge-
Adresse jedes zugehörigen Daemons zeigen. Pebble validiert echte HTTP-01-Anfragen gegen NGINX-Port 80; die Wiederverwendung von Autorisierungen
ist deaktiviert und Validierung wird niemals umgangen. Ein echtes Zertifikat/Konto wird
vor Konfigurations-Backup und kaltem Harvest erstellt. Nach dem Hostwechsel werden
derselbe Kontoschlüssel und dasselbe Zertifikat geprüft; ein ungültiges DNS-Ziel muss die
Erneuerung scheitern lassen, anschließend muss das korrekte neue Ziel tatsächliche Erneuerung erlauben und
eine andere Zertifikatsseriennummer erzeugen. Die Erstausstellung umfasst Wizard-, Sync- und
konfigurierte Aliasnamen, sodass Pebble auch die HTTP-01-Route des Alias validiert. Nach
Erneuerung müssen Wizard und Alias beide die neue Seriennummer ausliefern; der Alias muss weiterhin
die exakten HTTP-/HTTPS-Weiterleitungs- und direkten Challenge-Prüfungen bestehen, bevor die Erneuerungs-
abnahme verzeichnet wird. Geprüftes HTTPS verwendet die unabhängig erzeugte
Ausstellungswurzel, geladen über den authentifizierten Teststeuerungskanal.

Die Prüfung des Kandidaten-Images lädt den ACME-Adapter aus dem gepackten
Controller. Dabei ist das Netzwerk deaktiviert und kein Docker-Socket eingebunden.
Der Adapter lädt NestJS aus `/system/node_modules` und den Zertifikatsdienst
des Hosts aus `/system/dist`. Bei der Plattformprüfung ruft derselbe Adapter
den Dienst mit den Speichereinstellungen des ursprünglichen und des
wiederhergestellten Hosts auf. Der Dienst hält die Erneuerungssperre, während
der festgelegte Certbot-Client die HTTP-01-Challenge löst. Nach dem Deploy-Hook
installiert der Dienst Zertifikat und privaten Schlüssel, prüft die Konfiguration
des laufenden NGINX und lädt sie neu. Beide Hosts verwenden den privaten
Docker-Socket, das Kontoverzeichnis und den Webroot der Testplattform.

Offline-Verträge prüfen Parameter/Vertrauen, kleine Ressourcengrenzen, Eigentümerschaft, Bereinigung,
negative Validierungsschranken und echtes HTTPS-Vertrauen/SNI. Sie belegen keine erfolgreiche
ACME-Wiederherstellung. `acmeRenewalVerified` kann erst wahr werden, wenn alle tatsächlichen Phasen für wiederhergestelltes
Konto, Erneuerung, Bereitstellung und CA-geprüftes HTTPS erfolgreich sind. Die Bereinigung entfernt schwere Plattformeigentümer vor kleinen Clients und der Zertifizierungsstelle,
die gemeinsame Testressourcen besitzt.

Konfigurationsvergleiche dekodieren literale Shell-Zuweisungen, ohne sie auszuführen.
Zitierte und unzitierte Exporte werden nach exakten Werten verglichen; Teilzeichenfolgen,
doppelte Zuweisungen, Shell-Erweiterung und Shell-Befehle können eine
Prüfbedingung nicht erfüllen. Nur ausdrückliche quellcodeeigene Fehlercodes überstehen wiederholte Bereinigung.


## GitLab-Nachfolger-Migrationsabnahme

Das versionierte Sicherheitsrelease-Profil ergänzt `supportImages.previousGitlab`,
`supportImages.previousRunner` und `supportImages.previousHelper` als ausdrückliche
Archiveingaben. `images.gitlab`, `images.runner` und `supportImages.helper`
identifizieren den gepatchten Nachfolger. Die isolierten Ausgangs- und Kaltwiederherstellungsphasen
starten bewusst die vorherigen festgelegten GitLab-, Runner- und Helfer-Images.
Unabhängige `:target`-Aliasse halten die neuen Images vor, ohne sie anstelle der
Ausgangsversion einzusetzen. Alle Archive werden über unveränderliche öffentliche Referenzen geladen,
geprüft und importiert, bevor der interne Daemon erstellt wird. Weder Production-Daten
noch Netzwerk, Socket oder Zugangsdaten sind Eingaben für die Kandidatenplattform.

Nach erfolgreichen bestehenden Runner-, Registry-, Kaltwiederherstellungs- und ACME-Szenarien
erstellt `gitlab-upgrade.js` zusätzliche synthetische Benutzer-/Projekt-/Issue-,
Merge-Request-/Diskussions- und verschlüsselte Variablenidentitäten vor dem Upgrade.
Die Erfassung auf dem ursprünglichen Host und vor der Migration verwendet jeweils einen
eigenen verschlüsselten Variablenschlüssel pro Kandidatenbesitzer; der erwartete Schlüssel
bleibt im privaten Identitätsmaßstab. Der erste Nachweis wird nie überschrieben.
Die ursprünglichen Identitäten werden nach der Wiederherstellung auf dem frischen Host
geprüft, die vor der Migration erfassten Identitäten nach Migration und Rollback.
Es ruft dieselbe Repository-Upgrade-Engine wie Production auf und verwendet ausschließlich archivgeprüfte Aliasse
innerhalb des privaten Daemons. Die Production-CLI akzeptiert diese Aliasse nicht.
Es erstellt einen Checkpoint der sauber gestoppten alten Datenbank, migriert den echten Zustand auf die
gepatchte Version und prüft diese Identitäten. Ein neuer Runner-Job lädt einen vor dem Upgrade veröffentlichten
Image-Blob und führt ihn aus. Abschließend stellt es den exakten kalten
Checkpoint und das alte Image wieder her und wiederholt die Identitätsprüfungen.

Der vollständige Plattformtest lädt vier unterschiedliche Dateien à 576 MiB in die
Generic Package Registry des wiederhergestellten Projekts hoch. Vor dem Schreiben
der Testdaten prüft er mindestens 16 GiB freien Platz auf jedem tatsächlich genutzten
Dateisystem für die GitLab-Daten und den Controller-Zustand. Die Dateien werden
einzeln gestreamt. Der Test vergleicht Größe und SHA-256 jeder Datei vor der Migration,
nach der Wiederaufnahme infolge des unterbrochenen Kopiervorgangs, nach der Migration
und nach dem physischen Rollback.

Jeder Übertragungsclient erhält 96 MiB Arbeitsspeicher und eine halbe CPU. Bei
einem Fehler gibt der Testschritt an, ob der Upload oder Download betroffen war,
unterscheidet einen fehlgeschlagenen Start von einem unbestätigten Ausgang und
bewahrt einen bestätigten Exitcode. Scheitert auch der Widerruf des temporären
Tokens, vermerkt derselbe Schritt die unbestätigte Bereinigung. Prüfen Sie die
Ursache von Exitcode 137 anhand der Container- oder Kernelmeldungen.

Der Test unterbricht den nativen Kopiervorgang bei gestoppten Diensten nach drei
Sekunden mit einer Begrenzung auf 8 MiB/s. Er prüft, dass die Operation ihre Sperren
behält, für die unvollständige Kopie kein Checkpoint veröffentlicht wurde und der
native Abbruch die vorherige Generation mit ihren Daten wieder in Betrieb nimmt.
Die vollständige native Kopie läuft mit höchstens 64 MiB/s und bis zu fünfzehn
Minuten für den Datentransfer. Wenn die öffentliche CLI ihre eigene Datenbankmigration
ausführt, verwendet die Prüfung bei 64 MiB/s einen separat benannten kalten
Checkpoint, während die Dienste bereits gestoppt sind. Die öffentliche CLI erstellt
und verwendet ihren eigenen Migrations-Checkpoint. Der Beleg enthält zusätzlich
`gitlab-upgrade-representative-data`, `gitlab-upgrade-representative-interrupted-checkpoint`
und fest begrenzte Felder unter `evidence.gitlabUpgrade.representative` für die
Anzahl der Dateien, die Bytezahl, den gemeinsamen SHA-256-Wert, die gemessene
Kopiermenge und -dauer sowie die Prüfung von Zeitlimit und Wiederaufnahme.

Der Beleg des wiederhergestellten Kandidaten enthält die drei erforderlichen Phasen
`gitlab-upgrade-migrated-data`, `gitlab-upgrade-registry-ci` und
`gitlab-upgrade-restored-checkpoint` sowie begrenzte Image-Identitäten und Abschlusskennzeichen unter `evidence.gitlabUpgrade`.
Auch seine abschließende Bereinigung muss erfolgreich sein.
Der äußere Beleg kopiert den begrenzten Migrationsnachweis; die detaillierten Migrations-
phasen gehören zum Beleg des wiederhergestellten Kandidaten. Weder rohe private Checkpoints
noch Konfiguration, Zugangsdaten oder Datenbankprotokolle werden jemals öffentliche CI-Artefakte.

Das Nachfolgerszenario verwendet nur dann ein festes Gesamt-Kandidatenbudget von
360 Minuten, wenn sowohl `guidedPreviewAcceptance === true` als auch
`gitlabUpgradeAcceptance === true` gelten und eine vorbereitete `publicUpgrade`-
Testumgebung vorhanden ist. Das kombinierte Szenario ohne diese Testumgebung behält
75 Minuten. Beide umfassen native gemeinsame System-Einrichtung und Beta-Deploy/Stop
mit expliziter Vertragsprüfergrenze, Kaltwiederherstellung und beide GitLab-Versionsübergänge. Die öffentliche Release-
Testumgebung führt zusätzlich den echten öffentlichen CLI-Plan und dessen Anwendung,
eine neue passende kalte Seed-/Konfigurationssicherung, unterbrochene Offline-Image-
Wiederherstellung und einen separaten Controller-Neustart mit dauerhaften
Wiederherstellungsselektoren aus. Dies sind feste Obergrenzen, keine Laufzeitgarantien.
Ein Upgrade ohne geführte Vorschauen
behält sein Budget von 60 Minuten. Ursprünglicher und wiederhergestellter Kandidat,
ACME-Stelle und alle weiteren Ressourceneigentümer teilen die ursprüngliche absolute
Frist; weder eine Phase noch ein Hostwechsel setzt sie zurück, und eine
Zeitüberschreitung verlängert sie nicht automatisch. Native Upgrade- und
Rollback-Bereitschaft erlauben jeweils 900 Sekunden. In der vollständigen Abnahme
nutzt der Docker-Client die verbleibende gemeinsame Frist; kleinere Szenarien
behalten das Aufruflimit von 1.200 Sekunden. Bereitschaft
verlangt weiterhin abgeschlossene Hintergrundmigrationen; ein erfolgreicher Migrationsbatch allein
erfüllt diese Bedingung nicht. Das Szenario verwendet die bestehende serialisierte Ressourcen-
gruppe und Grenze des privaten Daemons von 12 GiB und vier CPUs; prüfen Sie vor
dem Start die tatsächliche Host-Reserve. Der Plattformjob erlaubt ein 390-minütiges
Skript und eine separate zehnminütige Bereinigung innerhalb eines 405-minütigen
Job-Limits und lässt Zeit für Vorbereitung, Veröffentlichung und Artefakt-
sammlung. Normale Smoke- und reine ACME-Lebenszyklusbudgets bleiben unverändert. Ein
erfolgreicher nachgebildeter Adaptervertrag ist keine erfolgreiche echte Migration; verwenden Sie die
vollständige Plattform-CI-Schranke für diesen Nachweis. Abgeschlossene Unterprozesse mit Fehlerstatus sowie bestätigte
endgültige Container- oder Identitätsfehler führen zum sofortigen Abbruch. Vorübergehende
Startzustände dürfen innerhalb der bestehenden Vorgangsfristen abgefragt werden. Berichte
unterscheiden Prozessfehler, Zeitüberschreitungen einzelner Vorgänge und eine erschöpfte
Gesamtfrist für Kandidat oder Bereinigung. Ein Client, der nach einer Zeitüberschreitung
mit Status null endet, beweist keinen erfolgreichen Abschluss seines entfernten Vorgangs.

## Abnahme des öffentlichen Release-Upgrades über die CLI

`public-upgrade.js` erweitert denselben wiederhergestellten Kandidaten nach der
GitLab-Migration und vor dem bestehenden kalten Datenbank-Rollback. Die Vorbereitung
wählt das ausdrücklich vorherige öffentliche Release aus dem Upgrade-Graphen,
prüft öffentliche Manifest-/Konfigurations-Digests getrennt von erfassten
Daemon-IDs und Quell-/Job-Labels und hält einen sauberen
Ziel-Checkout mit den Git-Objekten beider Releases und dem jeweils deklarierten Wizard-Quellbaum oder historischen Gitlink vor. Behält ein Upgrade die ausgewählten GitLab- und Runner-Images bei, wird die Datenbankmigration getrennt geprüft. Die Prüfung verwendet dieselbe wiederhergestellte Plattform.

Beim Wechsel von 2.0.1 auf 2.1.0 muss der Layout-Leser des laufenden bisherigen Controllers seinen eigenen Checkout erkennen und das neue verschachtelte Layout zurückweisen. Der Kandidat übernimmt CLI-Archiv und Beleg aus dem Job `test:npm-package` derselben Pipeline. Er prüft Quell-Commit, Wurzelbaum, Paketjob und Prüfsummen, verifiziert das installierte Archiv mit der gemeinsamen CLI-Prüfung und führt den mitgelieferten Befehl `prepare-checkout-runtime` im sauberen Ziel-Checkout aus. Container-Identitäten und Startzeiten des bisherigen Controllers und Wizards müssen während der Übergabe gleich bleiben. Die anschließenden geführten Schritte nutzen den kompilierten Code aus dem verifizierten Paket.

Bei den Übergängen von 2.1.0 auf 2.1.1 und von 2.1.1 auf 2.2.0 muss die laufende Vorgängerversion das
verschachtelte Quellpaket erkennen und dessen Infrastrukturpfade auflösen.
Der Kandidat prüft die öffentlichen Image-Labels des Vorgängers und liest
die gerouteten Metadaten von Controller und Wizard vor dem Anwenden, nach
dem paarweisen Rollback und nach dem Neustart des wiederhergestellten
Controllers. Die Routen der neuen Version müssen den aktuellen
Kandidaten-Build melden.

Der ursprüngliche v2-Kandidat führt zuerst `fresh-quickstart-prebuilt-first-access` in seinem bestehenden privaten Daemon aus, bevor die konfigurierte Plattform startet. Die Prüfung verifiziert das akzeptierte npm-Artefakt und den genauen Git-Quellbaum und ruft dann Quickstart und die CLI-Registrierung aus diesem Paket auf. Ein separat eingehängtes Dateisystem stellt leeren Speicher für die persistenten Daten bereit. Der Testcontainer bindet den Arbeitsbereich mit `bind-recursive=disabled` ein und bindet das gewählte Speichermedium separat ein. Die Speicherprüfung sieht dadurch genau einen Mount am gewählten Pfad. Die private Loopback-Registry liefert per Digest adressierte Manifeste für die vorbereiteten Controller- und Wizard-Images. Der Installer lädt beide über Docker, startet die Container und prüft ihre Image-IDs und die Versionen über die NGINX-Routen des Erstzugriffs. Mit den lokal erzeugten Zugangsdaten meldet er sich an, bestätigt den leeren Konfigurationszustand und prüft den geschützten Endpunkt für Einrichtungsvorschläge. Compose-Builds sind deaktiviert. Image-Bestand und Build-Cache werden mit dem Ausgangszustand verglichen. Vor dem Start der konfigurierten Plattform entfernt die Prüfung ihre eigenen Container, Daten und Image-Referenzen und prüft den ursprünglichen Bestand des Daemons. Der ursprüngliche Lauf speichert das Ergebnis unter `evidence.freshQuickstart`.

Bei der Installation verwendet der Bericht `fresh-quickstart-install-<operation>-failed` nur bei einem exakten Eintrag aus der Freigabeliste in der primären Fehlerkette oder bei einem dazu passenden Fehler eines freigegebenen nativen Befehls. `fresh-quickstart-install-storage-selection-failed` kennzeichnet zum Beispiel die Speicherauswahl und `fresh-quickstart-install-start-platform-failed` den Plattformstart. Andere Installationsfehler erscheinen als `fresh-quickstart-install-failed`. Bei einem Fehler im umgebenden Testablauf ohne erkannten Grund verwendet der Bericht eine bekannte Testphase und andernfalls `fresh-quickstart-native-failed`. Schlägt auch die Bereinigung fehl, behält der Bericht den primären Fehlergrund bei und setzt `fixtureCleanup` auf `unverified`. Scheitert nur die Bereinigung, lautet der Fehlergrund `fresh-quickstart-cleanup-unverified`.

Die Prüfung beginnt bei der Übergabe an den paketierten Node-Einstiegspunkt von Quickstart. Sie verwendet einen lokalen Git-Transport und eine lokale Registry. Testadapter übernehmen Ubuntu-Vorabprüfung, APT und die Installation der Firewall-Dienste. Die erste Übergabe aus der Shell, der Download der festgelegten Node-Version, APT, systemd, die Firewall-Einrichtung, öffentliche Downloads und Geräte-UUIDs erfordern eine Prüfung auf einem frischen Ubuntu-Host. Die Übergabe auf der wiederhergestellten Plattform prüft den Vorgänger und den Wechsel zum verschachtelten Checkout unabhängig davon.

Die Phase führt tatsächlich `plan`, abgelehntes unbestätigtes `apply`, erfolgreiches
bestätigtes `apply` und `status` der eingecheckten öffentlichen CLI aus. Apply
sichert unabhängige vorherige Image-Archive und erstellt eine native passende
Konfigurations-ZIP samt abgeschlossenem Seed. Dafür ist eine zusätzliche kalte
Sicherung des aktuellen Servicezustands nötig: Der frühere GitLab-Migrations-
Checkpoint enthält die alte Datenbank und kann dieses passende Paar nicht ersetzen.
Die Phase verbindet dasselbe eigene Sicherungsgerät erneut und trennt es vor der
Wiederherstellung vollständig. Sie verwendet den vorherigen Registry-CI-Job weiter; schreibgeschützte
Identitäts-, Registry-Tag-, Datenstichproben- und Runner-Prüfungen erzeugen keine
weiteren Jobs oder Repository-Commits.
Die Identitätsprüfungen verwenden die privaten API-Zugangsdaten der Testumgebung
während ihrer Gültigkeit weiter, einschließlich der letzten Prüfung der wiederhergestellten
Konfiguration, und widerrufen sie danach über die bestehende authentifizierte API.
Die unabhängige breite Testreferenz vergleicht mit begrenzten REST-Lesezugriffen die
ersten zehn IDs jeder erfassten Datensatzart sowie Projekt-HEADs vor dem Austausch,
nach dem Upgrade, nach der Offline-Wiederherstellung und nach dem Neustart.
Sie verlangt Administratorsichtbarkeit, vollständige begrenzte Paginierung und
höchstens 40 Testprojekte; unvollständige Bestandslisten werden abgewiesen.
Dies vermeidet wiederholte Rails-Starts für Zugangsdaten und doppelte Stichproben.
Die separaten Rails-Stichproben der Produktions-CLI und alle detaillierten
Identitätsprüfungen bleiben unverändert.

Vor `recover` werden beide vorherigen Image-IDs entfernt und der Transport über
ihre ursprünglichen Digests abgeschaltet. Ein einmaliger Compose-Fehler
unterbricht den ersten nativen Rollback, nachdem dessen kritischer Journal- und
Lease-Zustand gesichert wurde. Status muss diesen Checkpoint anzeigen. Die nächste
Wiederherstellung muss ihn übernehmen, geprüfte Archive laden und dauerhafte
Wiederherstellungsaliase wählen. Ein Neustart des vorherigen Controllers in einem
separaten Prozess muss diese Auswahl erhalten und Status- sowie Datenprüfungen
bestehen. Vor dem anschließenden bestehenden Datenbank-Rollback werden die genaue
ursprüngliche Testkonfiguration und die Release-Profile wiederhergestellt.
Der abschließende normale Controller startet nach vollständiger physischer Trennung
des Sicherungsgeräts und besteht authentifiziertes Fetch. Fehlgeschlagene Schritte
veröffentlichen keinen Upgrade-Erfolg.

Bei unerwarteten Fehlern der öffentlichen Upgrade-Planung bleibt ein endlicher, im Quellcode festgelegter Schrittcode bis in die Helferdiagnose und den Kandidatenbericht erhalten. Das gilt auch für Einstellungen, Sperrerwerb und Prüfungen, bevor das Planverzeichnis existiert. Bekannte Richtlinien- und native Fehlerkategorien behalten ihre bisherigen Diagnosen. Der Schrittkontext erhält die ursprüngliche Ausnahme und serialisiert niemals ihre Meldung, Argumente, Ausgaben oder privaten Pfade. Ein früher Fehler erzeugt kein Journal in einem ungeprüften Verzeichnis; spätere Fehler behalten den bisherigen fehlgeschlagenen Vorprüfungszustand. Die bestehenden Offline-Fixtures prüfen beide Grenzen ohne zusätzliches Plattformszenario. Bekannte Speicher-Ablehnungsmeldungen werden auf einen festgelegten endlichen Code reduziert, bevor ein allgemeiner Planfehler den inneren Fehler verdecken kann; beliebige Ausgaben werden verworfen.

Ein auf 512 MiB und eine CPU begrenzter Helfer verwendet das deklarierte Kandidaten-Image und dessen festgelegte Node-Laufzeit. Sein dünner Node-Einstieg ruft den Production-Dienst für öffentliche Upgrades auf; nur Veröffentlichungstransport und Fakten zum verwerfbaren Host verwenden Fixture-Provider. Docker-/Compose-Transporte sind dünne Node-Adapter mit einem ausschließlich für Tests vorgesehenen Nest-Modul. Speicherstarter, Validierungscontainer und innere Speicherhelfer erben diese Adapter nur, wenn Image, Befehl und Eigentümereingaben mit der deklarierten Fixture übereinstimmen. Native Speicherprüfungen, Daten-Mounts und gespeicherte Konfiguration bleiben unverändert. Die Vorbereitung kopiert Node-Binärdatei, kompilierte Anwendung, Docker-/Compose-Binärdateien, musl-Loader und deklarierte C++-/GCC-Bibliotheken des exakten Kandidaten mit nativen Dateisystem-APIs. Die kopierte Fixture-Laufzeit enthält das vollständige `dist/`, die Abhängigkeiten und paketierten Ressourcen einschließlich der kompilierten nativen Kindeinstiegspunkte sowie die exakte Datei `infrastructure/gitlab/security-release.json`. Schreibgeschützte Mounts stellen diese Laufzeit unter einem ausdrücklichen Pfad im Helfer und historischen Controller bereit; eine Node-Installation im alten Image wird nicht vorausgesetzt. Die bestehenden Laufzeitproben laden den kopierten Interpreter und den vollständigen Host-Einstieg für öffentliche Upgrades in beiden Images vor dem Controller-Austausch. Der bestehende lokale Vertrag führt eine an einen anderen Pfad kopierte Laufzeit über den echten Quellcode-Launcher aus. Eine unerwartete Node-Bibliotheksabhängigkeit des Kandidaten lässt die Vorbereitung fehlschlagen. Offline-Tests decken Transportverhalten ab; erfolgreiche Laufzeitproben und die vollständige Kandidatenschranke bleiben erforderlich, um die Vollständigkeit dieser Laufzeit in jenen Images zu belegen. Seine Mounts gehören nur zum privaten Daemon. Versionierte Testadapter bilden Ubuntu/systemd und die Host-Mountansicht sowie öffentliche Metadaten des noch unveröffentlichten Ziels und den exakten Digest-zu-Image-Transport nach. Ziel-Konfigurations-Digests stammen aus gehashten Konfigurationsblobs der bereits gespeicherten Image-Archive. Echte öffentliche Autoritätsprüfung, Quellprüfungen, Sicherung, Updater, Leases, Journale und Wiederherstellung laufen unverändert. Die Abbildung vorheriger Digests bleibt bei Archivwiederherstellung deaktiviert. Synthetische künftige Veröffentlichungseingaben werden nie als Release-Nachweis exportiert. Diese Fixture belegt weder echte systemd-Zeitplanung noch einen künftigen öffentlichen Upload; Host- und Veröffentlichungsprüfungen bleiben verpflichtend. Offline-Verträge prüfen Adaptergrenzen; nur die vollständige native Kandidatenstufe liefert Upgrade-Abnahmenachweise.

## Geführte Vorschau-Abnahme nach dem Deployment

Das [Betreiber-Vorprüfungswerkzeug](GUIDED_PREVIEW_ACCEPTANCE.md) prüft explizite
private System-Beta-Einstellungen gegen einen ausgewählten lokalen Controller.
Es liest nur und lehnt `--apply` ab. Die wegwerfbare Fixture-Auswahl läuft niemals
auf einer Benutzerinstallation. Ein erfolgreicher Plan belegt keine native Abnahme.

### Abdeckung des ursprünglichen und wiederhergestellten Hosts

Der ursprüngliche Host prüft idempotente Runner-Registrierung, eine neue Registry-Build/Push/Pull/Run-Pipeline und eine absichtlich fehlschlagende Pipeline, deren Auslieferungsjob übersprungen bleiben muss. Der wiederhergestellte Host behält native GitLab-Bereitschafts- und Runner-Prüfung bei, vergleicht gespeicherte Runner-Datenbank-ID, Fingerabdruck des Authentifizierungstokens und unveränderliche Image-ID und führt die ursprüngliche Registry-Blob-Pipeline aus. Bei einer Wiederherstellung auf einem frischen Host werden die Manager-Verzeichnisse neu erzeugt; die gültige System-ID des neuen Managers darf von der des ursprünglichen Hosts abweichen. Seine Identität muss bei Konfigurations-Push und Neustart auf dem wiederhergestellten Host sowie bei späteren Upgrades auf demselben Host erhalten bleiben. Der bestehende Registry-Job muss auf diesem aktuellen Manager laufen. Der wiederhergestellte Host wiederholt nicht die allgemeine Projekterstellung und Fehlerpipeline des ursprünglichen Hosts. Dessen erfolgreiche Pipeline-Identität bleibt der Sicherungsmaßstab; der wiederhergestellte Blob-Job zeichnet seine eigenen tatsächlichen Pipeline- und Job-IDs auf.

Beide eigenen Hosts setzen nach dem Erzeugen des Managers die Pull-Regeln für die vorbereiteten Images. Das geführte HTTPS-Szenario richtet außerdem den Job-Mount und die Umgebungsvariablen für seine öffentliche Test-CA erneut ein. Diese verwerfbaren Testadapter lassen die Runner-Vorgaben installierter Systeme unverändert. Migration und Rollback übergeben ihr unabhängig verifiziertes Runner-Image an dieselbe Registry-Prüfung; Runner-ID, Zugang und Manager-Identität auf demselben Host werden weiterhin streng geprüft. Bei fehlgeschlagenen Registry-Jobs werden begrenzte Pipeline-/Job-Metadaten und feste Diagnosecodes gespeichert; unbearbeitete Job-Protokolle und Zugangsdaten werden nicht in Abnahmebelege geschrieben.

Die bestehenden Registry-Prüfungen `restored`, `upgraded` und `rollback` schreiben jeweils
eine unterschiedliche feste Phasenmarkierung in ihre CI-Datei. Jede Prüfung erzeugt
dadurch einen echten Commit, auch wenn ein Datenbank-Rollback eine frühere CI-Datei
wiederherstellt. Die drei Prüfungen behalten ihre bestehenden Phasen, Jobs,
Pipelineautorisierung und Zeitlimits; der ursprüngliche Build-Tag und der Maßstab
der erfolgreichen Pipeline bleiben unverändert.

Kalte Wiederherstellung, GitLab-Migration, gepaartes öffentliches Upgrade und Rollback behalten getrennte Zustandsübergangsprüfungen. Unit- und Komponentenverträge decken Ablehnungs- und Bereinigungspfade ab; sie ersetzen weder native Wiederherstellung noch Registry-Authentifizierung oder tatsächliche Migrationsjobs.
