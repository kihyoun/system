# Bereinigung und CI-Kapazität

Verwenden Sie `system-bootstrapper cleanup` , um entbehrliche CI-Ressourcen eines
GitLab-Projekts zu erfassen. Führen Sie den Befehl aus einem geprüften Checkout auf einem
Host mit der nativen CLI, der Docker-CLI und Buildx aus. Wählen Sie den Docker-Daemon, auf
dem die Ressourcen des Runners liegen. Geben Sie außerhalb von CI Ihren GitLab-Server und
die numerische Projekt-ID an.

```bash
export SYSTEM_CLEANUP_GITLAB_URL=https://gitlab.example.org
export SYSTEM_CLEANUP_PROJECT_ID=123
system-bootstrapper cleanup --scope containers,images,networks,volumes --dry-run
system-bootstrapper cleanup --scope build-cache,runner-cache --retention-hours 48 --json
system-bootstrapper cleanup --scope files,build-cache --retention-hours 48 --apply
```

Standardmäßig erstellt der Befehl eine Bestandsaufnahme. Der Bericht zeigt für jede erkannte
Ressource, ob sie entfernt werden darf. Beim Anwenden prüft der Befehl zuerst die ausgewählten Bereiche. Sobald eine Ressource entfernt werden darf, belegt er auf dem ausgewählten Docker-Daemon eine Projektsperre und prüft die Identität und Abhängigkeiten unmittelbar vor
dem Löschen erneut. Nach der Containerbereinigung erfasst er die zuvor verbundenen
Ressourcen erneut. Ein Probelauf meldet die Abhängigkeiten zum Zeitpunkt der Prüfung.

Das temporäre Verzeichnis jedes Jobs unter `.system-ci-scratch/` im Checkout speichert die
Zuordnung zur GitLab-Instanz, zum Projekt, zum Job und zur Verzeichnisidentität.
Einhängepunkte und nicht eindeutig zugeordnete Ressourcen sind geschützt. Ein Job kann beim
Abschluss seine eigenen entbehrlichen Ressourcen entfernen. Für verwaiste Ressourcen muss
feststehen, dass der zugehörige Job beendet und die Aufbewahrungsfrist abgelaufen ist.
Standardmäßig beträgt sie 24 Stunden. Ändern Sie sie mit `SYSTEM_CLEANUP_RETENTION_HOURS`
oder `--retention-hours` . Für Diagnoseartefakte fehlgeschlagener Jobs und Release-Nachweise
gelten eigene Fristen. Siehe
[Aufbewahrung betrieblicher GitLab-Artefakte](../RELEASES.md#gitlab-operational-artifact-retention)
.

Die geschätzte Bytezahl umfasst Ressourcen mit bekannter Größe. Der Bericht zählt auch
Ressourcen ohne Schätzung. Nach einem Löschversuch misst er nach Möglichkeit die Veränderung
des freien Speicherplatzes im Arbeitsverzeichnis sowie auf dem Speicher für Docker-Volumes
und Docker-Snapshots. Die CI misst den freien Docker-Speicher erneut, nachdem sie das temporäre Verzeichnis des Jobs entfernt hat. Eine Änderung wird nur ausgewiesen, wenn für dasselbe Dateisystem Messwerte vor und nach der Bereinigung vorliegen. Andere Vorgänge können den freien Platz auf einem gemeinsam genutzten
Dateisystem gleichzeitig verändern. Die drei Messungen können dasselbe Gerät betreffen und
dürfen nicht addiert werden. Ist der Ausgang eines Löschversuchs ungewiss, nennt der Bericht
die Ressource und der Befehl endet mit einem Fehlerstatus.

Die Sperre auf dem Daemon besteht aus einem Container ohne Netzwerkzugriff, der nie
gestartet wird. Sein Name ist für die GitLab-Instanz und das Projekt eindeutig.
Konkurrierende Clients warten auf den aktuellen Inhaber. Bei der Wiederaufnahme wird im
selben Kernel und PID-Namensraum die Startidentität des Prozesses geprüft. Über
Namensraumgrenzen hinweg wird geprüft, ob der ursprüngliche GitLab-Executor-Container
verschwunden und sein Job beendet ist. Bei ungeklärter Inhaberschaft bleibt die Sperre
bestehen. Prüfen Sie den Job des Inhabers und den Zustand des Daemons, bevor Sie eingreifen.

Docker kann die Sperre noch anlegen, nachdem das Zeitlimit des Clients abgelaufen ist. Die Bereinigung wartet dann auf die Eigentümerkennung der ursprünglichen Anfrage. Endet die Bereinigung mit einem unbestätigten Ergebnis, prüfen Sie den endgültigen Jobstatus und den Executor. Sobald der Job beendet und sein Executor verschwunden ist, kann ein neuer Versuch des fehlgeschlagenen Jobs die verwaiste Sperre nach den üblichen Eigentumsprüfungen übernehmen.

## Ressourcen auswählen

| Bereich | Prüfungen vor dem Löschen |
| --- | --- |
| `containers`, `images` | Bekannter Erzeuger und generierter Name, Kennzeichnungen für GitLab-Instanz und Job, unveränderliche Identität, Schutzkennzeichnungen, Image-Aliase, Mounts und Abhängigkeiten. |
| `networks`, `volumes` | Genaue Identität und Rolle des Kandidaten, erwarteter nativer Treiber und dessen Konfiguration. Es dürfen keine Endpunkte, Verbindungen oder Bindungen an produktiven Speicher mehr bestehen. Externe Seed-Datenträger und Service-Volumes bleiben unberührt. |
| `build-cache` | Genau zugeordneter BuildKit-Prozess und Cache-Volume des Jobs, zugelassenes Worker-Image, Richtlinie, begrenzte Mounts, nachweislich inaktiver Cache und keine Verbindungen zu fremden Containern. |
| `runner-cache` | Kennzeichnungen des GitLab-Runner-Volumes, Cache-Ziel, Projekt, ursprünglicher Job und Runner-Manager. Der Runner muss pausiert sein oder eine Offline- beziehungsweise veraltete Manager-Generation muss ausdrücklich identifiziert sein. Jobs und Docker-Verbindungen des Runners werden erneut geprüft. |
| `files` | Private Kennzeichnung des temporären Job-Verzeichnisses und Identität des Dateisystems. Bereinigungsberichte, veröffentlichte Artefakte, Backups und Wiederherstellungspunkte liegen getrennt davon. |
| `artifacts`, `registry` | Unabhängig bestätigte Identität des aktuellen und des nächsten Releases, Zustand von Job und Pipeline, Veröffentlichungsabhängigkeiten, aufbewahrte Wiederherstellungsreferenzen sowie die eindeutige Zuordnung des Artefakts oder Tags zum Quellprojekt. |

Wenn Sie einen Runner-Cache ausdrücklich außer Betrieb nehmen, prüfen Sie zuerst den
stillgelegten Manager und setzen Sie `SYSTEM_CLEANUP_RETIRED_RUNNER_CACHES` auf eine
kommagetrennte Liste von Einträgen der Form
`runner-id:manager-system-id:exact-cache-volume-name` . Alte oder nicht eindeutig
zuordenbare Volumes werden als aufbewahrt angezeigt. Richten Sie die nötigen
GitLab-Leserechte ein, damit die CLI den Zustand von Jobs und Runnern prüfen kann. Siehe
[GitLab-Zugriff für die Bereinigung](../RELEASES.md#gitlab-cleanup-access) .

## Geschützte Aufbewahrung

Führen Sie die vollständige Vorschau im geprüften Checkout des Quellprojekts aus.

```bash
system-bootstrapper cleanup --scope artifacts,registry --dry-run --require-complete-remote --json
```

Die Vorschau erfordert bestätigte Bestandsaufnahmen für beide Bereiche und ein
Projektzugriffstoken mit der Rolle Maintainer und dem Geltungsbereich `api`.
Kann der Befehl einen Bereich oder die Aufbewahrungsabhängigkeiten nicht
bestätigen, endet er mit einem Fehlerstatus. Der geschützte CI-Job führt diese
Vorschau vor dem Anwenden aus und bewahrt beide Berichte getrennt auf. Vor dem
Löschen prüft der Job beide Bestandsaufnahmen erneut. Die
[Einrichtung der geschützten Wartung](../RELEASES.md#protected-maintenance-setup)
beschreibt die Konfiguration der privaten Eingaben.

## CI-Lebenszyklus

Der vertrauenswürdige Job installiert zuerst die Projekt-CLI und die nativen Werkzeuge. Vor
aufwendigen Schritten bereinigt er Ressourcen, prüft die Kapazität und richtet ein privates
temporäres Verzeichnis ein. Ein erfolgreiches Skript muss die abschließende Bereinigung
vollständig ausführen. Das separate GitLab-Nachbereitungsskript schließt fehlgeschlagene
oder abgebrochene Jobs ab. Fällt der Runner vorher aus, stützt sich der nächste
Bereinigungslauf auf die dauerhaft gespeicherten Ressourcen- und Job-Identitäten. Ob GitLab
frühere Jobs abfragen kann, hängt von den Berechtigungen des Job-Tokens ab.

Der Kapazitätsbericht liest `MemAvailable` auf dem Job-Host und auf dem Host des
Docker-Daemons. Er misst den freien Platz im Dateisystem des Arbeitsverzeichnisses. Eine
kleine Docker-Prüfung ohne Netzwerkzugriff misst ein reserviertes, leeres lokales Volume des
Projekts sowie das Dateisystem der Container-Snapshots. Fehlt eine Pflichtmessung, startet
die Phase nicht. Die Standardwerte geben die verfügbare Kapazität in GiB an. Der
Schwellenwert für den Arbeitsspeicher gilt für beide Hosts.

| Profil | Arbeitsspeicher | Arbeitsverzeichnis | Je Docker-Dateisystem |
| --- | ---: | ---: | ---: |
| Dokumentation | 2 | 2 | 3 |
| Isolierte Komponenten | 4 | 6 | 10 |
| CodeQL | 8 | 8 | 14 |
| Wizard-Browser | 6 | 8 | 14 |
| Kandidaten-Image | 6 | 8 | 18 |
| Plattform | 14 | 40 | 40 |
| Build der Laufzeit | 4 | 4 | 8 |

Setzen Sie `SYSTEM_CI_MIN_MEMORY_GIB` , `SYSTEM_CI_MIN_WORKSPACE_GIB` und
`SYSTEM_CI_MIN_DOCKER_GIB` , um eigene Schwellenwerte festzulegen. Die vollständige
Plattformprüfung erzwingt zusätzlich die eigenen Kandidatengrenzen und die Reserve.
Kapazitätsmessungen erfassen den Zustand zum Zeitpunkt der Prüfung. Komponententests, CodeQL, Wizard-Browsertests und die Builds für Kandidaten-, Plattform- und Laufzeit-Images teilen sich die GitLab-Ressourcengruppe `system-disposable-candidate`. GitLab reiht diese Jobs vor der Runner-Zuweisung ein. So laufen auf dem gemeinsamen Docker-Dateisystem keine gleichzeitigen Kaltstarts dieser Builds. Jeder Job prüft weiterhin die Kapazität und dokumentiert seine Bereinigung. Weitere Projekte auf demselben Daemon brauchen eigene Runner-Kapazitätsgrenzen.

Vertrauenswürdige Builds außerhalb der isolierten Testumgebung verwenden pro Job einen eigenen Builder. Der Plattform-Job nutzt seinen Builder sowohl für den Controller- als auch für den Wizard-Build. Für den Worker gelten Obergrenzen für CPU, Arbeitsspeicher und PID-Anzahl. BuildKit verwendet für die automatische Cache-Bereinigung `SYSTEM_CI_BUILDKIT_MAX_GIB` (Standardwert 12), `SYSTEM_CI_BUILDKIT_FREE_GIB` (8) und `SYSTEM_CI_BUILDKIT_MAX_HOURS` (24). Diese Schwellenwerte steuern die Cache-Bereinigung. Verwendete Schichten und der maximale Platzbedarf eines laufenden Builds benötigen weiterhin ausreichend Speicherplatz.
