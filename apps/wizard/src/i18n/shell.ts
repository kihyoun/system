const shell: Record<string, string> = {
  Overview: 'Übersicht',
  Privacy: 'Datenschutz',
  Imprint: 'Impressum',
  'Main navigation': 'Hauptnavigation',
  'Footer navigation': 'Fußnavigation',
  'Running versions': 'Laufende Versionen',
  'System Bootstrapper version': 'System-Bootstrapper-Version',
  'Wizard version': 'Wizard-Version',
  'Version unavailable': 'Version nicht verfügbar',
  Commit: 'Commit',
  Built: 'Erstellt',
  'Build ID': 'Build-ID',
  Language: 'Sprache',
  English: 'Englisch',
  German: 'Deutsch',
  Light: 'Hell',
  Dark: 'Dunkel',
  'System Bootstrapper Control Panel': 'System Bootstrapper Steuerzentrale',
  'System Bootstrapper on GitHub': 'System Bootstrapper auf GitHub',
  'open drawer': 'Serverleiste öffnen',
  'Open docs drawer': 'Handbuchleiste öffnen',
  'Close docs drawer': 'Handbuchleiste schließen',
  'Close server drawer': 'Serverleiste schließen',
  Server: 'Server',
  Add: 'Hinzufügen',
  'Edit connection': 'Verbindung bearbeiten',
  Connect: 'Verbinden',
  Disconnect: 'Trennen',
  'Not connected.': 'Nicht verbunden.',
  'Logged out.': 'Abgemeldet.',
  'Login successful.': 'Anmeldung erfolgreich.',
  'Last Login:': 'Letzte Anmeldung:',
  'System Bootstrapper · Open source': 'System Bootstrapper · Quelloffen',
  'System Bootstrapper is an open-source platform that brings your development tools together on your own server.':
    'System Bootstrapper ist eine Open-Source-Plattform, die deine Entwicklungswerkzeuge auf deinem eigenen Server zusammenbringt.',
  'Install System Bootstrapper': 'System Bootstrapper installieren',
  'How it works': 'So funktioniert’s',
  'Quick Install': 'Schnellinstallation',
  'Run this command in the terminal on your own Ubuntu host.':
    'Führe diesen Befehl im Terminal auf deinem eigenen Ubuntu-Host aus.',
  'Copy install command': 'Installationsbefehl kopieren',
  Copy: 'Kopieren',
  'Copied!': 'Kopiert!',
  'Could not copy. Select the command and copy it manually.':
    'Kopieren fehlgeschlagen. Markiere den Befehl und kopiere ihn manuell.',
  'Ubuntu 24.04 / 26.04 LTS · x86_64 · sudo · curl, Python 3 and internet · 8 GiB RAM · 40 GiB data + 1 GiB source · free ports 80/443.':
    'Ubuntu 24.04 / 26.04 LTS · x86_64 · sudo · curl, Python 3 und Internet · 8 GiB RAM · 40 GiB Daten + 1 GiB Quellcode · freie Ports 80/443.',
  'The installer downloads the tested public release and starts the initial Wizard. Downloads and service startup take time; continue setup in your browser.':
    'Das Installationsprogramm lädt die getestete öffentliche Version herunter und startet den ersten Wizard. Downloads und Dienststart benötigen Zeit; setze die Einrichtung im Browser fort.',
  'Fresh installations only. For DNS, public HTTPS or recovery, follow Docs.':
    'Nur für Neuinstallationen. Für DNS, öffentliches HTTPS oder Wiederherstellung folge der Dokumentation.',
  'Installation requirements and details': 'Voraussetzungen und Installationsdetails',
  'Getting Started guide': 'Anleitung für die ersten Schritte',
  'Full Docs': 'Vollständige Dokumentation',
  'Open Wizard': 'Wizard öffnen',
  'Read the handbook': 'Handbuch lesen',
  'Your tools. Your infrastructure.': 'Deine Werkzeuge. Deine Infrastruktur.',
  'Getting Started': 'Erste Schritte',
  'Prepare your platform': 'Bereite deine Plattform vor',
  'Start with an Ubuntu host and choose where to keep persistent service data. The handbook guides you through checkout, Docker and the first startup.':
    'Beginne mit einem Ubuntu-Host und wähle den Speicherort für persistente Dienstdaten. Das Handbuch führt dich durch Checkout, Docker und den ersten Start.',
  'Follow the handbook': 'Zum Handbuch',
  'Connect and configure': 'Verbinden und konfigurieren',
  'Open the Wizard and enter your Sync address and credentials. Fetch the saved settings, then review your services, domains and runner count.':
    'Öffne den Wizard und gib deine Sync-Adresse und Zugangsdaten ein. Rufe die gespeicherten Einstellungen ab und prüfe anschließend Dienste, Domains und die Anzahl der Runner.',
  'Read the connection guide': 'Verbindungsanleitung lesen',
  'Create your first project': 'Erstelle dein erstes Projekt',
  'Choose an application starter and configure its environments. Follow the build and test results before a deliberate production rollout.':
    'Wähle eine Anwendungsvorlage und konfiguriere ihre Umgebungen. Prüfe die Build- und Testergebnisse vor einem bewusst freigegebenen Production-Rollout.',
  'Explore application projects': 'Anwendungsprojekte entdecken',
  'Make room for your ideas': 'Schaffe Raum für deine Ideen',
  'Configure your toolchain.': 'Konfiguriere deine Werkzeuge.',
  'Manage GitLab, the registry, runner managers and service routing from one interface.':
    'Verwalte GitLab, die Registry, Runner-Manager und das Dienst-Routing über eine Oberfläche.',
  'Build and deliver applications.': 'Entwickle und veröffentliche Anwendungen.',
  'Start with React, Angular, a general web project or an empty repository, then work with editable source and CI.':
    'Beginne mit React, Angular, einem allgemeinen Webprojekt oder einem leeren Repository und arbeite anschließend mit bearbeitbarem Quellcode und CI.',
  'Keep a path back.': 'Halte einen Rückweg offen.',
  'Back up configuration separately and retain your persistent storage. Harvest and Seed provide service-data snapshots for recovery.':
    'Sichere die Konfiguration separat und bewahre deinen persistenten Speicher auf. Harvest und Seed stellen Schnappschüsse der Dienstdaten für die Wiederherstellung bereit.',
  'Understand persistence and recovery': 'Persistenz und Wiederherstellung verstehen',
  'Built to evolve': 'Für die Weiterentwicklung geschaffen',
  'The long-term goal is a platform that can build and validate its next generation. Today’s explicit Wizard source, build and promotion steps provide a foundation; complete autonomous renewal remains a vision.':
    'Das langfristige Ziel ist eine Plattform, die ihre nächste Generation selbst bauen und prüfen kann. Die heutigen expliziten Schritte für Wizard-Quellcode, Build und Freigabe schaffen dafür eine Grundlage; die vollständig autonome Erneuerung bleibt eine Vision.',
  'Explore the project and architecture': 'Projekt und Architektur entdecken',
  'This page describes how the Wizard handles information. The operator of each deployment is responsible for its hosting, connected services and any additional privacy information that applies to them.':
    'Diese Seite beschreibt, wie der Wizard mit Informationen umgeht. Der Betreiber der jeweiligen Installation ist für das Hosting, die verbundenen Dienste und die dafür geltenden ergänzenden Datenschutzhinweise verantwortlich.',
  'Operator and contact': 'Betreiber und Kontakt',
  'Loading published operator information…':
    'Veröffentlichte Betreiberinformationen werden geladen…',
  'Read the operator’s additional privacy notice':
    'Ergänzende Datenschutzhinweise des Betreibers lesen',
  'Information in your browser': 'Informationen in deinem Browser',
  'Configuration and Sync session tokens are held in the page’s memory. The Wizard does not store them in cookies, local storage or session storage. Navigation within the interface preserves your work; reloading the page resets that browser state. Open reads a file you choose locally, while Backup downloads a configuration file. Backups can contain credentials and other confidential settings.':
    'Konfiguration und Sync-Sitzungstoken bleiben im Arbeitsspeicher der Seite. Der Wizard speichert sie weder in Cookies noch im Local Storage oder Session Storage. Beim Wechsel zwischen Ansichten bleibt deine Arbeit erhalten; ein Neuladen der Seite setzt diesen Browserzustand zurück. Öffnen liest eine lokal ausgewählte Datei ein, während Sichern eine Konfigurationsdatei herunterlädt. Sicherungen können Zugangsdaten und andere vertrauliche Einstellungen enthalten.',
  'Your language preference is saved in local storage on this device.':
    'Deine Sprachauswahl wird im Local Storage auf diesem Gerät gespeichert.',
  'When you connect to an instance': 'Wenn du dich mit einer Instanz verbindest',
  'Connect sends your login details to the Sync address you select. Authenticated actions use session tokens: Fetch reads configuration, and Push sends your edited configuration to that instance. The instance can retain configuration on its persistent storage and create or update projects in its GitLab. Those services process the information needed for the actions you request.':
    'Verbinden sendet deine Zugangsdaten an die ausgewählte Sync-Adresse. Authentifizierte Aktionen verwenden Sitzungstoken: Abrufen liest die Konfiguration, und Übertragen sendet deine bearbeitete Konfiguration an diese Instanz. Die Instanz kann die Konfiguration auf ihrem persistenten Speicher ablegen und Projekte in ihrem GitLab erstellen oder aktualisieren. Diese Dienste verarbeiten die für deine angeforderten Aktionen erforderlichen Informationen.',
  'Hosting, access logs and external links': 'Hosting, Zugriffsprotokolle und externe Links',
  'The web server or reverse proxy receives connection details such as your IP address, request time and requested path, and may record them in access logs. The operator determines the log configuration and retention. Opening Privacy or Imprint loads the published operator information from this same website; it does not fetch the authenticated Sync configuration.':
    'Der Webserver oder Reverse Proxy empfängt Verbindungsdaten wie deine IP-Adresse, den Anfragezeitpunkt und den angeforderten Pfad und kann sie in Zugriffsprotokollen speichern. Der Betreiber legt die Protokollierung und Aufbewahrungsdauer fest. Beim Öffnen von Datenschutz oder Impressum werden die veröffentlichten Betreiberinformationen von dieser Website geladen; die authentifizierte Sync-Konfiguration wird dabei nicht abgerufen.',
  'Published access-log retention:': 'Veröffentlichte Aufbewahrungsdauer der Zugriffsprotokolle:',
  'The operator has not provided a deployment-specific access-log retention period here.':
    'Der Betreiber hat hier keine installationsspezifische Aufbewahrungsdauer für Zugriffsprotokolle angegeben.',
  'The interface includes no analytics or advertising trackers and loads its fonts from your device. GitHub and handbook links are ordinary external links; following one sends a request to that destination, whose own privacy information applies.':
    'Die Oberfläche enthält keine Analyse- oder Werbetracker und lädt Schriftarten von deinem Gerät. GitHub- und Handbuch-Links sind gewöhnliche externe Links. Wenn du ihnen folgst, wird eine Anfrage an das jeweilige Ziel gesendet; dort gelten dessen eigene Datenschutzhinweise.',
  'Additional information from the operator': 'Ergänzende Informationen des Betreibers',
  'Operator information for this deployment of System Bootstrapper.':
    'Betreiberinformationen für diese Installation von System Bootstrapper.',
  'System Bootstrapper is open-source software. Each deployment has its own operator; the software project does not supply a legal identity on that operator’s behalf.':
    'System Bootstrapper ist quelloffene Software. Jede Installation hat einen eigenen Betreiber; das Softwareprojekt stellt keine rechtliche Identität im Namen dieses Betreibers bereit.',
  'Example operator details. Some details still use setup examples; they do not establish this deployment’s legal identity. Replace or clear them in Wizard → General → Website.':
    'Beispielhafte Betreiberangaben. Einige Angaben verwenden noch Einrichtungsbeispiele; sie belegen nicht die rechtliche Identität dieser Installation. Ersetze oder lösche sie unter Wizard → Allgemein → Website.',
  'Contact:': 'Kontakt:',
  'The operator has not yet published contact details through this interface. The operator of this deployment is responsible for providing the applicable operator, contact and legal information.':
    'Der Betreiber hat über diese Oberfläche noch keine Kontaktdaten veröffentlicht. Der Betreiber dieser Installation ist für die Bereitstellung der erforderlichen Betreiber-, Kontakt- und rechtlichen Informationen verantwortlich.',
};

export default shell;
