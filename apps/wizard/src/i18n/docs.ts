const docs: Record<string, string> = {
  '6.6 Host firewall and security': '6.6 Host-Firewall und Sicherheit',
  'Host console or an explicitly trusted SSH connection and the selected installation.':
    'Zugang zur Hostkonsole oder eine ausdrücklich zugelassene SSH-Verbindung zur gewählten Installation.',
  'You can inspect the active policy, manage trusted sources and recover a previous firewall configuration.':
    'Sie können die aktive Richtlinie prüfen, vertrauenswürdige Quellen verwalten und eine frühere Firewall-Konfiguration wiederherstellen.',
  '6.5 Cleanup and CI capacity': '6.5 Bereinigung und CI-Kapazität',
  'A reviewed checkout, the System CLI, Docker and Buildx, and the GitLab project and runner daemon you intend to inspect.':
    'Ein geprüfter Checkout, die System-CLI, Docker und Buildx sowie das GitLab-Projekt und der Runner-Daemon, die Sie prüfen möchten.',
  'You can inventory eligible CI resources, check capacity and verify which resources cleanup removed.':
    'Sie können bereinigungsfähige CI-Ressourcen erfassen, die Kapazität prüfen und nachvollziehen, welche Ressourcen entfernt wurden.',
  '6.4 Host workload compatibility and logs': '6.4 Host-Workload-Kompatibilität und Protokolle',
  'Access to the Linux x86_64 Docker daemon host and the selected immutable workload images.':
    'Zugriff auf den Linux-x86_64-Docker-Daemon-Host und die ausgewählten unveränderlichen Workload-Images.',
  'You distinguish CPU, upstream-kernel and image failures and verify bounded logs with preserved settings.':
    'Sie unterscheiden CPU-, Upstream-Kernel- und Image-Fehler und prüfen begrenzte Protokolle mit erhaltenen Einstellungen.',
  '8.12 Dependency security': '8.12 Sicherheit von Abhängigkeiten',
  'The declared Node/npm toolchains, committed lockfiles and the affected application/build checks.':
    'Die festgelegten Node-/npm-Werkzeuge, eingecheckte Lockfiles und betroffene Anwendungs-/Build-Prüfungen.',
  'You can audit actual dependency paths, apply stable compatible fixes and validate scoped overrides without bypassing release gates.':
    'Sie können tatsächliche Abhängigkeitspfade prüfen, stabile kompatible Korrekturen anwenden und begrenzte Overrides ohne Umgehen der Release-Prüfungen validieren.',
  '8.11 Dependency update operations': '8.11 Abhängigkeitsaktualisierungen im Betrieb',
  'Protected source branches, reviewed Renovate configuration and private operator provisioning inputs.':
    'Geschützte Quellcodebranches, geprüfte Renovate-Konfiguration und private Provisionierungseingaben des Betreibers.',
  'Scheduled discovery proposes grouped stable updates only after explicit dashboard approval; existing merge and deployment gates remain.':
    'Geplante Erkennung schlägt gruppierte stabile Updates erst nach ausdrücklicher Dashboard-Freigabe vor; bestehende Merge- und Deployment-Prüfungen bleiben erhalten.',
  '1.5 Quick Install': '1.5 Schnellinstallation',
  '1.6 Public releases and changelog': '1.6 Öffentliche Releases und Änderungsprotokoll',
  '8.9 Architecture, origins and vision': '8.9 Architektur, Ursprung und Vision',
  '8.10 Optional System candidate Beta': '8.10 Optionale Beta für System-Kandidaten',
  'A fresh Ubuntu 24.04 / 26.04 LTS x86_64 host with sudo, curl, internet, 8 GiB RAM and 40 GiB free disk.':
    'Ein frischer Ubuntu-24.04-/26.04-LTS-x86_64-Host mit sudo, curl, Internet, 8 GiB RAM und 40 GiB freiem Speicher.',
  'One maintained command starts the initial Wizard; you continue platform setup in the browser.':
    'Ein gepflegter Befehl startet den ersten Wizard; Sie setzen die Plattformeinrichtung im Browser fort.',
  'Public release access and the source/image identities of the version you want to install.':
    'Zugriff auf öffentliche Releases und die Quellcode-/Image-Identitäten der gewünschten Version.',
  'You can inspect versioned public metadata, release notes and the accepted publication boundary.':
    'Sie können versionierte öffentliche Metadaten, Versionshinweise und die Grenze akzeptierter Veröffentlichungen prüfen.',
  'Read Getting Started for the platform’s practical installation and configuration workflow.':
    'Lesen Sie „Erste Schritte“ für die praktische Installation und Konfiguration der Plattform.',
  'You understand the 2019 origin, source-as-DNA principle, generation model and future vision.':
    'Sie verstehen den Ursprung von 2019, das Quellcode-als-DNA-Prinzip, das Generationenmodell und die Zukunftsvision.',
  'An accepted candidate, an explicitly reserved Beta HTTPS host and the required System checks.':
    'Ein akzeptierter Kandidat, ein ausdrücklich reservierter Beta-HTTPS-Host und die erforderlichen System-Prüfungen.',
  'You can inspect and stop the exact bundled Wizard candidate before deliberate Production promotion.':
    'Sie können den exakt gebündelten Wizard-Kandidaten vor einer bewussten Production-Freigabe prüfen und beenden.',

  'Documentation chapters': 'Dokumentationskapitel',
  Handbook: 'Handbuch',
  Documentation: 'Dokumentation',
  'From your first platform to its next generation.':
    'Von Ihrer ersten Plattform bis zur nächsten Generation.',
  'Search all docs': 'Gesamte Dokumentation durchsuchen',
  'Clear documentation search': 'Dokumentationssuche leeren',
  Chapters: 'Kapitel',
  'Docs chapters': 'Dokumentationskapitel',
  'Close chapters': 'Kapitel schließen',
  'Documentation search results': 'Suchergebnisse der Dokumentation',
  'Search results': 'Suchergebnisse',
  '{count} chapter matching “{query}”': '{count} Kapitel zu „{query}“',
  '{count} chapters matching “{query}”': '{count} Kapitel zu „{query}“',
  'No matching chapters. Try a service name, command or a shorter phrase.':
    'Keine passenden Kapitel. Versuchen Sie einen Dienstnamen, einen Befehl oder einen kürzeren Ausdruck.',
  'Before you begin': 'Bevor Sie beginnen',
  'Expected result': 'Erwartetes Ergebnis',
  'On this page': 'Auf dieser Seite',
  'Chapter navigation': 'Kapitelnavigation',
  'Previous:': 'Zurück:',
  'Next:': 'Weiter:',
  'Example output': 'Beispielausgabe',
  Copy: 'Kopieren',
  Copied: 'Kopiert',
  'Copy {language} example': '{language}-Beispiel kopieren',
  'Could not copy. Select the example and copy it manually; clipboard access requires a secure browser context and permission.':
    'Kopieren fehlgeschlagen. Markieren und kopieren Sie das Beispiel manuell; der Zugriff auf die Zwischenablage erfordert einen sicheren Browserkontext und eine Berechtigung.',
  'Start here': 'Hier beginnen',
  Installation: 'Installation',
  Configuration: 'Konfiguration',
  'Projects and runners': 'Projekte und Runner',
  Operations: 'Betrieb',
  Recovery: 'Wiederherstellung',
  Evolution: 'Weiterentwicklung',
  Reference: 'Referenz',
  '0. Getting Started': '0. Erste Schritte',
  'An Ubuntu computer or WSL2 console, sudo access and a tested public release. For a public server, also prepare your domain and DNS.':
    'Ein Ubuntu-Rechner oder eine WSL2-Konsole, sudo-Zugriff und ein geprüftes öffentliches Release. Für einen öffentlichen Server außerdem Domain und DNS vorbereiten.',
  'You know which installation path to follow and how configuration, service data and recovery fit together.':
    'Sie wissen, welchen Installationsweg Sie wählen und wie Konfiguration, Dienstdaten und Wiederherstellung zusammenhängen.',
  '1. Installation · local Ubuntu / WSL2': '1. Installation · lokales Ubuntu / WSL2',
  'Ubuntu or WSL2, sudo access, internet, enough GitLab resources and accepted release source/image identities.':
    'Ubuntu oder WSL2, sudo-Zugriff, Internet, ausreichende GitLab-Ressourcen und freigegebene Quellcode- und Image-Identitäten des Releases.',
  'The platform starts, Sync connects, saved configuration is verified and GitLab becomes healthy.':
    'Die Plattform startet, Sync verbindet sich, die gespeicherte Konfiguration ist geprüft und GitLab ist betriebsbereit.',
  '1.1 Choose an installation path': '1.1 Installationsweg wählen',
  'Choose fresh installation, Seed recovery or retained-volume reuse.':
    'Wählen Sie zwischen Neuinstallation, Seed-Wiederherstellung und Wiederverwendung eines erhaltenen Volumes.',
  'You select the path that matches your host and existing data.':
    'Sie wählen den Weg, der zu Ihrem Host und den vorhandenen Daten passt.',
  '1.2 Public server · domain and HTTPS': '1.2 Öffentlicher Server · Domain und HTTPS',
  'A fresh Ubuntu host, sudo/SSH access, DNS control, public ports and accepted release identities.':
    'Ein neuer Ubuntu-Host, sudo-/SSH-Zugriff, DNS-Kontrolle, öffentliche Ports und freigegebene Release-Identitäten.',
  'HTTPS routes work, credentials are saved and certificate renewal is verified.':
    'HTTPS-Routen funktionieren, Zugangsdaten sind gespeichert und die Zertifikatserneuerung ist geprüft.',
  '1.3 Installation and recovery timings': '1.3 Dauer von Installation und Wiederherstellung',
  'Your installation inputs and a declared readiness checklist; recovery also needs matching configuration and a Seed.':
    'Ihre Installationsparameter und eine festgelegte Prüfliste zur Betriebsbereitschaft; für eine Wiederherstellung außerdem die passende Konfiguration und ein Seed.',
  'You can repeat the documented timing method and distinguish its verification scopes.':
    'Sie können die dokumentierte Zeitmessung wiederholen und ihre unterschiedlichen Prüfumfänge unterscheiden.',
  '1.4 Host preparation and releases': '1.4 Host-Vorbereitung und Releases',
  'Ubuntu with sudo, Docker access, selected working storage and trusted release source/image identities.':
    'Ubuntu mit sudo, Docker-Zugriff, ausgewählter Arbeitsdatenspeicher und vertrauenswürdige Quellcode- und Image-Identitäten des Releases.',
  'The selected release starts with the intended images, storage mode and host integration.':
    'Das ausgewählte Release startet mit den vorgesehenen Images, dem Speichermodus und der Host-Integration.',
  '2. Foundations': '2. Grundlagen',
  'Read Getting Started and choose an installation path.':
    'Lesen Sie „Erste Schritte“ und wählen Sie einen Installationsweg.',
  'You understand the services, state boundaries and the order of everyday configuration tasks.':
    'Sie verstehen die Dienste, die Grenzen ihrer Zustandsverwaltung und die Reihenfolge alltäglicher Konfigurationsaufgaben.',
  '3. Configuration · main actions': '3. Konfiguration · Hauptaktionen',
  'A running Bootstrapper and your own Sync address and credentials. Fetch before editing saved settings.':
    'Ein laufender Bootstrapper sowie Ihre eigene Sync-Adresse und Zugangsdaten. Laden Sie gespeicherte Einstellungen vor der Bearbeitung mit Fetch.',
  'You can distinguish browser edits, configuration transfer, restart and persistent-data recovery.':
    'Sie können Browseränderungen, Konfigurationsübertragung, Neustart und Wiederherstellung persistenter Daten unterscheiden.',
  '3.1 Canonical Wizard aliases': '3.1 Kanonische Wizard-Aliasse',
  'A configured canonical Wizard hostname, DNS for every alias and certificates covering HTTPS aliases.':
    'Ein konfigurierter kanonischer Wizard-Hostname, DNS für jeden Alias und Zertifikate für die HTTPS-Aliasse.',
  'Alias requests redirect to the canonical Wizard while preserving paths, queries and certificate challenges.':
    'Alias-Anfragen werden zum kanonischen Wizard weitergeleitet; Pfade, Abfragen und Zertifikats-Challenges bleiben erhalten.',
  '4. GitLab runners': '4. GitLab-Runner',
  'Healthy GitLab 16 or newer, saved configuration and host capacity for the selected runner count.':
    'Ein betriebsbereites GitLab ab Version 16, gespeicherte Konfiguration und ausreichende Host-Kapazität für die gewählte Runner-Anzahl.',
  'The shared runner pool is registered and its individual managers are online in GitLab.':
    'Der gemeinsame Runner-Pool ist registriert und seine einzelnen Manager sind in GitLab online.',
  '4.1 Runner persistence': '4.1 Runner-Persistenz',
  'Selected persistent working storage and a configured runner pool. Fetch before changing its scale or token.':
    'Ein ausgewählter persistenter Arbeitsdatenspeicher und ein konfigurierter Runner-Pool. Nutzen Sie Fetch, bevor Sie Anzahl oder Token ändern.',
  'Runner managers retain their individual identities across container recreation and scale changes.':
    'Runner-Manager behalten ihre individuellen Identitäten bei Container-Neuerstellung und Skalierung.',
  '5. Projects and environments': '5. Projekte und Umgebungen',
  'Connect and Fetch first; prepare your GitLab namespace, application domains and a suitable runner.':
    'Zuerst verbinden und Fetch ausführen; GitLab-Namespace, Anwendungsdomains und einen geeigneten Runner vorbereiten.',
  'An editable private project is created and its successful build/deployment reaches the selected environment.':
    'Ein bearbeitbares privates Projekt wird erstellt und erreicht nach erfolgreichem Build und Deployment die gewählte Umgebung.',
  '5.1 Create an application · detailed guide': '5.1 Anwendung erstellen · ausführliche Anleitung',
  'Connect and Fetch; select a GitLab namespace, unique lowercase/digit Project Key, template and environment domains.':
    'Verbinden und Fetch ausführen; GitLab-Namespace, eindeutigen Project Key aus Kleinbuchstaben und Ziffern, Vorlage und Umgebungsdomains wählen.',
  'The private repository and managed pipeline are created; successful jobs deploy each automatic environment.':
    'Das private Repository und die verwaltete Pipeline werden erstellt; erfolgreiche Jobs stellen jede automatische Umgebung bereit.',
  '5.2 Project bootstrap reference': '5.2 Referenz zum Projekt-Bootstrap',
  'A configured GitLab instance and Sync connection; choose a new unoccupied repository identity.':
    'Eine konfigurierte GitLab-Instanz und Sync-Verbindung; wählen Sie eine neue, noch nicht belegte Repository-Identität.',
  'You understand template provisioning, retry behavior, ownership and the separate Wizard workflow.':
    'Sie verstehen Vorlagenbereitstellung, Wiederholungsversuche, Eigentümerschaft und den separaten Wizard-Ablauf.',
  '6. Operations · host maintenance': '6. Betrieb · Host-Wartung',
  'A trusted administration host, explicit maintenance authority, private SSH inputs, backups and accepted tools.':
    'Ein vertrauenswürdiger Administrationshost, ausdrückliche Wartungsbefugnis, private SSH-Parameter, Backups und freigegebene Werkzeuge.',
  'The reviewed host maintenance completes with runtime and storage checks, or safely defers while busy.':
    'Die geprüfte Host-Wartung wird mit Laufzeit- und Speicherprüfungen abgeschlossen oder bei laufenden Arbeiten sicher verschoben.',
  '6.1 Troubleshooting': '6.1 Fehlerbehebung',
  'Identify the failing step; retain private logs and configuration and check the selected storage mode.':
    'Bestimmen Sie den fehlgeschlagenen Schritt; bewahren Sie private Protokolle und Konfiguration auf und prüfen Sie den ausgewählten Speichermodus.',
  'You can choose a targeted check without overwriting configuration, data or operation checkpoints.':
    'Sie können gezielt prüfen, ohne Konfiguration, Daten oder gespeicherte Vorgangszustände zu überschreiben.',
  '7. Recovery · retained live volume': '7. Wiederherstellung · erhaltenes Live-Volume',
  'A retained filesystem, matching saved configuration, image/source manifest and accepted host-tools checkout.':
    'Ein erhaltenes Dateisystem, passende gespeicherte Konfiguration, Image-/Quellcode-Manifest und ein freigegebener Checkout der Host-Werkzeuge.',
  'The replacement host reuses the existing data and verifies the original runtime identities.':
    'Der Ersatzhost verwendet die vorhandenen Daten und prüft die ursprünglichen Laufzeitidentitäten.',
  '7.1 Working data and independent backups': '7.1 Arbeitsdaten und unabhängige Backups',
  'Choose local working data or an explicitly mounted live volume, and a separate backup target when needed.':
    'Wählen Sie lokale Arbeitsdaten oder ein ausdrücklich eingebundenes Live-Volume und bei Bedarf ein separates Backup-Ziel.',
  'Live paths, storage guards, certificate state and independent Seed media match your selected layout.':
    'Live-Pfade, Speicherschutz, Zertifikatszustand und unabhängige Seed-Medien entsprechen Ihrem gewählten Aufbau.',
  '7.2 Configuration and Seed recovery': '7.2 Konfigurations- und Seed-Wiederherstellung',
  'A completed verified Seed, matching private configuration, compatible GitLab image and fresh live storage.':
    'Ein abgeschlossener und geprüfter Seed, passende private Konfiguration, ein kompatibles GitLab-Image und neuer Live-Speicher.',
  'Service data is restored before writers start, then authenticated runtime and retained data are verified.':
    'Dienstdaten werden vor dem Start schreibender Dienste wiederhergestellt; anschließend werden authentifizierte Laufzeit und erhaltene Daten geprüft.',
  '8. Evolving a running system': '8. Ein laufendes System weiterentwickeln',
  'Accepted source, isolated candidate resources, representative existing state, a matching recovery checkpoint and promotion authority.':
    'Freigegebener Quellcode, isolierte Kandidatenressourcen, repräsentativer vorhandener Zustand, ein passender Wiederherstellungspunkt und Freigabebefugnis.',
  'A reviewed successor passes migration checks, is deliberately promoted and has verified recovery inputs.':
    'Ein geprüfter Nachfolger besteht die Migrationsprüfungen, wird bewusst freigegeben und verfügt über geprüfte Wiederherstellungsdaten.',
  '8.1 GitLab primary and GitHub mirror': '8.1 GitLab als Primärsystem und GitHub-Spiegel',
  'Choose the canonical GitLab project, resolve source history and prepare an existing optional GitHub mirror plus private credentials.':
    'Wählen Sie das kanonische GitLab-Projekt, klären Sie die Quellcodehistorie und bereiten Sie einen bestehenden optionalen GitHub-Spiegel sowie private Zugangsdaten vor.',
  'Reviewed merged code is mirrored while GitLab state and service-data recovery retain their separate contracts.':
    'Geprüfter, zusammengeführter Code wird gespiegelt; GitLab-Zustand und Dienstdaten-Wiederherstellung behalten ihre getrennten Zusagen.',
  '8.2 Initialize Wizard source': '8.2 Wizard-Quellcode initialisieren',
  'Matching System/Wizard versions, an owned managed Wizard scaffold and the prepared pinned source package.':
    'Passende System-/Wizard-Versionen, ein eigenes verwaltetes Wizard-Grundgerüst und das vorbereitete Quellcodepaket mit festgelegter Version.',
  'The exact source is explicitly imported without starting a pipeline or replacing the running interface.':
    'Der exakte Quellcode wird ausdrücklich importiert, ohne eine Pipeline zu starten oder die laufende Oberfläche zu ersetzen.',
  '8.3 Build and verify Wizard': '8.3 Wizard bauen und prüfen',
  'Imported Wizard source, matching controller recipe, registry and a trusted runner with sufficient build resources.':
    'Importierter Wizard-Quellcode, passendes Controller-Rezept, Registry und ein vertrauenswürdiger Runner mit ausreichenden Build-Ressourcen.',
  'Required build/browser evidence verifies an immutable candidate image without promoting Production.':
    'Die erforderlichen Build-/Browser-Nachweise bestätigen ein unveränderliches Kandidaten-Image, ohne Production zu aktualisieren.',
  '8.4 Wizard Review and Beta': '8.4 Wizard Review und Beta',
  'A verified candidate, reserved Review/Beta hosts, matching certificates and an explicitly provisioned helper.':
    'Ein geprüfter Kandidat, reservierte Review-/Beta-Hosts, passende Zertifikate und ein ausdrücklich bereitgestellter Helfer.',
  'Manual candidate environments can be deployed and removed without replacing the Production Wizard.':
    'Manuelle Kandidatenumgebungen können bereitgestellt und entfernt werden, ohne den Production-Wizard zu ersetzen.',
  '8.5 Wizard Production and rollback': '8.5 Wizard Production und Rollback',
  'Exact accepted candidate evidence, explicit promotion authority and a retained previous immutable image/checkpoint.':
    'Exakte freigegebene Kandidatennachweise, ausdrückliche Freigabebefugnis und das aufbewahrte vorherige unveränderliche Image mit Wiederherstellungspunkt.',
  'A reviewed plan switches the Wizard deliberately and preserves an inspectable rollback path.':
    'Ein geprüfter Plan schaltet den Wizard bewusst um und erhält einen überprüfbaren Rollback-Weg.',
  '8.6 Upgrade managed Wizard': '8.6 Verwalteten Wizard aktualisieren',
  'An owned managed project, accepted upgrade source, current repository head and a reserved CI slot.':
    'Ein eigenes verwaltetes Projekt, freigegebener Upgrade-Quellcode, aktueller Repository-Stand und ein reservierter CI-Slot.',
  'The reviewed migration preserves user changes and upgrades source or managed recipes through an ordinary merge request.':
    'Die geprüfte Migration erhält Benutzeränderungen und aktualisiert Quellcode oder verwaltete Rezepte über einen gewöhnlichen Merge Request.',
  '8.7 One source-primary repository': '8.7 Ein Repository als primäre Quelle',
  'An existing private Wizard source project, registry, native checks and retained ownership/recovery inputs.':
    'Ein bestehendes privates Wizard-Quellcodeprojekt, Registry, native Prüfungen und aufbewahrte Eigentums- und Wiederherstellungsdaten.',
  'One adopted repository supplies source, reviews, builds and immutable delivery evidence.':
    'Ein eingebundenes Repository liefert Quellcode, Reviews, Builds und unveränderliche Liefernachweise.',
  '8.8 Managed build reference': '8.8 Referenz zum verwalteten Build',
  'A supported imported Wizard source revision, matching managed recipe and trusted Docker build/browser runner.':
    'Eine unterstützte importierte Wizard-Quellcodeversion, ein passendes verwaltetes Rezept und ein vertrauenswürdiger Docker-Runner für Build und Browser.',
  "The recipe's activation, required gates, toolchain and trust-store contracts can be verified.":
    'Aktivierung, erforderliche Prüfschranken, Toolchain und Truststore-Zusagen des Rezepts lassen sich prüfen.',
  '9. Controller and recovery reference': '9. Controller- und Wiederherstellungsreferenz',
  "A clean accepted checkout, exact source/image identities, chosen persistence selector and the operation's private inputs.":
    'Ein sauberer freigegebener Checkout, exakte Quellcode-/Image-Identitäten, ein gewählter Persistenzselektor und die privaten Parameter des Vorgangs.',
  'You can select the documented controller install, initialization, promotion or recovery-export operation and verify its receipts.':
    'Sie können die dokumentierte Controller-Installation, Initialisierung, Freigabe oder den Wiederherstellungsexport wählen und die Belege prüfen.',
  '9.1 Component and platform checks': '9.1 Komponenten- und Plattformprüfungen',
  'An accepted checkout with exact submodules, Docker and the capacity/isolation required by the selected check.':
    'Ein freigegebener Checkout mit exakten Submodulen, Docker sowie die für die gewählte Prüfung benötigte Kapazität und Isolation.',
  'The applicable component or platform checks produce reproducible evidence with explicit live-test boundaries.':
    'Die passenden Komponenten- oder Plattformprüfungen erzeugen reproduzierbare Nachweise mit ausdrücklich festgelegten Grenzen für Live-Tests.',
  '9.2 Disposable platform acceptance': '9.2 Plattformabnahme in einer verwerfbaren Umgebung',
  'Trusted candidate code, an explicit capacity lease, isolated disposable state and required fixture/image inputs.':
    'Vertrauenswürdiger Kandidatencode, eine ausdrückliche Kapazitätsreservierung, isolierter verwerfbarer Zustand und erforderliche Testdaten-/Image-Parameter.',
  'The candidate is checked against declared startup, migration and recovery boundaries, with owned cleanup recorded.':
    'Der Kandidat wird anhand festgelegter Start-, Migrations- und Wiederherstellungsgrenzen geprüft; die zugehörige Bereinigung wird protokolliert.',
};

export default docs;
