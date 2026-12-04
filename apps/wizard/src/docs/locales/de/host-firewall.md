# Host-Firewall und Sicherheit

Bei der Installation von 2.1.0 wird der Host vor dem Plattformstart abgesichert. Stellen Sie zuerst den Zugang zur Hostkonsole oder eine ausdrücklich zugelassene SSH-Verwaltungsverbindung sicher. Die externe Firewall des Providers wird separat verwaltet. Controller und Wizard benötigen keine zusätzlichen Container-Berechtigungen.

Die Standardrichtlinie schützt IPv4 und IPv6. Die Ports 80 und 443 sind für TCP und UDP öffentlich. Auf den SSH-Ports 22 und 2222 ist TCP nur für Adressen auf der anfangs leeren Freigabeliste zulässig. Ein neuer TCP-SYN oder UDP-Datenfluss an einen geschlossenen Port löst eine siebentägige Sperre für unaufgeforderten TCP- und UDP-Verkehr aus. Bei einer Schwelle über eins zählt ein Token-Bucket pro Adresse über eine Minute. Pakete an geschlossene Ports werden schon vor Erreichen der Schwelle verworfen.

## Richtlinie prüfen und ändern

Öffnen Sie **Firewall & Security** im angemeldeten Wizard oder verwenden Sie die Host-CLI. Beide greifen über denselben Dienst auf die Richtlinie der gewählten Installation zu. Der Wizard nutzt über Sync einen privaten Unix-Socket. Generation B kann eine vollständige Richtlinie prüfen, ohne Zugriff auf die Firewall von Generation A zu benötigen.

```bash
sudo system-bootstrapper firewall status
sudo system-bootstrapper firewall stats
sudo system-bootstrapper firewall show
system-bootstrapper firewall verify --file /absolute/policy.json
sudo system-bootstrapper firewall set --file /absolute/settings.json
sudo system-bootstrapper firewall apply
```

Die vollständige Richtlinie enthält `enabled`, `ipv4`, `ipv6`, `publicPorts`, `restrictedPorts`, `banSeconds`, `threshold` und `whitelist`. Mit `set` ändern Sie einzelne Einstellungen. Die folgenden Befehle zur Freigabeliste wirken sofort. Mit `reset` stellen Sie die strikten Standardwerte zur Prüfung vor dem nächsten `apply` bereit. Änderungen, die den SSH-Zugangsweg der aktuellen Sitzung entfernen, werden zurückgewiesen. Der Wizard schützt auch die öffentlichen Ports der Webverwaltung und den letzten bestehenden Freigabeeintrag. Entfernen Sie solche Zugangswege bewusst an der Hostkonsole.

```bash
sudo system-bootstrapper firewall banned
sudo system-bootstrapper firewall ban 192.0.2.20
sudo system-bootstrapper firewall unban 192.0.2.20
sudo system-bootstrapper firewall whitelist
sudo system-bootstrapper firewall allow --network 198.51.100.0/27 --description "Office egress"
sudo system-bootstrapper firewall edit --id ENTRY_ID --network 2001:db8:1::/64
sudo system-bootstrapper firewall remove --id ENTRY_ID
sudo system-bootstrapper firewall logs --kind automatic-ban --address 192.0.2.20
sudo system-bootstrapper firewall logs --port 22 --follow
```

Verwenden Sie Ihre tatsächliche vertrauenswürdige öffentliche IP-Adresse oder ein CIDR-Netz. Sie können die Verwaltungsadresse vor dem Plattformstart an der Hostkonsole freigeben. Erhalten Sie bei autorisierten Änderungen per SSH die Sitzungsvariable `SSH_CONNECTION` beim Wechsel der Benutzerrechte, damit die CLI diesen Zugang schützen kann. Protokolle lassen sich mit UTC-Zeitstempeln im ISO-Format über `--from` und `--to` filtern. Der Wizard bietet Suche und Seitenwechsel für Sperren und Freigaben.

## Durchsetzung und Zustand auf dem Host

Der Host verwaltet eine nftables-Tabelle, die vor Ziel-NAT und Docker-Portweiterleitungen greift. Bestehende und zugehörige Verbindungen werden vor der Sperrprüfung berücksichtigt. Notwendiger Netzwerksteuerverkehr und DHCP-Antworten für Clients bleiben möglich. Aus den Hostadressen und konfigurierten öffentlichen Hostnamen abgeleitete Ausnahmen verhindern die eigene Sperrung. Für SSH gilt weiterhin die Freigabeliste. Die Portbeschränkung gilt auch, wenn eine lokale Quelle über Loopback oder eine Container-Bridge eine öffentliche Adresse der Installation erreicht. Prüfen Sie DNS und NAT, wenn Sie einen öffentlichen Hostnamen ergänzen.

UFW behält unabhängige Regeln. Markierte Freigaben gelten für verwaltete öffentliche Endpunkte und vertrauenswürdige SSH-Quellen. Ein aktiver firewalld-Dienst blockiert Änderungen bis zur Klärung der Zuständigkeit. Andere Richtlinien können Verbindungen weiterhin sperren. Eine eigene Fail2Ban-Instanz überwacht fehlgeschlagene SSH-Anmeldungen. Ihre Sperren werden mit dem ursprünglichen Ablaufzeitpunkt in dieselben Kernel-Mengen übernommen wie gesperrte Verbindungsversuche. Die Überwachung von GitLab-SSH beginnt, sobald das unterstützte lokale Protokoll verfügbar ist. Paketschutz und Überwachung des Host-SSH bleiben auch ohne dieses Protokoll aktiv.

Unmittelbar vor der Übergabe an nftables berechnet der Host die Restlaufzeit eines aus Fail2Ban übernommenen Tickets oder einer wiederhergestellten Sperre. Während der Prüfung abgelaufene Tickets lässt er aus. Die konfigurierte Dauer einer manuellen Sperre beginnt mit der Übergabe der Regel.

Das geprüfte Verzeichnis `infrastructure/firewall/` enthält die geordneten nftables-Regeln in `nftables.json`, die unterstützten UFW-Freigaben in `ufw.json` sowie die Definitionen für Fail2Ban und systemd. Der Build prüft beide Richtliniendateien und nimmt sie in die Laufzeitumgebung der CLI und der Kandidaten-Images auf. Ändern Sie die Einstellungen im Wizard unter Firewall & Security oder über die CLI. Die Laufzeitumgebung kombiniert die geprüften Regeln mit den validierten Einstellungen und den ermittelten Adressen.

Die systemd-Units setzen die Richtlinie unabhängig von NestJS, Wizard und Docker durch. Sichern Sie bei einem Umzug das private Verzeichnis `configuration/.firewall` des gewählten Datenträgers und erhalten Sie dessen Root-Eigentum und restriktive Berechtigungen. Verwenden Sie diesen Zustand bei der Einrichtung des Ersatzhosts. Nach einem Neustart stellt der Prüfpunkt gültige Sperren mit ihrem ursprünglichen Ablaufzeitpunkt wieder her. Eine geänderte Sperrdauer gilt für neue Sperren. Der Aktualisierungstimer und reguläres Herunterfahren sichern Prüfpunkte. Der Timer plant die erste Aktualisierung 15 Sekunden nach dem Systemstart und jede weitere 15 Sekunden nach Abschluss des vorherigen Aktualisierungsdienstes. Die tatsächlichen Startzeiten hängen von der systemd-Timergenauigkeit ab. Bei einem abrupten Ausfall können Änderungen seit dem letzten erfolgreichen Prüfpunkt verloren gehen. Für Authentifizierung und Wiederherstellung benötigen Sie eigene Verfahren.

Meldet ein Befehl zum Sperren oder Entsperren `firewall-state-busy`, konnte er die Zustandssperre nicht übernehmen und hat keine IP-Sperren geändert. Hält eine längere Aktualisierung die Sperre, warten Sie auf ihren Abschluss, bevor Sie den abgewiesenen Befehl erneut ausführen. Ist das Ergebnis unklar, prüfen Sie mit `system-bootstrapper firewall banned`, ob eine Wiederholung nötig ist.

Der Kernel zählt blockierte Pakete. Die Zahl unterschiedlicher blockierter IP-Adressen bezieht sich auf ein gleitendes Fenster von 24 Stunden. Aktive Sperren zählen eine Adresse einmal, auch wenn sie bei Fail2Ban und nftables erscheint. Historische Sperrvorgänge und die Anzahl verschiedener jemals gesperrter IPs werden getrennt gezählt. Kernelmeldungen sind ratenbegrenzt und das Ereignisprotokoll hat eine feste Kapazität. Eine volle Tabelle oder Ereignisliste kann die historische Auswertung einschränken. Ein geschlossener Port bleibt dabei geschützt.

Ein einzelnes unzulässiges Paket kann ein falsches Ziel oder eine gefälschte Quelladresse haben, insbesondere bei UDP oder einem einzelnen TCP-SYN. So kann ein Dritter versuchen, die Sperre einer anderen Adresse auszulösen. Prüfen Sie den Schutz vor gefälschten Absendern am Uplink. Geben Sie nur vertrauenswürdige Verwaltungsnetze frei und wählen Sie eine zum Host passende Schwelle und Sperrdauer. Anbieterfilter und unabhängiger Konsolenzugang ergänzen den Schutz.

## Bestehende Installationen und Wiederherstellung

Nach Vorbereitung des geprüften Checkouts und der nativen Abhängigkeiten installiert `system-bootstrapper firewall install` die aktuellen Units auf einem bestehenden Host. Ändert eine Nachfolgegeneration die verwalteten Units, aktualisiert der Installer die Durchsetzung mit der gewählten CLI und startet einen aktiven Steuerdienst mit dieser Laufzeit neu. Für jeden benötigten Zugriff auf die Sperre wartet der Installer bis zu 30 Sekunden, damit ein laufender geplanter Checkpoint abschließen kann. Beim Systemstart kann der private Socket früh öffnen. Der Steuerdienst bearbeitet Anfragen, sobald die Richtlinie aktiv ist.

Die Plattform-Images lassen sich unabhängig von Node und CLI auf dem Host aktualisieren. Führen Sie vor dem Entfernen der alten Host-Laufzeit die Firewall-Einrichtung mit Node, CLI und Checkout des geprüften Nachfolgers aus. Verwenden Sie während des Wechsels dieselbe Speicherumgebung und denselben Konfigurationszustand.

```bash
sudo /opt/reviewed-runtime/node \
  /opt/reviewed-runtime/cli/node_modules/@systembootstrapper/cli/dist/cli/main.js \
  firewall install --checkout /absolute/reviewed-checkout \
  --persistence-env /etc/system-bootstrapper/persistence.env
sudo systemctl show system-bootstrapper-firewall.service -p ExecStart -p ExecStop
sudo systemctl status system-bootstrapper-firewall-control.socket \
  system-bootstrapper-firewall-fail2ban.service
```

Die Pfade dienen als Beispiele. Verwenden Sie die Root gehörende Laufzeit und den gewählten Quellcode Ihrer Installation. Prüfen Sie nach der Einrichtung den Pfad zur Nachfolger-CLI und rufen Sie den Firewall-Status im angemeldeten Wizard ab, bevor Sie den Vorgänger außer Betrieb nehmen. Nutzen Sie die Konsole oder behalten Sie die Angaben zur geschützten SSH-Sitzung bei. Eine vorhandene Firewall mit unklarer Zuständigkeit bleibt erhalten. Für die bekannte Altrichtlinie gibt es einen eigenen Prüf- und Migrationsbefehl. Verwenden Sie die Hostkonsole, wenn kein zweiter Verwaltungszugang verfügbar ist.

```bash
sudo system-bootstrapper firewall migration-plan > /absolute/private/firewall-plan.json
sudo system-bootstrapper firewall migrate --file /absolute/private/firewall-plan.json
```

Der Plan enthält Fingerabdrücke der unterstützten Alttabellen sowie der zugehörigen, Root gehörenden Quell- und Dienstkonfiguration. Prüfen Sie genau die angegebenen Dateien und Jails. Bei verändertem Plan, unbekannter Tabellenstruktur oder unklarem ursprünglichem Ablaufzeitpunkt einer Sperre stoppt die Migration. Unabhängige Tabellen und Jails bleiben erhalten. Die geprüfte Altregeldatei wird neben ihrem bisherigen Speicherort archiviert. Anbieterrichtlinien und die Konfiguration des SSH-Daemons bleiben separat.

Fehlt einem befristeten Mengeneintrag eine eigene Sperrdauer, kann die Migration den Standard-Timeout der Menge verwenden. Die Migration liest jede nftables-Alttabelle einzeln und ermittelt beim Auslesen aus der Restlaufzeit den ursprünglichen Ablaufzeitpunkt jeder Sperre. Beim Aktivieren der verwalteten Tabellen und beim Wiederherstellen der Alttabellen nach einem Fehler berechnet sie die Restlaufzeit neu. Beide Transaktionen übernehmen nur Sperren, deren Restlaufzeit innerhalb der nftables-Timerauflösung noch positiv ist.

Eine aktive systemd-Altunit muss eine `oneshot`-Unit ohne laufenden Prozess im Zustand `active (exited)` sein und darf keine Aktionen für `ExecStop` oder `ExecStopPost` haben. Die Migration deaktiviert ihren Start beim Booten und lässt sie während der Einrichtung ruhen. Erst nach erfolgreicher Einrichtung stoppt die Migration die alte Unit. Schlägt die Einrichtung fehl, kann der Rollback die laufenden Regeln wiederherstellen, ohne die alte Unit neu zu starten und veraltete Sperren aus ihrer Regeldatei erneut anzuwenden.

Geht die Antwort auf den Stoppbefehl verloren, prüft die Migration den tatsächlichen Zustand der Unit. Falls sich die Außerbetriebnahme nicht bestätigen lässt, prüfen Sie die alte Unit mit `systemctl status` und die verwaltete Richtlinie mit `firewall status`. Die neue Richtlinie bleibt installiert, und der Start der alten Unit beim Booten bleibt deaktiviert.

Beim Rollback lädt die Migration nur geprüfte Fail2Ban-Jails neu, die gestoppt wurden und weiterhin fehlen. Sie liest deren Status ab, um zu bestätigen, dass sie wieder laufen. Andere Jails behalten ihren Zustand.

Nach einem Fehler beim Anwenden stellt der Dienst die bisher funktionierende Konfiguration wieder her, soweit deren Eigentum eindeutig ist. Prüfen Sie `firewall status` und das Journal der betreffenden Units. Nach einem Einrichtungsfehler kann `configuration/.firewall/provision-recovery.json` den früheren Richtlinien- und Dienstzustand enthalten. Vergleichen Sie ihn an der Hostkonsole mit der aktiven Kerneltabelle und den exakt benannten Units, bevor Sie den Vorgang wiederholen. Sichern Sie die Aufzeichnung bei Ihren Wiederherstellungsunterlagen und entfernen Sie sie erst bewusst, wenn der native Zustand geklärt ist. Leeren Sie keine fremden Firewall-Tabellen.

## Überprüfung

Die Unit-Tests prüfen Eingabevalidierung, typisierte CLI-Verwaltung und Rollback. Die Kandidatenprüfung lädt ein nur für Tests abgeleitetes Controller-Image in den bestehenden Wegwerf-Daemon. Das Prüfprogramm hat keinen Netzwerkzugang und keine Host- oder Docker-Socket-Mounts. Seine private Kernelumgebung prüft beide IP-Familien, Einschränkungen vor DNAT, DHCP-Antworten, lokalen Zugriff, vertrauenswürdiges SSH und die ursprüngliche Sperrdauer. Ein fehlender privater Namensraum oder eine fehlgeschlagene Prüfung blockiert die Veröffentlichung. Der vollständige Kandidat löst zusätzlich seinen konfigurierten GitLab-Hostnamen auf und prüft vertrauenswürdiges HTTPS über die installierten Regeln vom Host, Controller, der Container-Bridge und dem Runner. Die Richtlinie bleibt während der geführten CI aktiv. Beim Aufräumen wird geprüft, dass die eigenen Testregeln entfernt wurden.

Die Prüfung im privaten Namensraum liest die tatsächlichen Ablaufzeitpunkte im Kernel vor der Migration und nach einem gezielt verzögerten Einrichtungsfehler aus. Sie prüft, ob der Rollback den ursprünglichen Ablaufzeitpunkt innerhalb der Zeitauflösung von nftables beibehält, abgelaufene Sperren weglässt, die Eigentumsdateien und Freigabelisten wiederherstellt und fremde Tabellen unverändert lässt.

Nach dem Anwendungsbuild können Sie die Namensraumprüfung auf einem Linux-System mit nftables, iproute2 und util-linux ausführen.

```bash
node --test tests/firewall/policy.js tests/firewall/service.js
node tests/firewall/namespace.js
```

Die Prüfung setzt separate Benutzer-, Netzwerk- und Mount-Namensräume voraus. Sie verwendet ausschließlich ihre eigenen privaten Verbindungen und Adressen.

Das Prüfprogramm im Wegwerf-Container erhält `SYS_ADMIN`, um Namensräume zu erstellen, und `SETFCAP`, um seine UID 0 im neuen Benutzernamensraum abzubilden. Der Kernel erlaubt die Netzwerkverwaltung innerhalb dieses Namensraums. Das Root-Dateisystem des Containers ist schreibgeschützt. Auf seinem privaten temporären Dateisystem können keine Programme ausgeführt werden. Die Regeln für die UID-Zuordnung stehen in [user_namespaces(7)](https://man7.org/linux/man-pages/man7/user_namespaces.7.html).

Im Prüfbericht des Kandidaten bedeutet `firewall-native-namespace-isolation-required`, dass die Prüfung des Startprozesses oder der geerbten Namensraum-Handles fehlgeschlagen ist. `firewall-native-namespace-creation-refused` bedeutet, dass `unshare` beim Erstellen der Namensräume oder bei der Zuordnung der Benutzerkennung eine fehlende Berechtigung gemeldet hat.

### Neustart und Wechsel der Laufzeit prüfen

Die Kandidaten-CI führt diese Prüfung nach der privaten nftables-Prüfung und vor dem Plattformstart aus. Sie prüft, aus welchem Quellstand und Job das Testimage stammt. Beide Laufzeitverzeichnisse im Gast werden aus dem kompilierten Kandidaten aufgebaut. Die Releaseprüfung verlangt den erfolgreichen Schritt und den versionierten Neustartbeleg des ursprünglichen Kandidaten. Beim Imagebau werden das signierte Ubuntu-Abbild und die genau passenden Kernelpakete vorbereitet. Der Gast startet per TCG in einem Container ohne Netzwerk von seinem privaten Testdatenträger.

`tests/firewall/systemd-guest.js` prüft den Host-Lebenszyklus in einem separaten x86-64-QEMU-Gast ohne Netzwerk. Der Linux-Prüfrechner benötigt QEMU mit BIOS, `e2fsprogs` mit libarchive-Unterstützung, GNU tar mit XZ, Node und zwei CPU-Slots. Jeweils eine VM verwendet 896 MiB RAM und eine private, dünn belegte 2-GiB-Datei als Datenträger. Beide Starts teilen sich ein Zeitlimit von 13 Minuten. Beim ersten Start hat der Gast vier Minuten Zeit, den nächsten Prüfschritt abzuschließen, beim zweiten drei Minuten. Nur ein neuer bestätigter Prüfschritt startet die Inaktivitätsfrist erneut. Die gemeinsame Frist bleibt fest. Der Fehlerbericht nennt den Start, den Ausgang und den letzten bestätigten Prüfschritt. Der Fehlercode kann den Zusatz `-during-<operation>` hinter `-after-<milestone>` enthalten, wenn der letzte bestätigte Prüfschritt `offline-packages-installed` (Rücknahme der Migration), `initial-runtime-ready` (Prüfung der Sperren) oder `reboot-services-ready` (Prüfung nach dem Neustart) ist. Der Zusatz nennt den zuletzt gemeldeten Vorgang aus der festen Liste der jeweiligen Phase, etwa `probe-traffic-counter` oder `check-ban-deadlines` nach dem Neustart. Die Vorgangsmeldungen dienen nur der Diagnose. Der bestätigte Prüfschritt und beide Fristen gelten weiter. Schlägt die Einrichtung des privaten Uplinks vor dem ersten bestätigten Prüfschritt des zweiten Starts fehl, kann der Code an `-after-no-milestone` den Vorgang anhängen, etwa `-during-uplink-create-veth` beim Anlegen der Testverbindung.

Sobald QEMU beide Starts erfolgreich beendet hat, liest der Prüfrechner den privaten ext4-Testdatenträger mit `debugfs` aus `e2fsprogs` im Nur-Lese-Modus. Er gleicht die ID des ersten Starts und den einmaligen Prüfwert für diesen Durchlauf mit dem Abschlussbeleg ab. Er prüft außerdem, dass die ID des zweiten Starts abweicht und alle erforderlichen Belegfelder dem Schema entsprechen. Bei einem fehlenden oder unlesbaren Beleg meldet er `firewall-native-host-disk-receipt-unavailable`. Bei einem ungültigen Beleg meldet er `firewall-native-host-disk-receipt-invalid`.

Belegen Sie dieselbe Runner-Lease wie für die anderen Gastprüfungen. Der Gast erhält weder virtuelle Netzwerkkarte noch freigegebene Host-Dateisysteme oder Docker-Socket. Einen eigenen veth-Link verwendet er ausschließlich mit Dokumentationsadressen für erlaubte TCP-Verbindungen.

Wählen Sie das Minimal-Cloud-Abbild für Ubuntu 26.04 mit dem Namen `amd64-root.tar.xz` und prüfen Sie die signierte SHA256-Liste. [Ubuntu-Cloud-Abbilder](https://cloud-images.ubuntu.com/minimal/releases/resolute/)

Stellen Sie QEMU und Firmware aus der Distribution des Prüfrechners bereit. Verwenden Sie einen generischen Ubuntu-Kernel mit fest eingebautem virtio PCI, virtio block und ext4 sowie das exakt passende Modulverzeichnis. Legen Sie `ufw`, `fail2ban`, `nftables` und die vom Gast benötigten Abhängigkeiten als lokale `.deb`-Dateien bereit. Verwenden Sie den Paketstatus aus dem gewählten Gastabbild und den vorbereiteten Paketindex für Ubuntu 26.04. Folgende Befehle laden die Pakete in das Testverzeichnis. Auf dem Prüfrechner wird nichts installiert.

```bash
mkdir -p /absolute/fixture/debs /absolute/fixture/status
archive=/absolute/fixture/ubuntu-26.04-minimal-cloudimg-amd64-root.tar.xz
tar -xf "$archive" -C /absolute/fixture/status var/lib/dpkg/status
apt-get -o Debug::NoLocking=1 \
  -o Dir::State::status=/absolute/fixture/status/var/lib/dpkg/status \
  -o Dir::Cache::archives=/absolute/fixture/debs \
  --download-only --assume-yes --no-install-recommends \
  install ufw fail2ban nftables iproute2 kmod procps
```

Bauen Sie den aktuellen Checkout und einen geprüften, Firewall-fähigen Vorgänger jeweils mit `npm --prefix apps/bootstrapper ci` und `npm --prefix apps/bootstrapper run build`. Für die Prüfung eines reinen Pfadwechsels können beide getrennten Laufzeitverzeichnisse aus demselben Checkout stammen. Geben Sie die absoluten Pfade zu den ausgewählten Eingaben an und starten Sie die Prüfung aus dem aktuellen Checkout. QEMU verwendet standardmäßig TCG. Auf einem Prüfrechner mit KVM setzen Sie `SYSTEM_TEST_GUEST_ACCELERATOR=kvm`.

```bash
SYSTEM_TEST_ISOLATED=1 \
SYSTEM_TEST_GUEST_UBUNTU_ROOT="$archive" \
SYSTEM_TEST_GUEST_APT_ARCHIVES=/absolute/fixture/debs \
SYSTEM_TEST_GUEST_KERNEL=/absolute/fixture/vmlinuz-KERNEL_VERSION \
SYSTEM_TEST_GUEST_MODULES=/absolute/fixture/modules/KERNEL_VERSION \
SYSTEM_TEST_GUEST_QEMU=/usr/bin/qemu-system-x86_64 \
SYSTEM_TEST_GUEST_BIOS=/usr/share/seabios/bios-256k.bin \
SYSTEM_TEST_GUEST_FIRMWARE=/usr/share/qemu \
SYSTEM_TEST_GUEST_PREDECESSOR=/absolute/previous-checkout \
node tests/firewall/systemd-guest.js
```

Ein erfolgreicher Beleg vom Typ `system-firewall-host-reboot-v1` bestätigt den SSH-Zugangsschutz der Neuinstallation, natives UFW und den eigenen Fail2Ban-Dienst, den Dienst- und Systemneustart, absolute Sperrfristen, erhaltene SSH-Freigaben sowie den Wechsel der Laufzeit und die Rücknahme einer unbrauchbaren Nachfolger-Unit. Ein geplanter Prüfpunkt und ein Verwaltungsbefehl müssen die belegte Sperre melden, bevor sie eine Sperrliste ändern. Nach Freigabe muss der Befehl erfolgreich sein.

Nach dem Neustart stoppt der Gast den Steuer-Socket und den Steuerdienst der Host-Firewall sowie den Aktualisierungstimer und den zugehörigen Dienst. Während diese Units inaktiv sind und Docker nicht vorhanden ist, prüft der Gast erlaubten Verkehr und bestätigt eine verworfene Verbindung am nativen nftables-Zähler. Anschließend startet er den Steuer-Socket und den Aktualisierungstimer erneut und prüft, ob der Steuerdienst antwortet.

Die Verbindungen von Docker, GitLab und Runnern über die öffentliche Domain prüft der vollständige Plattformkandidat.
