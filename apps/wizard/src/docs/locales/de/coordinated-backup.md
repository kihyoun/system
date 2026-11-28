# Gemeinsame Seed- und Konfigurationssicherung

Im authentifizierten Wizard **Gemeinsame Sicherung** öffnen und ausdrücklich
**Seed und Konfiguration sichern** starten. Der Ablauf prüft Backup-Dateisystem,
Mount-Identität und freien Speicher über den nativen Harvest-Einstieg, bevor
Dienste angehalten werden. Ein fehlendes oder falsches Medium ist ein Fehler;
es wird kein Ersatzverzeichnis auf dem Systemlaufwerk angelegt. Der Normalbetrieb
verwendet weiterhin den unabhängig ausgewählten Live-Speicher.

## Zwei Wiederherstellungseingaben

Der fertige Seed verbleibt unter `SEED_DIR/snapshots/<generation>` auf dem
gewählten externen Medium. Der Link `current` wählt den jüngsten fertigen Snapshot.
Der Wizard bietet die gewöhnliche Konfigurationssicherung `bootstrapper.zip` als
separaten authentifizierten Download an. Sie enthält Einstellungen und Geheimnisse;
sie muss sicher und unabhängig vom gesicherten Server aufbewahrt werden. Eine
temporäre Serverkopie ermöglicht weitere Downloadversuche und darf niemals die
einzige verlässliche Kopie sein. Fertige Downloads verbleiben im privaten
Konfigurationsverzeichnis des Servers, bis der Betreiber sie ausdrücklich löscht.
Aktive Vorgänge und ihre Sperren dürfen nicht zur Speicherbereinigung entfernt werden.

Die normalen versionierten Wiederherstellungsmetadaten in `bootstrapper.json` und
`recovery.json` enthalten die genaue Seed-Generation, den SHA-256 der Manifestdatei,
die native Abschlusszeit, GitLab-Image-Identität, Konfigurationserfassungszeit und
SHA-256 jeder erfassten ENV-Datei. Diese Angaben vor einer Wiederherstellung mit
dem aufbewahrten Seed-Manifest und den ZIP-Einträgen vergleichen. Der ZIP-Download
hat zusätzlich einen angezeigten SHA-256. Konfigurationsgeheimnisse und
Konfigurationsdateien werden nicht in das Seed-Manifest übernommen.

Wenn der verwaltete Wizard eine ausdrückliche System-Beta-Bindung hat, enthält
das koordinierte ZIP auch die Freigabe für genau diesen Kandidaten und ihren
SHA-256-Prüfwert. Wählen Sie für die native Wiederherstellung das
vertrauenswürdige ZIP und den darin angegebenen Seed. Vor dem Einspielen prüft
die Wiederherstellung die Bindung anhand des gespeicherten Wizard-Projekts und
seiner Beta-Reservierung. Eine abweichende Bindung auf dem Ersatzsystem stoppt
den Import. Ältere Sicherungen ohne diesen Eintrag bleiben verwendbar. Wird
eine neue Bindung benötigt, planen und bestätigen Sie diese über den üblichen
System-Beta-Ablauf. Das Öffnen oder Übertragen einer Konfiguration im Wizard
erteilt diese Freigabe nicht.

Meldet die Sicherung `invalid-system-beta-backup-binding`, prüfen Sie die
gespeicherte Reservierung und den Kandidaten mit den Planungswerkzeugen für
System Beta. Enthält eine ältere Bindung zusätzliche Felder, erstellen Sie
einen neuen Plan mit den dokumentierten Kandidatenfeldern. Prüfen Sie die
Identität des Kandidaten und wenden Sie den Plan nach den üblichen Beta-Regeln
an, bevor Sie die koordinierte Sicherung wiederholen.

## Host-CLI

Führen Sie die Befehle auf dem Host mit der registrierten CLI-Installation aus.
CLI-Start und Wizard starten denselben authentifizierten Vorgang.

```bash
sudo system-bootstrapper backup --wait
sudo system-bootstrapper backup status OPERATION_ID --json
sudo system-bootstrapper backup export OPERATION_ID --output /absolute/private/bootstrapper.zip
```

Ohne `--wait` wird der Auftrag eingereicht und die Vorgangs-ID sofort ausgegeben.
Wenn Sie die CLI-Statusanzeige oder den Wizard schließen, läuft der native Helfer
weiter. `backup status` ohne ID zeigt den letzten Vorgang. Wenn die Einreichung
nicht bestätigt werden kann, prüfen Sie den letzten Vorgang vor einem neuen Start.

Der Export prüft die benannte Generation auf dem ausgewählten eingehängten
Medium und schreibt ZIP und Deskriptor in ein von Ihnen vorbereitetes privates
Verzeichnis. Das Beispiel schreibt `bootstrapper.zip` und
`bootstrapper.zip.json`. Die Dateien enthalten die ZIP beziehungsweise
die Generation und die Prüfsummen. Nach einem unterbrochenen Export kann derselbe
Zielort verwendet werden, wenn die vorhandene ZIP exakt übereinstimmt. Wählen Sie
einen neuen Zielort, wenn eine vorhandene Datei abweicht. Bewahren Sie den physischen
Seed unabhängig auf.

Mit `--json` erhalten Sie strukturierte Status-, Export- oder Fortschrittsdaten
für `backup --wait`, `restore` oder `upgrade`. Beachten Sie die Phase und die
verstrichene Zeit. Native Restore-Diagnosen gehen im JSON-Modus an die Standardfehlerausgabe.

## Fortschritt und Fehler

Die globale Speichersperre und die Konfigurationshelfersperre verhindern gleichzeitige
Konfigurationsänderungen während Erfassung, Harvest und Export. Auch die
Zertifikatssperre umfasst Erfassung und Harvest. Die ZIP verwendet das normale
Wizard-Modell und dessen ZIP-Exporter und bewahrt die exakt erfassten Haupt- und
Projekt-ENV-Bytes. Ungespeicherte Browseränderungen werden nicht exportiert.
Harvest führt weiterhin seine vorgeschriebenen Prüfungen der kalten Sicherung aus
und setzt GitLab nach Abschluss oder behandeltem Fehler fort. Es werden keine
Pipeline und keine automatische Wiederherstellungsprobe gestartet.

Beim Öffnen zeigt der Wizard den letzten gespeicherten Vorgang mit Phase und
verstrichener Zeit auch in einem anderen Browser an. Bestätigen Sie nach dem
Download, dass Sie die ZIP sicher gespeichert haben. Der native Helfer kann
beide Bestandteile prüfen, aber nicht bestätigen, dass der Browser die ZIP
gespeichert hat. Bewahren Sie beide Wiederherstellungseingaben unabhängig auf.

Ein Harvest-Fehler erhält den vorherigen fertigen Seed. Wurde ein neuer Seed fertig,
aber der Export schlug fehl, ist das Ergebnis teilweise abgeschlossen und nennt
die neue Generation. Eine ältere ZIP wird nicht als passend bezeichnet. Fehler
beheben und den Vorgang wiederholen. Nach einem fehlgeschlagenen Browserdownload
kann die gespeicherte ZIP erneut heruntergeladen werden. Bei ungewissem Helferabschluss
oder Dienstneustart zuerst den nativen Vorgang und verbleibende Sperren prüfen.
Aktive Sperren niemals entfernen, Zwischenverzeichnisse nicht freigeben und
unbestätigte Vorgänge nicht als abgeschlossen bezeichnen.

Trennen Sie das Backup-Medium erst, wenn Helferabschluss und GitLab-Fortsetzung
bestätigt sind. Prüfen Sie bei unklarem Abschluss zuerst die verbleibenden
Sperren. Nach einem späteren Bereinigungsfehler kann eine geprüfte ZIP weiterhin
heruntergeladen werden.

Die Vorgabe `SEED_RETENTION=all` bewahrt abgeschlossene Generationen auf.
Mit `SEED_RETENTION=1` kann eine spätere vollständige und bestätigte Sicherung
ältere berechtigte Seed-Generationen auslaufen lassen. Geschützte, teilweise
abgeschlossene und ungeprüfte Generationen bleiben erhalten. Bei einem
abgelaufenen Paar bleibt die separate Konfigurations-ZIP verfügbar, der passende
Seed auf diesem Medium jedoch nicht. Siehe [Seed-Integrität und Aufbewahrung](RECOVERY_CONTRACT.md#seed-integrity-and-retention).

## Kompatibilität und Wiederherstellung

Restore prüft eine gepaarte ZIP anhand ihrer benannten Generation, bevor es
Live-Daten importiert oder schreibt. Eine neuere Generation am aktuellen
Link ändert diese Zuordnung nicht. Gewöhnliches Öffnen, Backup, Push und Fetch sowie separates Harvest und Restore
behalten ihr bisheriges Verhalten. Alte Backups ohne Paarmetadaten bleiben mit
dem bisherigen manuellen Abgleich nutzbar. Das Öffnen einer gepaarten JSON-Sicherung
bewahrt historische Metadaten als ungeprüften Nachweis und entfernt deren behauptete
Seed-Zuordnung. Bearbeiten und erneutes Exportieren erzeugen kein neues Sicherungspaar.

Dem [Wiederherstellungsvertrag](RECOVERY_CONTRACT.md) mit passendem fertigem Seed,
Konfigurations-ZIP, kompatiblen Wiederherstellungswerkzeugen und frisch bezogenen
Quellen folgen. Ein passender Prüfsummenwert belegt Zuordnung und Integrität,
aber erteilt keine automatische Wiederherstellungserlaubnis und beweist nicht,
dass Image-Inhalte unabhängig verfügbar sind.
