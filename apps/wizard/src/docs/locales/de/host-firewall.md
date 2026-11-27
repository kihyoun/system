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

Die systemd-Units setzen die Richtlinie unabhängig von NestJS, Wizard und Docker durch. Sichern Sie bei einem Umzug das private Verzeichnis `configuration/.firewall` des gewählten Datenträgers und erhalten Sie dessen Root-Eigentum und restriktive Berechtigungen. Verwenden Sie diesen Zustand bei der Einrichtung des Ersatzhosts. Nach einem Neustart stellt der Prüfpunkt gültige Sperren mit ihrem ursprünglichen Ablaufzeitpunkt wieder her. Eine geänderte Sperrdauer gilt für neue Sperren. Der Aktualisierungstimer und reguläres Herunterfahren sichern Prüfpunkte. Bei einem abrupten Ausfall können neuere Änderungen verloren gehen. Für Authentifizierung und Wiederherstellung benötigen Sie eigene Verfahren.

Der Kernel zählt blockierte Pakete. Die Zahl unterschiedlicher blockierter IP-Adressen bezieht sich auf ein gleitendes Fenster von 24 Stunden. Aktive Sperren zählen eine Adresse einmal, auch wenn sie bei Fail2Ban und nftables erscheint. Historische Sperrvorgänge und die Anzahl verschiedener jemals gesperrter IPs werden getrennt gezählt. Kernelmeldungen sind ratenbegrenzt und das Ereignisprotokoll hat eine feste Kapazität. Eine volle Tabelle oder Ereignisliste kann die historische Auswertung einschränken. Ein geschlossener Port bleibt dabei geschützt.

Ein einzelnes unzulässiges Paket kann ein falsches Ziel oder eine gefälschte Quelladresse haben, insbesondere bei UDP oder einem einzelnen TCP-SYN. So kann ein Dritter versuchen, die Sperre einer anderen Adresse auszulösen. Prüfen Sie den Schutz vor gefälschten Absendern am Uplink. Geben Sie nur vertrauenswürdige Verwaltungsnetze frei und wählen Sie eine zum Host passende Schwelle und Sperrdauer. Anbieterfilter und unabhängiger Konsolenzugang ergänzen den Schutz.

## Bestehende Installationen und Wiederherstellung

Nach Vorbereitung des geprüften Checkouts und der nativen Abhängigkeiten installiert `system-bootstrapper firewall install` die aktuellen Units auf einem bestehenden Host. Ändert eine Nachfolgegeneration die verwalteten Units, aktualisiert der Installer die Durchsetzung mit der gewählten CLI und startet einen aktiven Steuerdienst mit dieser Laufzeit neu. Beim Systemstart kann der private Socket früh öffnen. Der Steuerdienst bearbeitet Anfragen, sobald die Richtlinie aktiv ist. Eine vorhandene Firewall mit unklarer Zuständigkeit bleibt erhalten. Für die bekannte Altrichtlinie gibt es einen eigenen Prüf- und Migrationsbefehl. Verwenden Sie die Hostkonsole, wenn kein zweiter Verwaltungszugang verfügbar ist.

```bash
sudo system-bootstrapper firewall migration-plan > /absolute/private/firewall-plan.json
sudo system-bootstrapper firewall migrate --file /absolute/private/firewall-plan.json
```

Der Plan enthält Fingerabdrücke der unterstützten Alttabellen sowie der zugehörigen, Root gehörenden Quell- und Dienstkonfiguration. Prüfen Sie genau die angegebenen Dateien und Jails. Bei verändertem Plan, unbekannter Tabellenstruktur oder unklarem ursprünglichem Ablaufzeitpunkt einer Sperre stoppt die Migration. Unabhängige Tabellen und Jails bleiben erhalten. Die geprüfte Altregeldatei wird neben ihrem bisherigen Speicherort archiviert. Anbieterrichtlinien und die Konfiguration des SSH-Daemons bleiben separat.

Nach einem Fehler beim Anwenden stellt der Dienst die bisher funktionierende Konfiguration wieder her, soweit deren Eigentum eindeutig ist. Prüfen Sie `firewall status` und das Journal der betreffenden Units. Nach einem Einrichtungsfehler kann `configuration/.firewall/provision-recovery.json` den früheren Richtlinien- und Dienstzustand enthalten. Vergleichen Sie ihn an der Hostkonsole mit der aktiven Kerneltabelle und den exakt benannten Units, bevor Sie den Vorgang wiederholen. Sichern Sie die Aufzeichnung bei Ihren Wiederherstellungsunterlagen und entfernen Sie sie erst bewusst, wenn der native Zustand geklärt ist. Leeren Sie keine fremden Firewall-Tabellen.

## Überprüfung

Die Unit-Tests prüfen Eingabevalidierung, typisierte CLI-Verwaltung und Rollback. Die Kandidatenprüfung lädt ein nur für Tests abgeleitetes Controller-Image in den bestehenden Wegwerf-Daemon. Das Prüfprogramm hat keinen Netzwerkzugang und keine Host- oder Docker-Socket-Mounts. Seine private Kernelumgebung prüft beide IP-Familien, Einschränkungen vor DNAT, DHCP-Antworten, lokalen Zugriff, vertrauenswürdiges SSH und die ursprüngliche Sperrdauer. Ein fehlender privater Namensraum oder eine fehlgeschlagene Prüfung blockiert die Veröffentlichung. Der vollständige Kandidat löst zusätzlich seinen konfigurierten GitLab-Hostnamen auf und prüft vertrauenswürdiges HTTPS über die installierten Regeln vom Host, Controller, der Container-Bridge und dem Runner. Die Richtlinie bleibt während der geführten CI aktiv. Beim Aufräumen wird geprüft, dass die eigenen Testregeln entfernt wurden.

Nach dem Anwendungsbuild können Sie die Namensraumprüfung auf einem Linux-System mit nftables, iproute2 und util-linux ausführen.

```bash
node --test tests/firewall/policy.js tests/firewall/service.js
node tests/firewall/namespace.js
```

Die Prüfung setzt separate Benutzer-, Netzwerk- und Mount-Namensräume voraus. Sie verwendet ausschließlich ihre eigenen privaten Verbindungen und Adressen.
