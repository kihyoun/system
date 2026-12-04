// Exact public native-operation messages only; unknown diagnostics remain verbatim.
const messages: [string, string, string][] = [
  [
    'The CLI build profile requires matching source files. Use the source migration first.',
    'Das CLI-Buildprofil benötigt passende Quelldateien. Führe zuerst die Quellmigration aus.',
    'CLI 빌드 프로필에는 일치하는 소스 파일이 필요합니다. 먼저 소스 마이그레이션을 수행하세요.',
  ],
  [
    'Versioned source producer requires its matching CLI package.',
    'Der versionierte Quellproduzent benötigt sein passendes CLI-Paket.',
    '버전이 지정된 소스 생성자에는 일치하는 CLI 패키지가 필요합니다.',
  ],
  [
    'Source CLI requires its matching versioned recipe.',
    'Die Quell-CLI benötigt ihr passendes versioniertes Rezept.',
    '소스 CLI에는 일치하는 버전별 레시피가 필요합니다.',
  ],
  [
    'Source CLI companion does not match its source-bound package.',
    'Das begleitende CLI-Artefakt stimmt nicht mit seinem quellgebundenen Paket überein.',
    'CLI 동반 아티팩트가 소스에 연결된 패키지와 일치하지 않습니다.',
  ],
  [
    'Historical source snapshots cannot select a CLI companion.',
    'Historische Quell-Snapshots können kein begleitendes CLI-Artefakt auswählen.',
    '이전 소스 스냅샷에서는 CLI 동반 아티팩트를 선택할 수 없습니다.',
  ],
  [
    'CLI companion export requires the shared source layout.',
    'Der Export des begleitenden CLI-Artefakts benötigt das gemeinsame Quelllayout.',
    'CLI 동반 아티팩트를 내보내려면 공유 소스 구조가 필요합니다.',
  ],
  [
    'CLI companion differs from the committed System source.',
    'Das begleitende CLI-Artefakt weicht vom committeten System-Quellstand ab.',
    'CLI 동반 아티팩트가 커밋된 System 소스와 다릅니다.',
  ],
  [
    'Derived CLI companion must not be committed into its own source.',
    'Das abgeleitete CLI-Artefakt darf nicht in seine eigene Quelle committet werden.',
    '파생된 CLI 동반 아티팩트를 자체 소스에 커밋하면 안 됩니다.',
  ],
  [
    'Versioned source producer does not match its exact runtime.',
    'Der versionierte Quellproduzent stimmt nicht mit seiner exakten Laufzeit überein.',
    '버전이 지정된 소스 생성자가 해당 런타임과 정확히 일치하지 않습니다.',
  ],
  [
    'System and Wizard use one shared source. Optional Beta uses an accepted System candidate; Production promotion is explicit.',
    'System und Wizard verwenden eine gemeinsame Quelle. Optionale Beta nutzt einen akzeptierten System-Kandidaten; Production wird ausdrücklich freigegeben.',
    'System과 Wizard는 하나의 공유 소스를 사용합니다. 선택적 Beta는 승인된 System 후보를 사용하며 Production 승격은 명시적으로 승인합니다.',
  ],
  [
    'System Review setup is retired. Configure optional System Beta.',
    'System-Review-Einrichtung entfällt. Konfiguriere optionale System-Beta.',
    'System Review 설정은 폐지되었습니다. 선택적 System Beta를 설정하세요.',
  ],
  ['Configure System Beta', 'System-Beta einrichten', 'System Beta 설정'],
  ['Shared System source project', 'Gemeinsames System-Quellprojekt', '공유 System 소스 프로젝트'],
  ['Reserved Beta URL', 'Reservierte Beta-URL', '예약된 Beta URL'],
  [
    'Legacy preview settings are retained for backup and owned cleanup. Select explicit Beta migration to configure the shared System source.',
    'Alte Vorschauwerte bleiben für Sicherung und eigene Bereinigung erhalten. Wähle ausdrücklich die Beta-Migration zur gemeinsamen System-Quelle.',
    '기존 미리보기 설정은 백업과 소유권 정리를 위해 유지됩니다. 공유 System 소스를 설정하려면 Beta 전환을 명시적으로 선택하세요.',
  ],
  [
    'Legacy setup is retained. Inspect uncertain operations and stop owned old resources before explicitly configuring System Beta.',
    'Die alte Einrichtung bleibt erhalten. Prüfe unklare Vorgänge und stoppe eigene Altressourcen, bevor du System-Beta ausdrücklich einrichtest.',
    '기존 설정은 유지됩니다. System Beta를 명시적으로 설정하기 전에 불확실한 작업을 검사하고 소유한 기존 리소스를 중지하세요.',
  ],
  [
    'Explicitly migrate legacy desired settings to System Beta. Review values are not Beta settings.',
    'Migriere alte gewünschte Einstellungen ausdrücklich zu System-Beta. Review-Werte sind keine Beta-Einstellungen.',
    '기존 희망 설정을 System Beta로 명시적으로 전환하세요. Review 값은 Beta 설정이 아닙니다.',
  ],
  [
    'Explicitly migrate legacy desired settings to System Beta.',
    'Migriere alte gewünschte Einstellungen ausdrücklich zu System-Beta.',
    '기존 희망 설정을 System Beta로 명시적으로 전환하세요.',
  ],
  [
    'Select the existing shared System project. System Review is retired; retained old settings require explicit migration.',
    'Wähle das bestehende gemeinsame System-Projekt. System-Review entfällt; aufbewahrte Altwerte erfordern eine ausdrückliche Migration.',
    '기존 공유 System 프로젝트를 선택하세요. System Review는 폐지되었으며 보관된 기존 설정은 명시적으로 전환해야 합니다.',
  ],
  [
    'An online Docker runner with source access is required.',
    'Ein verfügbarer Docker-Runner mit Quellzugriff ist erforderlich.',
    '소스 접근 권한이 있는 온라인 Docker Runner가 필요합니다.',
  ],
  [
    'Protect the shared System default branch.',
    'Schütze den Standardbranch des gemeinsamen Systems.',
    '공유 System 기본 브랜치를 보호하세요.',
  ],
  [
    'Unsupported System source layout.',
    'Das Quelllayout des Systems wird nicht unterstützt.',
    '지원하지 않는 System 소스 레이아웃입니다.',
  ],
  [
    'The selected System source must contain the regular Wizard tree at its declared path.',
    'Die gewählte Systemquelle muss den regulären Wizard-Baum am angegebenen Pfad enthalten.',
    '선택한 System 소스의 지정된 경로에 일반 Wizard 트리가 있어야 합니다.',
  ],
  [
    'The selected System source must contain the regular Wizard tree.',
    'Die gewählte System-Quelle muss den regulären Wizard-Baum enthalten.',
    '선택한 System 소스에는 일반 Wizard 트리가 있어야 합니다.',
  ],
  [
    'Provide desired Beta settings and the exact preflight hash.',
    'Gib die gewünschten Beta-Einstellungen und den exakten Vorprüfungshash an.',
    '원하는 Beta 설정과 정확한 사전 검사 해시를 제공하세요.',
  ],
  [
    'Explicitly migrate old preview settings before configuring System Beta.',
    'Migriere alte Vorschauwerte ausdrücklich vor der System-Beta-Einrichtung.',
    'System Beta 설정 전에 기존 미리보기 설정을 명시적으로 전환하세요.',
  ],
  [
    'Inspect the unfinished legacy setup and its owned leases before migration.',
    'Prüfe die unvollständige alte Einrichtung und ihre eigenen Reservierungen vor der Migration.',
    '전환 전에 미완료 기존 설정과 해당 소유 예약을 검사하세요.',
  ],
  [
    'Complete managed Wizard registration first.',
    'Schließe zuerst die verwaltete Wizard-Registrierung ab.',
    '먼저 관리형 Wizard 등록을 완료하세요.',
  ],
  [
    'Stop and clean exactly owned old environments before changing the reservation. Preserve generation history.',
    'Stoppe und bereinige exakt eigene Altumgebungen vor Änderung der Reservierung. Bewahre die Generationshistorie.',
    '예약을 변경하기 전에 정확히 소유한 기존 환경을 중지하고 정리하세요. 세대 이력을 보존하세요.',
  ],
  [
    'Provision an immutable System helper and canonical controller.',
    'Stelle einen unveränderlichen System-Helfer und den kanonischen Controller bereit.',
    '변경 불가능한 System 도우미와 정식 컨트롤러를 준비하세요.',
  ],
  [
    'Optional Beta is reserved. Explicitly bind one accepted System candidate, then deploy or stop its existing image. No extra build is started.',
    'Optionale Beta ist reserviert. Binde ausdrücklich einen akzeptierten System-Kandidaten und stelle sein vorhandenes Image bereit oder stoppe es. Kein zusätzlicher Build startet.',
    '선택적 Beta가 예약되었습니다. 승인된 System 후보를 명시적으로 연결한 후 기존 이미지를 배포하거나 중지하세요. 추가 빌드는 시작하지 않습니다.',
  ],
  [
    'Shared source identity or canonical namespace changed.',
    'Gemeinsame Quellidentität oder kanonischer Namensraum wurde geändert.',
    '공유 소스 식별자 또는 정식 네임스페이스가 변경되었습니다.',
  ],
  [
    'Beta is reserved. Start the manual job in the merge request pipeline. For a default-branch candidate, bind it before starting the job.',
    'Beta ist reserviert. Starte den manuellen Job in der Merge-Request-Pipeline. Binde einen Kandidaten aus dem Standardbranch vor dem Jobstart.',
    'Beta가 예약되었습니다. 병합 요청 파이프라인에서 수동 작업을 시작하세요. 기본 브랜치의 후보는 작업을 시작하기 전에 연결하세요.',
  ],
  [
    'Shared source identity or selected namespace changed.',
    'Die Identität der gemeinsamen Quelle oder der ausgewählte Namensraum hat sich geändert.',
    '공유 소스의 식별자 또는 선택한 네임스페이스가 변경되었습니다.',
  ],
  [
    'Configuration changed; refresh preflight.',
    'Konfiguration geändert; erneuere die Vorprüfung.',
    '설정이 변경되었습니다. 사전 검사를 새로 실행하세요.',
  ],
  [
    'Shared source, DNS and TLS verified. Confirm to reserve optional Beta; no project, pipeline or build is created.',
    'Gemeinsame Quelle, DNS und TLS geprüft. Bestätige die optionale Beta-Reservierung; kein Projekt, Pipeline oder Build wird erstellt.',
    '공유 소스, DNS 및 TLS를 확인했습니다. 선택적 Beta 예약을 확인하세요. 프로젝트, 파이프라인 또는 빌드는 생성하지 않습니다.',
  ],
  [
    'Refresh Beta preflight before confirmation.',
    'Erneuere die Beta-Vorprüfung vor Bestätigung.',
    '확인 전에 Beta 사전 검사를 새로 실행하세요.',
  ],
  [
    'Source or configuration changed; refresh Beta preflight.',
    'Quelle oder Konfiguration geändert; erneuere die Beta-Vorprüfung.',
    '소스 또는 설정이 변경되었습니다. Beta 사전 검사를 새로 실행하세요.',
  ],
  [
    'Configuration changed before reservation.',
    'Konfiguration vor Reservierung geändert.',
    '예약 전에 설정이 변경되었습니다.',
  ],
  [
    'Optional after Quickstart: prepare GitLab, its registry, an online Docker runner, DNS and exact-host HTTPS certificates first. Production keeps its accepted public release. Select an existing shared System source. Beta reuses an accepted System candidate without an additional build.',
    'Optional nach Quickstart: Bereite GitLab, Registry, Docker-Runner, DNS und exakte HTTPS-Zertifikate vor. Production behält die akzeptierte Version. Wähle eine gemeinsame System-Quelle. Beta verwendet einen akzeptierten Kandidaten ohne zusätzlichen Build.',
    'Quickstart 후 선택 사항: 먼저 GitLab, 레지스트리, 온라인 Docker Runner, DNS와 정확한 호스트 HTTPS 인증서를 준비하세요. Production은 승인된 공개 릴리스를 유지합니다. 기존 공유 System 소스를 선택하세요. Beta는 추가 빌드 없이 승인된 System 후보를 재사용합니다.',
  ],

  [
    'Complete General configuration and managed Wizard registration first.',
    'Schließe zuerst die allgemeinen Einstellungen und die Registrierung des verwalteten Wizards ab.',
    '먼저 일반 설정과 관리형 Wizard 등록을 완료하세요.',
  ],
  [
    'Configure TLS GitLab, its registry and runners before development previews.',
    'Konfiguriere vor Entwicklungsvorschauen GitLab mit TLS, dessen Registry und die Runner.',
    '개발 미리보기 전에 TLS GitLab, 해당 레지스트리 및 Runner를 설정하세요.',
  ],
  [
    'Provision the reviewed immutable System helper and canonical controller before preview setup.',
    'Stelle vor der Vorschau-Einrichtung den geprüften unveränderlichen System-Helfer und den kanonischen Controller bereit.',
    '미리보기 설정 전에 검토된 불변 System 도우미와 정식 컨트롤러를 준비하세요.',
  ],
  [
    'Existing managed source history requires its native adoption/upgrade path; initial setup never replaces it.',
    'Vorhandene verwaltete Quellhistorie benötigt ihren nativen Übernahme-/Upgrade-Pfad; die Ersteinrichtung ersetzt sie niemals.',
    '기존 관리형 소스 이력에는 네이티브 채택/업그레이드 절차가 필요합니다. 초기 설정은 이를 대체하지 않습니다.',
  ],
  [
    'A different setup is already reserved. Inspect its recorded source projects before changing intent.',
    'Eine andere Einrichtung ist bereits reserviert. Prüfe ihre aufgezeichneten Quellprojekte, bevor du die gewünschte Einrichtung änderst.',
    '다른 설정이 이미 예약되어 있습니다. 원하는 설정을 바꾸기 전에 기록된 소스 프로젝트를 확인하세요.',
  ],
  [
    'The recorded setup mutation has no confirmed completion. Inspect its exact operation and retained leases before resuming.',
    'Der Abschluss der aufgezeichneten Einrichtungsänderung ist unbestätigt. Prüfe vor dem Fortsetzen den exakten Vorgang und die beibehaltenen Reservierungen.',
    '기록된 설정 변경의 완료가 확인되지 않았습니다. 재개 전에 정확한 작업과 유지된 임대를 확인하세요.',
  ],
  [
    'Production configuration changed during setup. Inspect the saved operation before repairing it.',
    'Die Production-Konfiguration wurde während der Einrichtung geändert. Prüfe vor einer Reparatur den gespeicherten Vorgang.',
    '설정 중 Production 구성이 변경되었습니다. 복구하기 전에 저장된 작업을 확인하세요.',
  ],
  [
    'Use the native manual Deploy/Stop jobs. Setup does not deploy a preview or promote Production.',
    'Verwende die nativen manuellen Deploy-/Stop-Jobs. Die Einrichtung stellt keine Vorschau bereit und gibt nichts für Production frei.',
    '네이티브 수동 Deploy/Stop 작업을 사용하세요. 설정은 미리보기를 배포하거나 Production을 승격하지 않습니다.',
  ],
  [
    'The configured canonical source binding is missing or stale. Run explicit preflight and inspect the native setup/repair path.',
    'Die konfigurierte kanonische Quellbindung fehlt oder ist veraltet. Starte die Vorprüfung ausdrücklich und prüfe den nativen Einrichtungs-/Reparaturpfad.',
    '구성된 정식 소스 연결이 없거나 오래되었습니다. 사전 검사를 명시적으로 실행하고 네이티브 설정/복구 절차를 확인하세요.',
  ],
  [
    'The configured canonical Wizard receipt is missing or invalid. Use explicit native setup/repair after inspecting ownership.',
    'Der konfigurierte kanonische Wizard-Nachweis fehlt oder ist ungültig. Prüfe die Eigentümerschaft und verwende danach die ausdrückliche native Einrichtung/Reparatur.',
    '구성된 정식 Wizard 기록이 없거나 잘못되었습니다. 소유권을 확인한 뒤 명시적인 네이티브 설정/복구를 사용하세요.',
  ],
  [
    'Setup mutation completion is unconfirmed. Inspect the exact recorded operation and retained leases before any resumption.',
    'Der Abschluss der Einrichtungsänderung ist unbestätigt. Prüfe vor jedem Fortsetzen den exakt aufgezeichneten Vorgang und die beibehaltenen Reservierungen.',
    '설정 변경의 완료가 확인되지 않았습니다. 재개하기 전에 기록된 정확한 작업과 유지된 임대를 확인하세요.',
  ],
  [
    'Optional development previews require ready GitLab, registry, runners, DNS and certificates. Importing saved settings never starts setup.',
    'Optionale Entwicklungsvorschauen benötigen betriebsbereites GitLab, Registry, Runner, DNS und Zertifikate. Das Importieren gespeicherter Einstellungen startet niemals die Einrichtung.',
    '선택적 개발 미리보기에는 준비된 GitLab, 레지스트리, Runner, DNS 및 인증서가 필요합니다. 저장된 설정을 가져와도 설정 작업은 시작되지 않습니다.',
  ],
  [
    'Provide desired preview settings only.',
    'Gib nur die gewünschten Vorschau-Einstellungen an.',
    '원하는 미리보기 설정만 제공하세요.',
  ],
  [
    'Configuration changed during preflight. Review a fresh setup plan.',
    'Die Konfiguration wurde während der Vorprüfung geändert. Prüfe einen neuen Einrichtungsplan.',
    '사전 검사 중 구성이 변경되었습니다. 새 설정 계획을 검토하세요.',
  ],
  [
    'DNS, exact-host certificates, source availability and runner access checked. Confirm setup to import source and start its native push pipeline. Builds and browser checks take additional time.',
    'DNS, Zertifikate für die exakten Hosts, Quellverfügbarkeit und Runner-Zugriff wurden geprüft. Bestätige die Einrichtung, um den Quellcode zu importieren und dessen native Push-Pipeline zu starten. Builds und Browserprüfungen benötigen zusätzliche Zeit.',
    'DNS, 정확한 호스트의 인증서, 소스 가용성 및 Runner 접근을 확인했습니다. 설정을 확인하면 소스를 가져오고 네이티브 푸시 파이프라인을 시작합니다. 빌드와 브라우저 검사에는 추가 시간이 걸립니다.',
  ],
  [
    'Confirm desired settings and their exact preflight hash.',
    'Bestätige die gewünschten Einstellungen und ihren exakten Vorprüfungshash.',
    '원하는 설정과 그에 해당하는 정확한 사전 검사 해시를 확인하세요.',
  ],
  [
    'Run preflight again before confirming this setup.',
    'Führe die Vorprüfung erneut aus, bevor du diese Einrichtung bestätigst.',
    '이 설정을 확인하기 전에 사전 검사를 다시 실행하세요.',
  ],
  [
    'Another project operation is running. Wait and refresh setup.',
    'Ein anderer Projektvorgang läuft. Warte und aktualisiere die Einrichtung.',
    '다른 프로젝트 작업이 실행 중입니다. 기다린 뒤 설정을 새로고침하세요.',
  ],
  [
    'A storage, backup or GitLab upgrade operation is running. Wait before preview setup.',
    'Ein Speicher-, Sicherungs- oder GitLab-Upgrade-Vorgang läuft. Warte mit der Vorschau-Einrichtung.',
    '저장소, 백업 또는 GitLab 업그레이드 작업이 실행 중입니다. 미리보기 설정 전에 기다리세요.',
  ],
  [
    'A setup operation owns its lock. Inspect the exact recorded operation after an interruption before clearing its lock.',
    'Ein Einrichtungsvorgang hält seine Sperre. Prüfe nach einer Unterbrechung den exakt aufgezeichneten Vorgang, bevor du seine Sperre entfernst.',
    '설정 작업이 잠금을 소유하고 있습니다. 중단 후에는 잠금을 지우기 전에 기록된 정확한 작업을 확인하세요.',
  ],
  [
    'Wait for the current native default-branch push pipeline, then run preflight and resume. Existing projects require a normal source push; setup never fabricates a successful pipeline.',
    'Warte auf die aktuelle native Push-Pipeline des Standardzweigs, führe dann die Vorprüfung aus und setze fort. Bestehende Projekte benötigen einen normalen Quellcode-Push; die Einrichtung täuscht niemals eine erfolgreiche Pipeline vor.',
    '현재 네이티브 기본 브랜치 푸시 파이프라인을 기다린 뒤 사전 검사를 실행하고 재개하세요. 기존 프로젝트에는 정상적인 소스 푸시가 필요합니다. 설정은 성공한 파이프라인을 꾸며내지 않습니다.',
  ],
  [
    'The approved CI manifest is too large. Review it through the native source-primary tool.',
    'Das genehmigte CI-Manifest ist zu groß. Prüfe es mit dem nativen Source-Primary-Werkzeug.',
    '승인된 CI 매니페스트가 너무 큽니다. 네이티브 소스 우선 도구로 검토하세요.',
  ],
  [
    'Managed Wizard registration changed during setup. Preserve operator edits and inspect before repair.',
    'Die verwaltete Wizard-Registrierung wurde während der Einrichtung geändert. Bewahre Betreiberänderungen und prüfe den Zustand vor einer Reparatur.',
    '설정 중 관리형 Wizard 등록이 변경되었습니다. 운영자의 편집을 보존하고 복구 전에 확인하세요.',
  ],
  [
    'A different canonical Wizard source was adopted. Reconcile the selected setup.',
    'Eine andere kanonische Wizard-Quelle wurde übernommen. Gleiche die ausgewählte Einrichtung ab.',
    '다른 정식 Wizard 소스가 채택되었습니다. 선택한 설정을 조정하세요.',
  ],
  [
    'The canonical environment binding needs native repair.',
    'Die kanonische Umgebungsbindung benötigt eine native Reparatur.',
    '정식 환경 연결에 네이티브 복구가 필요합니다.',
  ],
  [
    'Production configuration changed during setup. Inspect before continuing.',
    'Die Production-Konfiguration wurde während der Einrichtung geändert. Prüfe sie vor dem Fortfahren.',
    '설정 중 Production 구성이 변경되었습니다. 계속하기 전에 확인하세요.',
  ],
  [
    'Canonical Review/Beta setup is ready. Use the native manual deploy and stop jobs after successful candidate checks. Production retains its accepted public release.',
    'Die kanonische Review-/Beta-Einrichtung ist bereit. Verwende nach erfolgreichen Kandidatenprüfungen die nativen manuellen Bereitstellungs- und Stopp-Jobs. Production behält die akzeptierte öffentliche Version.',
    '정식 Review/Beta 설정이 준비되었습니다. 후보 검사가 성공하면 네이티브 수동 배포 및 중지 작업을 사용하세요. Production은 승인된 공개 릴리스를 유지합니다.',
  ],
  [
    'Setup mutation completion is unconfirmed. Its exact live-state and preview leases remain held. Inspect the recorded operation before any resumption or targeted recovery.',
    'Der Abschluss der Einrichtungsänderung ist unbestätigt. Die exakten Live-Zustands- und Vorschau-Reservierungen bleiben gehalten. Prüfe den aufgezeichneten Vorgang vor jedem Fortsetzen oder einer gezielten Wiederherstellung.',
    '설정 변경의 완료가 확인되지 않았습니다. 정확한 라이브 상태 및 미리보기 임대가 유지됩니다. 재개하거나 대상을 지정해 복구하기 전에 기록된 작업을 확인하세요.',
  ],
  [
    'Setup lease ownership changed. No replacement lease was cleared; inspect the exact recorded operation.',
    'Die Eigentümerschaft der Einrichtungsreservierung hat sich geändert. Keine Ersatzreservierung wurde entfernt; prüfe den exakt aufgezeichneten Vorgang.',
    '설정 임대 소유권이 변경되었습니다. 대체 임대는 지우지 않았습니다. 기록된 정확한 작업을 확인하세요.',
  ],
  [
    'Setup lease ownership changed; inspection is required.',
    'Die Eigentümerschaft der Einrichtungsreservierung hat sich geändert; eine Prüfung ist erforderlich.',
    '설정 임대 소유권이 변경되었습니다. 확인이 필요합니다.',
  ],
  [
    'Setup lease cleanup could not be confirmed. Inspect the exact recorded operation; its preview lease was retained.',
    'Die Bereinigung der Einrichtungsreservierung konnte nicht bestätigt werden. Prüfe den exakt aufgezeichneten Vorgang; seine Vorschau-Reservierung wurde beibehalten.',
    '설정 임대 정리를 확인하지 못했습니다. 기록된 정확한 작업을 확인하세요. 미리보기 임대는 유지되었습니다.',
  ],
  [
    'Select a namespace and versioned desired preview settings.',
    'Wähle einen Namensraum und versionierte gewünschte Vorschau-Einstellungen.',
    '네임스페이스와 버전이 지정된 원하는 미리보기 설정을 선택하세요.',
  ],
  [
    'Select an exact source project and import mode.',
    'Wähle ein exaktes Quellprojekt und einen Importmodus.',
    '정확한 소스 프로젝트와 가져오기 모드를 선택하세요.',
  ],
  [
    'Use an explicit public HTTPS source or fork origin.',
    'Verwende eine ausdrücklich angegebene öffentliche HTTPS-Quelle oder Fork-Quelle.',
    '공개 HTTPS 소스 또는 포크 원본 주소를 명시하세요.',
  ],
  [
    'Use a public HTTPS Git origin without credentials or redirects. Import private sources separately and select the existing project.',
    'Verwende eine öffentliche HTTPS-Git-Quelle ohne Zugangsdaten oder Weiterleitungen. Importiere private Quellen separat und wähle das bestehende Projekt.',
    '자격 증명이나 리디렉션 없는 공개 HTTPS Git 원본 주소를 사용하세요. 비공개 소스는 별도로 가져온 뒤 기존 프로젝트를 선택하세요.',
  ],
  [
    'An existing source project does not accept a replacement origin.',
    'Ein vorhandenes Quellprojekt akzeptiert keine Ersatzquelle.',
    '기존 소스 프로젝트에는 대체 원본 주소를 지정할 수 없습니다.',
  ],
  [
    'Provide explicit HTTPS hosts and certificate paths.',
    'Gib HTTPS-Hosts und Zertifikatspfade ausdrücklich an.',
    'HTTPS 호스트와 인증서 경로를 명시하세요.',
  ],
  [
    'Use exact HTTPS hosts and certificate/key paths within /ssl.',
    'Verwende exakte HTTPS-Hosts und Zertifikats-/Schlüsselpfade innerhalb von /ssl.',
    '정확한 HTTPS 호스트와 /ssl 내부의 인증서/키 경로를 사용하세요.',
  ],
  [
    'Enable a unique Review host and select distinct source projects. Beta is optional.',
    'Aktiviere einen eindeutigen Review-Host und wähle unterschiedliche Quellprojekte. Beta ist optional.',
    '고유한 Review 호스트를 활성화하고 서로 다른 소스 프로젝트를 선택하세요. Beta는 선택 사항입니다.',
  ],
  [
    'Source transfer failed. Inspect project ownership and remote refs before explicitly resuming.',
    'Die Quellübertragung ist fehlgeschlagen. Prüfe vor dem ausdrücklichen Fortsetzen die Projekteigentümerschaft und die Remote-Referenzen.',
    '소스 전송에 실패했습니다. 명시적으로 재개하기 전에 프로젝트 소유권과 원격 참조를 확인하세요.',
  ],
  [
    'Use an anonymous HTTPS source repository on the standard TLS port.',
    'Verwende ein ohne Anmeldung erreichbares HTTPS-Quellrepository am Standard-TLS-Port.',
    '표준 TLS 포트에서 인증 없이 접근할 수 있는 HTTPS 소스 저장소를 사용하세요.',
  ],
  [
    'The source origin must resolve only to public network addresses.',
    'Die Quelladresse darf ausschließlich zu öffentlichen Netzwerkadressen auflösen.',
    '소스 원본 주소는 공개 네트워크 주소로만 해석되어야 합니다.',
  ],
  [
    'Use the configured TLS GitLab destination and a scoped temporary repository credential.',
    'Verwende das konfigurierte TLS-GitLab-Ziel und beschränkte temporäre Repository-Zugangsdaten.',
    '구성된 TLS GitLab 대상과 범위가 제한된 임시 저장소 자격 증명을 사용하세요.',
  ],
  [
    'Source CI producers differ from the accepted controller. No refs were pushed; use the explicit reviewed source-primary path.',
    'Die CI-Erzeuger der Quelle weichen vom akzeptierten Controller ab. Es wurden keine Referenzen gepusht; verwende den ausdrücklichen geprüften Source-Primary-Pfad.',
    '소스 CI 생성기가 승인된 컨트롤러와 다릅니다. 참조는 푸시하지 않았습니다. 명시적으로 검토된 소스 우선 절차를 사용하세요.',
  ],
  [
    'The source default branch changed or is unavailable. No refs were pushed; run preflight again.',
    'Der Standardzweig der Quelle hat sich geändert oder ist nicht verfügbar. Es wurden keine Referenzen gepusht; führe die Vorprüfung erneut aus.',
    '소스 기본 브랜치가 변경되었거나 사용할 수 없습니다. 참조는 푸시하지 않았습니다. 사전 검사를 다시 실행하세요.',
  ],
  [
    'Source transfer finished, but temporary checkout cleanup could not be verified.',
    'Die Quellübertragung ist abgeschlossen. Ob der temporäre Checkout entfernt wurde, ließ sich nicht bestätigen.',
    '소스 전송은 완료되었습니다. 임시 체크아웃이 삭제되었는지는 확인할 수 없습니다.',
  ],
  [
    'Import requires a bounded source repository with at least one branch.',
    'Der Import benötigt ein größenbegrenztes Quellrepository mit mindestens einem Zweig.',
    '가져오기에는 브랜치가 하나 이상 있고 정해진 범위 안에 있는 소스 저장소가 필요합니다.',
  ],
  [
    'The imported project contains changed or additional refs. Preserve operator edits and reconcile manually.',
    'Das importierte Projekt enthält geänderte oder zusätzliche Referenzen. Bewahre Betreiberänderungen und gleiche den Zustand manuell ab.',
    '가져온 프로젝트에 변경되거나 추가된 참조가 있습니다. 운영자의 편집을 보존하고 수동으로 조정하세요.',
  ],
  [
    'Preview setup GitLab request failed; verify readiness, permissions and the recorded operation.',
    'Die GitLab-Anfrage zur Vorschau-Einrichtung ist fehlgeschlagen; prüfe Bereitschaft, Berechtigungen und den aufgezeichneten Vorgang.',
    '미리보기 설정 GitLab 요청에 실패했습니다. 준비 상태, 권한 및 기록된 작업을 확인하세요.',
  ],
  [
    'The selected namespace is missing or inaccessible.',
    'Der ausgewählte Namensraum fehlt oder ist nicht zugänglich.',
    '선택한 네임스페이스가 없거나 접근할 수 없습니다.',
  ],
  [
    'Preview source ownership changed; existing operator projects are never overwritten.',
    'Die Eigentümerschaft der Vorschauquelle hat sich geändert; vorhandene Betreiberprojekte werden niemals überschrieben.',
    '미리보기 소스 소유권이 변경되었습니다. 기존 운영자 프로젝트는 절대 덮어쓰지 않습니다.',
  ],
  [
    'Selected preview source identity is invalid.',
    'Die Identität der ausgewählten Vorschauquelle ist ungültig.',
    '선택한 미리보기 소스 식별 정보가 올바르지 않습니다.',
  ],
  [
    'A preview setup variable conflicts with operator settings.',
    'Eine Variable der Vorschau-Einrichtung steht im Konflikt mit Betreibereinstellungen.',
    '미리보기 설정 변수가 운영자 설정과 충돌합니다.',
  ],
  [
    'An online Docker runner with wizard-source-primary access is required.',
    'Ein verfügbarer Docker-Runner mit wizard-source-primary-Zugriff ist erforderlich.',
    'wizard-source-primary 접근 권한이 있는 온라인 Docker Runner가 필요합니다.',
  ],
  [
    'The selected import project is occupied. Choose a new project or explicitly select an existing source.',
    'Das ausgewählte Importprojekt ist belegt. Wähle ein neues Projekt oder ausdrücklich eine vorhandene Quelle.',
    '선택한 가져오기 프로젝트가 이미 사용 중입니다. 새 프로젝트를 고르거나 기존 소스를 명시적으로 선택하세요.',
  ],
  [
    'Select an existing private source with its native CI and merge gates enabled.',
    'Wähle eine vorhandene private Quelle mit aktivierter nativer CI und aktivierten Merge-Schranken.',
    '네이티브 CI 및 병합 게이트가 활성화된 기존 비공개 소스를 선택하세요.',
  ],
  [
    'The selected source project has no online permitted Docker runner.',
    'Das ausgewählte Quellprojekt hat keinen verfügbaren zugelassenen Docker-Runner.',
    '선택한 소스 프로젝트에 허용된 온라인 Docker Runner가 없습니다.',
  ],
  [
    'Existing source identity or native merge gates changed.',
    'Die vorhandene Quellidentität oder die nativen Merge-Schranken haben sich geändert.',
    '기존 소스 식별 정보 또는 네이티브 병합 게이트가 변경되었습니다.',
  ],
  [
    'The selected project has no permitted online runner for its native checks.',
    'Das ausgewählte Projekt hat keinen zugelassenen verfügbaren Runner für seine nativen Prüfungen.',
    '선택한 프로젝트에 네이티브 검사를 실행할 수 있는 허용된 온라인 Runner가 없습니다.',
  ],
  [
    'Invalid preview evidence route.',
    'Ungültiger Pfad für den Vorschau-Nachweis.',
    '미리보기 증거 경로가 잘못되었습니다.',
  ],
  [
    'Selected System source identity changed.',
    'Die Identität der ausgewählten System-Quelle hat sich geändert.',
    '선택한 System 소스 식별 정보가 변경되었습니다.',
  ],
  [
    'Unsupported native preview setup action.',
    'Nicht unterstützte native Aktion zur Vorschau-Einrichtung.',
    '지원되지 않는 네이티브 미리보기 설정 작업입니다.',
  ],
  [
    'The accepted controller source snapshot lacks the native Wizard delivery producers.',
    'Im Quellschnappschuss des akzeptierten Controllers fehlen die nativen Wizard-Auslieferungserzeuger.',
    '승인된 컨트롤러 소스 스냅샷에 네이티브 Wizard 전달 생성기가 없습니다.',
  ],
  [
    'Native CI producer files differ from the accepted controller snapshot. Preserve the fork changes and use an explicitly reviewed native source-primary manifest instead of guided adoption.',
    'Die nativen CI-Erzeugerdateien weichen vom akzeptierten Controller-Schnappschuss ab. Bewahre die Fork-Änderungen und verwende statt der geführten Übernahme ein ausdrücklich geprüftes natives Source-Primary-Manifest.',
    '네이티브 CI 생성기 파일이 승인된 컨트롤러 스냅샷과 다릅니다. 포크 변경을 보존하고 안내형 채택 대신 명시적으로 검토된 네이티브 소스 우선 매니페스트를 사용하세요.',
  ],
  [
    'A GitLab upgrade is in progress. Wait before changing the platform.',
    'Ein GitLab-Upgrade läuft. Warte, bevor du die Plattform änderst.',
    'GitLab 업그레이드가 진행 중입니다. 플랫폼을 변경하기 전에 기다리세요.',
  ],
  [
    'A backup or recovery operation is in progress. Wait before changing the platform.',
    'Eine Sicherung oder Wiederherstellung läuft. Warte, bevor du die Plattform änderst.',
    '백업 또는 복구 작업이 진행 중입니다. 플랫폼을 변경하기 전에 기다리세요.',
  ],
  [
    'Wait for the current platform operation to finish.',
    'Warte, bis der aktuelle Plattformvorgang abgeschlossen ist.',
    '현재 플랫폼 작업이 끝날 때까지 기다리세요.',
  ],
  [
    'A different build recipe is reserved (Unknown reserved Wizard build recipe). Use a reviewed versioned recipe upgrade. For v7, recover the retained CLI package hash through the verified original-source upgrade plan.',
    'Ein anderes Buildrezept ist reserviert; das reservierte Wizard-Rezept ist unbekannt. Verwende ein geprüftes versioniertes Rezept-Upgrade. Stelle für v7 den gespeicherten CLI-Pakethash über den geprüften Upgradeplan der ursprünglich importierten Quellen wieder her.',
    '다른 빌드 레시피가 예약되어 있으며 예약된 Wizard 레시피를 확인할 수 없습니다. 검토된 버전별 레시피 업그레이드를 사용하세요. v7에서는 검증된 원본 소스 업그레이드 계획을 통해 보존된 CLI 패키지 해시를 복구하세요.',
  ],
  [
    'Invalid stored environment state.',
    'Der gespeicherte Umgebungszustand ist ungültig.',
    '저장된 환경 상태가 유효하지 않습니다.',
  ],
  [
    'Development preview setup status is unavailable.',
    'Der Status der Entwicklungsvorschau-Einrichtung ist nicht verfügbar.',
    '개발 미리보기 설정 상태를 확인할 수 없습니다.',
  ],
  [
    'Retain the accepted public release installation receipt and image selection before initial preview setup.',
    'Bewahre vor der ersten Vorschau-Einrichtung den Installationsnachweis der akzeptierten öffentlichen Version und die Bildauswahl auf.',
    '최초 미리보기 설정 전에 승인된 공개 릴리스 설치 기록과 이미지 선택을 보관하세요.',
  ],
  [
    'Retain the accepted public release selection and matching controller/Wizard installation receipt.',
    'Bewahre die Auswahl der akzeptierten öffentlichen Version und den passenden Controller-/Wizard-Installationsnachweis auf.',
    '승인된 공개 릴리스 선택과 일치하는 컨트롤러/Wizard 설치 기록을 보관하세요.',
  ],
  [
    'Provide an exact source-primary project, pipeline, helper and immutable image.',
    'Gib ein exaktes Source-Primary-Projekt, eine Pipeline, einen Helfer und ein unveränderliches Image an.',
    '정확한 소스 우선 프로젝트, 파이프라인, 도우미 및 불변 이미지를 제공하세요.',
  ],
  [
    'Select an explicit reviewed source-primary build profile.',
    'Wähle ausdrücklich ein geprüftes Source-Primary-Build-Profil.',
    '검토된 소스 우선 빌드 프로필을 명시적으로 선택하세요.',
  ],
  [
    'Applied source-primary receipt changed.',
    'Der angewendete Source-Primary-Nachweis hat sich geändert.',
    '적용된 소스 우선 기록이 변경되었습니다.',
  ],
  [
    'Production configuration changed after the binding refresh.',
    'Die Production-Konfiguration wurde nach der Aktualisierung der Bindung geändert.',
    '연결을 새로고침한 후 Production 구성이 변경되었습니다.',
  ],
  [
    'A source-primary CI update must retain its canonical repository identity.',
    'Eine Source-Primary-CI-Aktualisierung muss die kanonische Repository-Identität beibehalten.',
    '소스 우선 CI 업데이트는 정식 저장소 식별 정보를 유지해야 합니다.',
  ],
  [
    'Initial preview bootstrap requires the untouched managed Wizard registration.',
    'Die erste Vorschau-Initialisierung benötigt die unveränderte verwaltete Wizard-Registrierung.',
    '최초 미리보기 초기화에는 변경되지 않은 관리형 Wizard 등록이 필요합니다.',
  ],
  [
    'Initial preview bootstrap requires an explicit reviewed build profile.',
    'Die erste Vorschau-Initialisierung benötigt ein ausdrücklich gewähltes geprüftes Build-Profil.',
    '최초 미리보기 초기화에는 명시적으로 선택한 검토된 빌드 프로필이 필요합니다.',
  ],
  [
    'Stop and reconcile Review/Beta before reassignment.',
    'Stoppe Review/Beta vor der Neuzuweisung und gleiche ihren Zustand ab.',
    '재할당 전에 Review/Beta를 중지하고 상태를 조정하세요.',
  ],
  [
    'Previous managed Wizard ownership changed.',
    'Die Eigentümerschaft des bisherigen verwalteten Wizards hat sich geändert.',
    '이전 관리형 Wizard 소유권이 변경되었습니다.',
  ],
  [
    'Select the existing distinct source-primary project.',
    'Wähle das vorhandene separate Source-Primary-Projekt.',
    '기존의 별도 소스 우선 프로젝트를 선택하세요.',
  ],
  [
    'Invalid configured own registry.',
    'Die konfigurierte eigene Registry ist ungültig.',
    '구성된 자체 레지스트리가 잘못되었습니다.',
  ],
  [
    'Use an immutable image from the adopted project registry.',
    'Verwende ein unveränderliches Image aus der Registry des übernommenen Projekts.',
    '채택한 프로젝트 레지스트리의 불변 이미지를 사용하세요.',
  ],
  [
    'The source-primary default branch advanced.',
    'Der Source-Primary-Standardzweig wurde weitergeführt.',
    '소스 우선 기본 브랜치가 진행되었습니다.',
  ],
  [
    'The source-primary upgrade requires an existing reviewed modern build recipe.',
    'Das Source-Primary-Upgrade benötigt ein vorhandenes geprüftes modernes Build-Rezept.',
    '소스 우선 업그레이드에는 기존의 검토된 최신 빌드 레시피가 필요합니다.',
  ],
  [
    'Retain the Quick Install-compatible Wizard build profile.',
    'Behalte das mit Quick Install kompatible Wizard-Build-Profil bei.',
    'Quick Install과 호환되는 Wizard 빌드 프로필을 유지하세요.',
  ],
  [
    'Approve the complete generic delivery and environment script manifest.',
    'Genehmige das vollständige Manifest der allgemeinen Auslieferungs- und Umgebungsskripte.',
    '전체 일반 전달 및 환경 스크립트 매니페스트를 승인하세요.',
  ],
  [
    'The source-primary build recipe differs from the reviewed generic recipe.',
    'Das Source-Primary-Build-Rezept weicht vom geprüften allgemeinen Rezept ab.',
    '소스 우선 빌드 레시피가 검토된 일반 레시피와 다릅니다.',
  ],
  [
    'Preview and confirm the current exact reassignment plan.',
    'Zeige den aktuellen exakten Neuzuweisungsplan an und bestätige ihn.',
    '현재의 정확한 재할당 계획을 미리 보고 확인하세요.',
  ],
  [
    'Wizard configuration changed after preview.',
    'Die Wizard-Konfiguration wurde nach der Vorschau geändert.',
    '미리보기 후 Wizard 구성이 변경되었습니다.',
  ],
  [
    'Existing reassignment archive changed.',
    'Das vorhandene Neuzuweisungsarchiv hat sich geändert.',
    '기존 재할당 아카이브가 변경되었습니다.',
  ],
  [
    'Wizard configuration signature changed.',
    'Die Signatur der Wizard-Konfiguration hat sich geändert.',
    'Wizard 구성 서명이 변경되었습니다.',
  ],
  [
    'Expected one canonical Wizard receipt.',
    'Genau ein kanonischer Wizard-Nachweis wurde erwartet.',
    '정식 Wizard 기록이 정확히 하나 있어야 합니다.',
  ],
  [
    'Managed Wizard ownership changed.',
    'Die Eigentümerschaft des verwalteten Wizards hat sich geändert.',
    '관리형 Wizard 소유권이 변경되었습니다.',
  ],
  [
    'Invalid source-primary Wizard binding.',
    'Ungültige Source-Primary-Wizard-Bindung.',
    '소스 우선 Wizard 연결이 잘못되었습니다.',
  ],
  [
    'Native Wizard pipeline state is invalid.',
    'Der Zustand der nativen Wizard-Pipeline ist ungültig.',
    '네이티브 Wizard 파이프라인 상태가 잘못되었습니다.',
  ],
  [
    'All required native source and delivery checks must succeed.',
    'Alle erforderlichen nativen Quellcode- und Auslieferungsprüfungen müssen erfolgreich sein.',
    '필수 네이티브 소스 및 전달 검사가 모두 성공해야 합니다.',
  ],
  [
    'Public mirror job identity changed.',
    'Die Identität des öffentlichen Mirror-Jobs hat sich geändert.',
    '공개 미러 작업 식별 정보가 변경되었습니다.',
  ],
  [
    'Native Wizard pipeline failed outside the optional public mirror.',
    'Die native Wizard-Pipeline ist außerhalb des optionalen öffentlichen Mirrors fehlgeschlagen.',
    '선택적 공개 미러 외의 네이티브 Wizard 파이프라인 작업이 실패했습니다.',
  ],
  [
    'Canonical source-primary project identity or merge gates changed.',
    'Die kanonische Source-Primary-Projektidentität oder die Merge-Schranken haben sich geändert.',
    '정식 소스 우선 프로젝트 식별 정보 또는 병합 게이트가 변경되었습니다.',
  ],
  [
    'Require the exact successful native default-branch push pipeline.',
    'Die exakte erfolgreiche native Push-Pipeline des Standardzweigs ist erforderlich.',
    '정확히 일치하는 성공한 네이티브 기본 브랜치 푸시 파이프라인이 필요합니다.',
  ],
  [
    'Approved native Wizard CI changed.',
    'Die genehmigte native Wizard-CI hat sich geändert.',
    '승인된 네이티브 Wizard CI가 변경되었습니다.',
  ],
  [
    'Expected one required native Wizard job.',
    'Genau ein erforderlicher nativer Wizard-Job wurde erwartet.',
    '필수 네이티브 Wizard 작업이 정확히 하나 있어야 합니다.',
  ],
  [
    'Native Wizard checks are not successful and required.',
    'Die nativen Wizard-Prüfungen erfüllen die Anforderungen „erfolgreich“ und „erforderlich“ nicht.',
    '네이티브 Wizard 검사가 성공 및 필수 조건을 충족하지 않습니다.',
  ],
  [
    'Native Wizard evidence identity changed.',
    'Die Identität des nativen Wizard-Nachweises hat sich geändert.',
    '네이티브 Wizard 증거 식별 정보가 변경되었습니다.',
  ],
  [
    'Native Wizard evidence is incomplete.',
    'Der native Wizard-Nachweis ist unvollständig.',
    '네이티브 Wizard 증거가 불완전합니다.',
  ],
  [
    'Use certificate and key files from the platform SSL volume.',
    'Verwende Zertifikats- und Schlüsseldateien aus dem SSL-Volume der Plattform.',
    '플랫폼 SSL 볼륨의 인증서 및 키 파일을 사용하세요.',
  ],
  [
    'The environment certificate and private key do not match.',
    'Das Umgebungszertifikat und der private Schlüssel passen nicht zusammen.',
    '환경 인증서와 개인 키가 일치하지 않습니다.',
  ],
  [
    'An enabled environment requires a valid certificate for its exact HTTPS host.',
    'Eine aktivierte Umgebung benötigt ein gültiges Zertifikat für ihren exakten HTTPS-Host.',
    '활성화된 환경에는 정확한 HTTPS 호스트에 유효한 인증서가 필요합니다.',
  ],
  [
    'Provide explicit Review and Beta environment settings.',
    'Gib Review- und Beta-Umgebungseinstellungen ausdrücklich an.',
    'Review 및 Beta 환경 설정을 명시하세요.',
  ],
  [
    'Review and Beta require enabled, exact host, HTTPS domainMode 2, certificate and key settings.',
    'Review und Beta benötigen Einstellungen für enabled, den exakten Host, HTTPS domainMode 2, Zertifikat und Schlüssel.',
    'Review와 Beta에는 enabled, 정확한 호스트, HTTPS domainMode 2, 인증서 및 키 설정이 필요합니다.',
  ],
  [
    'Configure an exact DNS hostname for each optional environment.',
    'Konfiguriere für jede optionale Umgebung einen exakten DNS-Hostnamen.',
    '각 선택적 환경에 정확한 DNS 호스트 이름을 설정하세요.',
  ],
  [
    'Use distinct absolute certificate and key paths within /ssl.',
    'Verwende unterschiedliche absolute Zertifikats- und Schlüsselpfade innerhalb von /ssl.',
    '/ssl 내부의 서로 다른 인증서 및 키 절대 경로를 사용하세요.',
  ],
  [
    'An environment host conflicts with an existing platform service.',
    'Ein Umgebungshost steht im Konflikt mit einem vorhandenen Plattformdienst.',
    '환경 호스트가 기존 플랫폼 서비스와 충돌합니다.',
  ],
  [
    'Review and Beta must use different HTTPS hosts.',
    'Review und Beta müssen unterschiedliche HTTPS-Hosts verwenden.',
    'Review와 Beta는 서로 다른 HTTPS 호스트를 사용해야 합니다.',
  ],
  [
    'An environment host conflicts with a configured Wizard alias.',
    'Ein Umgebungshost steht im Konflikt mit einem konfigurierten Wizard-Alias.',
    '환경 호스트가 구성된 Wizard 별칭과 충돌합니다.',
  ],
  [
    'An environment host is already assigned to another project.',
    'Ein Umgebungshost ist bereits einem anderen Projekt zugewiesen.',
    '환경 호스트가 이미 다른 프로젝트에 할당되어 있습니다.',
  ],
  [
    'Initialize the managed Wizard source before configuring Review and Beta.',
    'Initialisiere die verwaltete Wizard-Quelle, bevor du Review und Beta konfigurierst.',
    'Review와 Beta를 설정하기 전에 관리형 Wizard 소스를 초기화하세요.',
  ],
  [
    'The environment reservation changed. Inspect the server-owned receipt before continuing.',
    'Die Umgebungsreservierung hat sich geändert. Prüfe vor dem Fortfahren den servereigenen Nachweis.',
    '환경 예약이 변경되었습니다. 계속하기 전에 서버 소유 기록을 확인하세요.',
  ],
  [
    'Configure the local GitLab registry before enabling environments.',
    'Konfiguriere die lokale GitLab-Registry, bevor du Umgebungen aktivierst.',
    '환경을 활성화하기 전에 로컬 GitLab 레지스트리를 설정하세요.',
  ],
  [
    'Invalid local GitLab registry configuration.',
    'Ungültige lokale GitLab-Registry-Konfiguration.',
    '로컬 GitLab 레지스트리 구성이 잘못되었습니다.',
  ],
  [
    'The environment and build toolchain reservations differ.',
    'Die Reservierungen der Umgebung und der Build-Werkzeuge unterscheiden sich.',
    '환경과 빌드 도구 체인 예약이 다릅니다.',
  ],
  [
    'Verify the Phase B candidate before enabling environments.',
    'Verifiziere den Phase-B-Kandidaten, bevor du Umgebungen aktivierst.',
    '환경을 활성화하기 전에 Phase B 후보를 검증하세요.',
  ],
  [
    'Verify the adopted source-primary build and CI binding before configuring environments.',
    'Verifiziere den übernommenen Source-Primary-Build und die CI-Bindung, bevor du Umgebungen konfigurierst.',
    '환경을 설정하기 전에 채택한 소스 우선 빌드와 CI 연결을 검증하세요.',
  ],
  [
    'The operator must configure an immutable clean System helper image ID.',
    'Der Betreiber muss eine unveränderliche saubere System-Helfer-Image-ID konfigurieren.',
    '운영자가 불변의 깨끗한 System 도우미 이미지 ID를 설정해야 합니다.',
  ],
  [
    'The canonical System controller is not configured safely.',
    'Der kanonische System-Controller ist nicht sicher konfiguriert.',
    '정식 System 컨트롤러가 안전하게 구성되지 않았습니다.',
  ],
  [
    'Reconcile the recorded environment operation before another activation.',
    'Gleiche den aufgezeichneten Umgebungsvorgang vor einer weiteren Aktivierung ab.',
    '다시 활성화하기 전에 기록된 환경 작업을 조정하세요.',
  ],
  [
    'Stop all active or pending Review and Beta deployments before changing settings.',
    'Stoppe alle aktiven oder ausstehenden Review- und Beta-Bereitstellungen, bevor du Einstellungen änderst.',
    '설정을 변경하기 전에 활성 또는 대기 중인 Review 및 Beta 배포를 모두 중지하세요.',
  ],
  [
    'Verify public DNS for the existing Production Wizard host before enabling environments.',
    'Prüfe vor dem Aktivieren von Umgebungen das öffentliche DNS des vorhandenen Production-Wizard-Hosts.',
    '환경을 활성화하기 전에 기존 Production Wizard 호스트의 공개 DNS를 확인하세요.',
  ],
  [
    'The existing Production Wizard host has no public DNS addresses.',
    'Der vorhandene Production-Wizard-Host hat keine öffentlichen DNS-Adressen.',
    '기존 Production Wizard 호스트에 공개 DNS 주소가 없습니다.',
  ],
  [
    'DNS does not resolve exclusively to the configured Bootstrapper IP.',
    'DNS löst nicht ausschließlich zur konfigurierten Bootstrapper-IP auf.',
    'DNS가 구성된 Bootstrapper IP로만 해석되지 않습니다.',
  ],
  [
    'Validate DNS and the exact-host HTTPS certificate/key for review before activation.',
    'Prüfe vor der Aktivierung DNS und das HTTPS-Zertifikat mit Schlüssel für den exakten review-Host.',
    '활성화 전에 review의 DNS 및 정확한 호스트 HTTPS 인증서/키를 검증하세요.',
  ],
  [
    'Validate DNS and the exact-host HTTPS certificate/key for beta before activation.',
    'Prüfe vor der Aktivierung DNS und das HTTPS-Zertifikat mit Schlüssel für den exakten beta-Host.',
    '활성화 전에 beta의 DNS 및 정확한 호스트 HTTPS 인증서/키를 검증하세요.',
  ],
  [
    'Confirm only previewHash and environment settings; helper identity is server-owned.',
    'Bestätige nur previewHash und Umgebungseinstellungen; die Helferidentität gehört dem Server.',
    'previewHash와 환경 설정만 확인하세요. 도우미 식별 정보는 서버가 소유합니다.',
  ],
  [
    'The active environment preparation has different settings or a stale preview.',
    'Die aktive Umgebungsvorbereitung hat andere Einstellungen oder eine veraltete Vorschau.',
    '활성 환경 준비에 다른 설정 또는 오래된 미리보기가 있습니다.',
  ],
  [
    'The active environment reservation has different settings.',
    'Die aktive Umgebungsreservierung hat andere Einstellungen.',
    '활성 환경 예약의 설정이 다릅니다.',
  ],
  [
    'Review and Beta have not been configured.',
    'Review und Beta wurden nicht konfiguriert.',
    'Review와 Beta가 설정되지 않았습니다.',
  ],
  [
    'Fetch a fresh environment preview before confirmation.',
    'Rufe vor der Bestätigung eine neue Umgebungsvorschau ab.',
    '확인하기 전에 새 환경 미리보기를 가져오세요.',
  ],
  [
    'Settings are immutable during a pending operation or deployment. Stop deployments and reconcile status before updating.',
    'Während eines ausstehenden Vorgangs oder einer Bereitstellung sind Einstellungen unveränderlich. Stoppe Bereitstellungen und gleiche den Status ab, bevor du aktualisierst.',
    '작업 또는 배포가 대기 중일 때는 설정을 변경할 수 없습니다. 업데이트 전에 배포를 중지하고 상태를 조정하세요.',
  ],
  [
    'The reserved helper identity changed. Restore it and reconcile before continuing.',
    'Die reservierte Helferidentität hat sich geändert. Stelle sie wieder her und gleiche den Zustand vor dem Fortfahren ab.',
    '예약된 도우미 식별 정보가 변경되었습니다. 계속하기 전에 복원하고 상태를 조정하세요.',
  ],
  [
    'The reserved environment recipe changed. Use a reviewed recipe migration.',
    'Das reservierte Umgebungsrezept hat sich geändert. Verwende eine geprüfte Rezeptmigration.',
    '예약된 환경 레시피가 변경되었습니다. 검토된 레시피 마이그레이션을 사용하세요.',
  ],
  [
    'An environment helper owns the configuration lock. Wait for it to finish and refresh status.',
    'Ein Umgebungshelfer hält die Konfigurationssperre. Warte auf seinen Abschluss und aktualisiere den Status.',
    '환경 도우미가 구성 잠금을 소유하고 있습니다. 완료될 때까지 기다린 뒤 상태를 새로고침하세요.',
  ],
  [
    'Wizard configuration or receipt changed during the environment operation. Fetch and inspect before retrying.',
    'Die Wizard-Konfiguration oder der Nachweis wurde während des Umgebungsvorgangs geändert. Rufe den Zustand ab und prüfe ihn vor einem erneuten Versuch.',
    '환경 작업 중 Wizard 구성 또는 기록이 변경되었습니다. 재시도 전에 가져와서 확인하세요.',
  ],
  [
    'A deployment started before settings were reserved. Stop it and fetch a fresh preview.',
    'Eine Bereitstellung wurde gestartet, bevor die Einstellungen reserviert waren. Stoppe sie und rufe eine neue Vorschau ab.',
    '설정이 예약되기 전에 배포가 시작되었습니다. 중지하고 새 미리보기를 가져오세요.',
  ],
  [
    'Wizard configuration or receipt changed during local validation. Fetch a fresh preview before retrying.',
    'Die Wizard-Konfiguration oder der Nachweis wurde während der lokalen Prüfung geändert. Rufe vor einem erneuten Versuch eine neue Vorschau ab.',
    '로컬 검증 중 Wizard 구성 또는 기록이 변경되었습니다. 재시도 전에 새 미리보기를 가져오세요.',
  ],
  [
    'Environment operation failed.',
    'Der Umgebungsvorgang ist fehlgeschlagen.',
    '환경 작업에 실패했습니다.',
  ],
  [
    'The environment operation returned a different reservation identity.',
    'Der Umgebungsvorgang hat eine andere Reservierungsidentität zurückgegeben.',
    '환경 작업이 다른 예약 식별 정보를 반환했습니다.',
  ],
  [
    'Environment readiness has no verified installation commit.',
    'Für die Umgebungsbereitschaft liegt kein verifizierter Installationscommit vor.',
    '환경 준비 상태에 검증된 설치 커밋이 없습니다.',
  ],
  [
    'Environment state verified. Production is unchanged.',
    'Umgebungszustand verifiziert. Production ist unverändert.',
    '환경 상태를 검증했습니다. Production은 그대로입니다.',
  ],
  [
    'A binding refresh must retain every approved native CI file unchanged.',
    'Eine Aktualisierung der Bindung muss jede genehmigte native CI-Datei unverändert beibehalten.',
    '연결을 새로고침할 때 승인된 모든 네이티브 CI 파일을 그대로 유지해야 합니다.',
  ],
  [
    'A binding refresh requires an explicit reviewed build profile.',
    'Eine Aktualisierung der Bindung benötigt ein ausdrücklich gewähltes geprüftes Build-Profil.',
    '연결을 새로고침하려면 명시적으로 선택한 검토된 빌드 프로필이 필요합니다.',
  ],
  [
    'Adopt the canonical source-primary project before refreshing its binding.',
    'Übernimm das kanonische Source-Primary-Projekt, bevor du seine Bindung aktualisierst.',
    '연결을 새로고침하기 전에 정식 소스 우선 프로젝트를 채택하세요.',
  ],
  [
    'Adopt the canonical source-primary project before upgrading its build profile.',
    'Übernimm das kanonische Source-Primary-Projekt, bevor du sein Build-Profil aktualisierst.',
    '빌드 프로필을 업그레이드하기 전에 정식 소스 우선 프로젝트를 채택하세요.',
  ],
  [
    'Cannot independently verify the source-primary GitLab state.',
    'Der Source-Primary-GitLab-Zustand kann nicht unabhängig verifiziert werden.',
    '소스 우선 GitLab 상태를 독립적으로 검증할 수 없습니다.',
  ],
  [
    'Invalid source-primary GitLab route.',
    'Ungültiger Source-Primary-GitLab-Pfad.',
    '소스 우선 GitLab 경로가 잘못되었습니다.',
  ],
  [
    'Retain the exact previous managed Production image.',
    'Bewahre das exakte bisherige verwaltete Production-Image auf.',
    '정확한 이전 관리형 Production 이미지를 보관하세요.',
  ],
  [
    'Use a private expiring GitLab credential file.',
    'Verwende eine private GitLab-Zugangsdaten-Datei mit Ablaufdatum.',
    '만료일이 있는 비공개 GitLab 자격 증명 파일을 사용하세요.',
  ],
  [
    'Use plan or apply with an exact input, private credential file and confirmation hash.',
    'Verwende plan oder apply mit exakter Eingabe, privater Zugangsdaten-Datei und Bestätigungshash.',
    '정확한 입력, 비공개 자격 증명 파일 및 확인 해시와 함께 plan 또는 apply를 사용하세요.',
  ],
  [
    'Use the configured TLS-verified GitLab API.',
    'Verwende die konfigurierte TLS-verifizierte GitLab-API.',
    '구성된 TLS 검증 GitLab API를 사용하세요.',
  ],
  [
    'Review uses one explicitly leased HTTPS host shared over time. Another merge request cannot overwrite its owner. Review and Beta deploy and stop only through manual GitLab jobs; Production is unchanged.',
    'Review verwendet einen ausdrücklich reservierten HTTPS-Host, der zeitlich geteilt wird. Ein anderer Merge Request kann dessen Eigentümer nicht überschreiben. Review und Beta werden nur über manuelle GitLab-Jobs bereitgestellt und gestoppt; Production bleibt unverändert.',
    'Review는 명시적으로 임대한 HTTPS 호스트 하나를 시간에 따라 공유합니다. 다른 병합 요청은 소유자를 덮어쓸 수 없습니다. Review와 Beta는 수동 GitLab 작업으로만 배포 및 중지하며 Production은 그대로입니다.',
  ],
];

export const nativeOperationGerman: Record<string, string> = Object.fromEntries(
  messages.map(([message, german]) => [message, german]),
);
export const nativeOperationKorean: Record<string, string> = Object.fromEntries(
  messages.map(([message, , korean]) => [message, korean]),
);
