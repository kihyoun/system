import { routingKorean } from './routing';
import { nativeOperationKorean } from './nativeOperationMessages';

const korean: Record<string, string> = {
  ...routingKorean,
  ...nativeOperationKorean,
  '6.6 Host firewall and security': '6.6 호스트 방화벽과 보안',
  'Host console or an explicitly trusted SSH connection and the selected installation.':
    '선택한 설치의 호스트 콘솔이나 명시적으로 허용한 SSH 연결에 접근할 수 있어야 합니다.',
  'You can inspect the active policy, manage trusted sources and recover a previous firewall configuration.':
    '활성 정책을 확인하고 신뢰하는 출발지를 관리하며 이전 방화벽 설정을 복구할 수 있습니다.',
  '6.5 Cleanup and CI capacity': '6.5 정리 및 CI 용량',
  'A reviewed checkout, the System CLI, Docker and Buildx, and the GitLab project and runner daemon you intend to inspect.':
    '검토된 체크아웃, System CLI, Docker, Buildx, 그리고 점검할 GitLab 프로젝트와 러너 데몬이 필요합니다.',
  'You can inventory eligible CI resources, check capacity and verify which resources cleanup removed.':
    '정리할 수 있는 CI 리소스의 목록을 확인하고, 용량을 점검하고, 정리 과정에서 삭제된 리소스를 검증할 수 있습니다.',
  '6.4 Host workload compatibility and logs': '6.4 호스트 워크로드 호환성 및 로그',
  'Access to the Linux x86_64 Docker daemon host and the selected immutable workload images.':
    'Linux x86_64 Docker 데몬 호스트와 선택한 불변 워크로드 이미지에 대한 접근 권한.',
  'You distinguish CPU, upstream-kernel and image failures and verify bounded logs with preserved settings.':
    'CPU, 업스트림 커널 및 이미지 오류를 구분하고 설정을 보존한 상태에서 크기가 제한된 로그를 검증할 수 있습니다.',
  Overview: '개요',
  Privacy: '개인정보 보호',
  Imprint: '운영자 정보',
  'Main navigation': '주 메뉴',
  'Footer navigation': '하단 메뉴',
  'Running versions': '실행 중인 버전',
  'System Bootstrapper version': 'System Bootstrapper 버전',
  'Wizard version': 'Wizard 버전',
  'Version unavailable': '버전 확인 불가',
  Commit: '커밋',
  Built: '빌드 시각',
  'Build ID': '빌드 ID',
  Language: '언어',
  English: '영어',
  German: '독일어',
  Light: '라이트 모드',
  Dark: '다크 모드',
  'System Bootstrapper Control Panel': 'System Bootstrapper 제어판',
  'System Bootstrapper on GitHub': 'GitHub의 System Bootstrapper',
  'open drawer': '서버 목록 열기',
  'Open docs drawer': '문서 목록 열기',
  'Close docs drawer': '문서 목록 닫기',
  'Close server drawer': '서버 목록 닫기',
  Server: '서버',
  Add: '추가',
  'Edit connection': '연결 정보 수정',
  Connect: '연결',
  Disconnect: '연결 해제',
  'Not connected.': '연결되지 않았습니다.',
  'Logged out.': '로그아웃했습니다.',
  'Login successful.': '로그인했습니다.',
  'Last Login:': '최근 로그인:',
  'System Bootstrapper · Open source': 'System Bootstrapper · 오픈 소스',
  'System Bootstrapper is an open-source platform that brings your development tools together on your own server.':
    'System Bootstrapper는 개발 도구를 사용자의 서버에 한데 모아 주는 오픈 소스 플랫폼입니다.',
  'Install System Bootstrapper': 'System Bootstrapper 설치',
  'How it works': '작동 방식',
  'Quick Install': '빠른 설치',
  'Run this command in the terminal on your own Ubuntu host.':
    '사용자의 Ubuntu 호스트에서 터미널을 열고 이 명령을 실행하세요.',
  'Copy install command': '설치 명령 복사',
  Copy: '복사',
  'Copied!': '복사했습니다!',
  'Could not copy. Select the command and copy it manually.':
    '복사하지 못했습니다. 명령을 선택하여 직접 복사하세요.',
  'Ubuntu 24.04 / 26.04 LTS · x86_64 · sudo · curl, Python 3 and internet · 8 GiB RAM · 40 GiB data + 1 GiB source · free ports 80/443.':
    'Ubuntu 24.04 / 26.04 LTS · x86_64 · sudo · curl, Python 3 및 인터넷 · RAM 8 GiB · 데이터 공간 40 GiB + 소스 공간 1 GiB · 사용 가능한 포트 80/443.',
  'The installer downloads the tested public release and starts the initial Wizard. Downloads and service startup take time; continue setup in your browser.':
    '설치 프로그램이 검증된 공개 릴리스를 다운로드하고 초기 Wizard를 시작합니다. 다운로드와 서비스 시작에는 시간이 걸립니다. 브라우저에서 설정을 계속하세요.',
  'Fresh installations only. For DNS, public HTTPS or recovery, follow Docs.':
    '새로 설치하는 경우에만 사용하세요. DNS, 공개 HTTPS 또는 복구에 관한 내용은 문서를 참고하세요.',
  'Installation requirements and details': '설치 요구 사항 및 세부 안내',
  'Getting Started guide': '시작 안내서',
  'Full Docs': '전체 문서',
  'Open Wizard': 'Wizard 열기',
  'Read the handbook': '안내서 읽기',
  'Your tools. Your infrastructure.': '나의 도구. 나의 인프라.',
  'Getting Started': '시작하기',
  'Prepare your platform': '플랫폼 준비',
  'Start with an Ubuntu host and choose where to keep persistent service data. The handbook guides you through checkout, Docker and the first startup.':
    'Ubuntu 호스트를 준비하고 영구 서비스 데이터를 저장할 위치를 선택하세요. 안내서에서 소스 체크아웃, Docker 및 첫 실행 과정을 설명합니다.',
  'Follow the handbook': '안내서 보기',
  'Connect and configure': '연결 및 설정',
  'Open the Wizard and enter your Sync address and credentials. Fetch the saved settings, then review your services, domains and runner count.':
    'Wizard를 열고 Sync 주소와 인증 정보를 입력하세요. 저장된 설정을 가져온 뒤 서비스, 도메인 및 Runner 수를 확인하세요.',
  'Read the connection guide': '연결 안내서 읽기',
  'Create your first project': '첫 프로젝트 만들기',
  'Choose an application starter and configure its environments. Follow the build and test results before a deliberate production rollout.':
    '애플리케이션 템플릿을 선택하고 환경을 설정하세요. 운영 환경에 배포하기 전에 빌드 및 테스트 결과를 확인하세요.',
  'Explore application projects': '애플리케이션 프로젝트 살펴보기',
  'Make room for your ideas': '아이디어를 펼칠 공간',
  'Configure your toolchain.': '도구 구성하기',
  'Manage GitLab, the registry, runner managers and service routing from one interface.':
    'GitLab, 레지스트리, Runner 관리자 및 서비스 라우팅을 하나의 화면에서 관리하세요.',
  'Build and deliver applications.': '애플리케이션 개발 및 배포',
  'Start with React, Angular, a general web project or an empty repository, then work with editable source and CI.':
    'React, Angular, 일반 웹 프로젝트 또는 빈 저장소로 시작하고 소스와 CI를 자유롭게 수정하세요.',
  'Keep a path back.': '복구 경로 마련하기',
  'Back up configuration separately and retain your persistent storage. Harvest and Seed provide service-data snapshots for recovery.':
    '설정을 별도로 백업하고 영구 저장소를 보존하세요. Harvest와 Seed는 복구에 사용할 서비스 데이터 스냅샷을 제공합니다.',
  'Understand persistence and recovery': '영구 저장소와 복구 이해하기',
  'Built to evolve': '진화를 위한 설계',
  'The long-term goal is a platform that can build and validate its next generation. Today’s explicit Wizard source, build and promotion steps provide a foundation; complete autonomous renewal remains a vision.':
    '장기적인 목표는 다음 세대를 스스로 빌드하고 검증할 수 있는 플랫폼입니다. 현재 Wizard의 명시적인 소스, 빌드 및 승격 절차가 그 기반이며, 완전한 자율 갱신은 앞으로의 비전입니다.',
  'Explore the project and architecture': '프로젝트와 아키텍처 살펴보기',
  'This page describes how the Wizard handles information. The operator of each deployment is responsible for its hosting, connected services and any additional privacy information that applies to them.':
    '이 페이지는 Wizard의 정보 처리 방식을 설명합니다. 각 배포의 운영자는 호스팅, 연결된 서비스 및 해당 서비스에 적용되는 추가 개인정보 처리 안내를 책임집니다.',
  'Operator and contact': '운영자 및 연락처',
  'Loading published operator information…': '공개된 운영자 정보를 불러오는 중…',
  'Read the operator’s additional privacy notice': '운영자의 추가 개인정보 처리방침 읽기',
  'Information in your browser': '브라우저에 보관되는 정보',
  'Configuration and Sync session tokens are held in the page’s memory. The Wizard does not store them in cookies, local storage or session storage. Navigation within the interface preserves your work; reloading the page resets that browser state. Open reads a file you choose locally, while Backup downloads a configuration file. Backups can contain credentials and other confidential settings.':
    '설정과 Sync 세션 토큰은 페이지의 메모리에 보관됩니다. Wizard는 이를 쿠키, 로컬 저장소 또는 세션 저장소에 저장하지 않습니다. 화면을 이동해도 작업 내용은 유지되지만 페이지를 새로고침하면 브라우저의 해당 상태가 초기화됩니다. 열기는 사용자가 선택한 로컬 파일을 읽고, 백업은 설정 파일을 다운로드합니다. 백업에는 인증 정보와 기타 기밀 설정이 포함될 수 있습니다.',
  'Your language preference is saved in local storage on this device.':
    '선택한 언어는 이 기기의 로컬 저장소에 저장됩니다.',
  'When you connect to an instance': '인스턴스에 연결할 때',
  'Connect sends your login details to the Sync address you select. Authenticated actions use session tokens: Fetch reads configuration, and Push sends your edited configuration to that instance. The instance can retain configuration on its persistent storage and create or update projects in its GitLab. Those services process the information needed for the actions you request.':
    '연결 시 선택한 Sync 주소로 로그인 정보를 전송합니다. 인증된 작업에는 세션 토큰을 사용합니다. 가져오기는 설정을 읽고, 보내기는 수정한 설정을 해당 인스턴스로 전송합니다. 인스턴스는 영구 저장소에 설정을 보관하고 GitLab에서 프로젝트를 만들거나 갱신할 수 있습니다. 해당 서비스는 사용자가 요청한 작업에 필요한 정보를 처리합니다.',
  'Hosting, access logs and external links': '호스팅, 접속 로그 및 외부 링크',
  'The web server or reverse proxy receives connection details such as your IP address, request time and requested path, and may record them in access logs. The operator determines the log configuration and retention. Opening Privacy or Imprint loads the published operator information from this same website; it does not fetch the authenticated Sync configuration.':
    '웹 서버 또는 리버스 프록시는 IP 주소, 요청 시간, 요청 경로와 같은 연결 정보를 수신하며 이를 접속 로그에 기록할 수 있습니다. 로그 설정과 보관 기간은 운영자가 정합니다. 개인정보 보호 또는 운영자 정보 화면을 열면 같은 웹사이트에서 공개된 운영자 정보를 불러옵니다. 인증된 Sync 설정은 가져오지 않습니다.',
  'Published access-log retention:': '공개된 접속 로그 보관 기간:',
  'The operator has not provided a deployment-specific access-log retention period here.':
    '운영자가 이 배포의 접속 로그 보관 기간을 여기에 제공하지 않았습니다.',
  'The interface includes no analytics or advertising trackers and loads its fonts from your device. GitHub and handbook links are ordinary external links; following one sends a request to that destination, whose own privacy information applies.':
    '이 인터페이스는 분석 또는 광고 추적기를 포함하지 않으며 기기에 설치된 글꼴을 사용합니다. GitHub 및 안내서 링크는 일반 외부 링크입니다. 링크를 열면 해당 사이트에 요청이 전송되며 그 사이트의 개인정보 처리방침이 적용됩니다.',
  'Additional information from the operator': '운영자가 제공한 추가 정보',
  'Operator information for this deployment of System Bootstrapper.':
    '이 System Bootstrapper 배포의 운영자 정보입니다.',
  'System Bootstrapper is open-source software. Each deployment has its own operator; the software project does not supply a legal identity on that operator’s behalf.':
    'System Bootstrapper는 오픈 소스 소프트웨어입니다. 각 배포에는 별도의 운영자가 있으며, 소프트웨어 프로젝트는 운영자를 대신하여 법적 신원을 제공하지 않습니다.',
  'Example operator details. Some details still use setup examples; they do not establish this deployment’s legal identity. Replace or clear them in Wizard → General → Website.':
    '운영자 정보 예시입니다. 일부 항목에 초기 설정 예시가 남아 있으므로 이 배포의 법적 신원을 나타내지 않습니다. Wizard → 일반 → 웹사이트에서 수정하거나 지우세요.',
  'Contact:': '연락처:',
  'The operator has not yet published contact details through this interface. The operator of this deployment is responsible for providing the applicable operator, contact and legal information.':
    '운영자가 이 인터페이스에 연락처를 아직 공개하지 않았습니다. 이 배포의 운영자는 적용되는 운영자, 연락처 및 법적 정보를 제공할 책임이 있습니다.',
  'Access-log retention': '접속 로그 보관 기간',
  'Add Project': '프로젝트 추가',
  'Additional privacy information': '추가 개인정보 처리 안내',
  'Additional privacy notice URL': '추가 개인정보 처리방침 URL',
  'Additional project runners (optional)': '추가 프로젝트 Runner (선택 사항)',
  'Additional runners (optional)': '추가 Runner (선택 사항)',
  Agree: '동의',
  'Application generated — check build and deployment status':
    '애플리케이션 생성 완료 — 빌드 및 배포 상태를 확인하세요',
  'Application template': '애플리케이션 템플릿',
  'Are you sure?': '계속 진행하시겠습니까?',
  'Attention:': '주의:',
  Auto: '자동',
  'Available in selected namespace.': '선택한 네임스페이스에서 사용할 수 있습니다.',
  Back: '뒤로',
  Backup: '백업',
  'Beta URL': 'Beta 주소',
  'Build activation is reserved. Refresh status, or review a fresh preview before resuming.':
    '빌드 활성화가 예약되어 있습니다. 계속하기 전에 상태를 새로고침하거나 최신 미리보기를 검토하세요.',
  'Build and verify Wizard': 'Wizard 빌드 및 검증',
  'Build preview failed.': '빌드 미리보기에 실패했습니다.',
  'Build status is unavailable. Refresh status.':
    '빌드 상태를 확인할 수 없습니다. 상태를 새로고침하세요.',
  'Build verification failed.': '빌드 검증에 실패했습니다.',
  Cancel: '취소',
  'Candidate checks and the immutable artifact are verified. Production is unchanged.':
    '후보 검사와 변경 불가능한 아티팩트가 검증되었습니다. 운영 환경은 변경되지 않았습니다.',
  'Canonical Wizard repository — develop, review and build here. Production promotion remains explicit.':
    '기준 Wizard 저장소 — 여기서 개발, 검토 및 빌드하세요. 운영 환경 승격은 명시적으로 실행해야 합니다.',
  'Changes successfully saved.': '변경 사항을 저장했습니다.',
  'Check the public contact email address.': '공개 연락처 이메일 주소를 확인하세요.',
  'Checking GitLab availability…': 'GitLab에서 사용 가능 여부를 확인하는 중…',
  Close: '닫기',
  'Configure Review and Beta': 'Review 및 Beta 설정',
  "Configure an application's Production, Beta and Review App environments. NGINX proxies route requests to the application containers. Save creates a private GitLab repository and installs the generated CI configuration. React, Angular and general web templates include source and Dockerfile; Save starts their first pipeline. Empty repositories wait for your application source.":
    '애플리케이션의 운영, Beta 및 Review App 환경을 설정하세요. NGINX 프록시가 요청을 애플리케이션 컨테이너로 전달합니다. 저장하면 비공개 GitLab 저장소를 만들고 생성된 CI 설정을 설치합니다. React, Angular 및 일반 웹 템플릿에는 소스와 Dockerfile이 포함되며 저장 시 첫 파이프라인이 시작됩니다. 빈 저장소는 애플리케이션 소스를 추가할 때까지 기다립니다.',
  'Configure optional HTTPS environments for the verified Wizard candidate. Production stays configured under General. Each environment uses manual deploy and stop jobs in the local GitLab pipeline.':
    '검증된 Wizard 후보를 위한 선택적 HTTPS 환경을 설정하세요. 운영 환경은 일반에서 설정합니다. 각 환경은 로컬 GitLab 파이프라인의 수동 배포 및 중지 작업을 사용합니다.',
  'Connect to Sync and select a namespace.': 'Sync에 연결하고 네임스페이스를 선택하세요.',
  'Connect to Sync to verify availability.': '사용 가능 여부를 확인하려면 Sync에 연결하세요.',
  'Contact email': '연락처 이메일',
  'Contents have been successfully copied to Clipboard': '내용을 클립보드에 복사했습니다',
  'Continue?': '계속하시겠습니까?',
  'Copy & Paste': '복사 및 붙여넣기',
  'Copy .docker.env to Clipboard': '.docker.env를 클립보드에 복사',
  'Copy successful.': '복사했습니다.',
  'Copy the contents into Clipboard': '내용을 클립보드에 복사',
  'Could not load GitLab namespaces. Check Sync and GitLab.':
    'GitLab 네임스페이스를 불러오지 못했습니다. Sync와 GitLab을 확인하세요.',
  'Could not verify availability. Check Sync and GitLab.':
    '사용 가능 여부를 확인하지 못했습니다. Sync와 GitLab을 확인하세요.',
  'Create Project Configuration': '프로젝트 설정 만들기',
  'Creates editable source, Dockerfile and matching CI. The first pipeline starts automatically.':
    '수정 가능한 소스, Dockerfile 및 그에 맞는 CI를 만듭니다. 첫 파이프라인이 자동으로 시작됩니다.',
  'Creating application, installing CI, configuring routing and starting the pipeline… You can continue when setup completes.':
    '애플리케이션 생성, CI 설치, 라우팅 설정 및 파이프라인 시작 중… 설정이 완료되면 계속할 수 있습니다.',
  'Default (unencrypted)': '기본값 (암호화 없음)',
  'Default, HTTP': '기본값, HTTP',
  Delete: '삭제',
  'Deleting main Config and restarting': '주 설정을 삭제하고 다시 시작하는 중',
  Deployment: '배포',
  'Derived suggestions loaded. Please verify all settings before pushing. ':
    '자동으로 도출한 제안을 불러왔습니다. 보내기 전에 모든 설정을 확인하세요. ',
  'Describe any additional data processing and privacy information for your deployment.':
    '이 배포의 추가 데이터 처리 및 개인정보 보호 정보를 설명하세요.',
  'Describe the retention actually configured. This field does not change log handling. Public after Push.':
    '실제로 설정된 보관 기간을 설명하세요. 이 필드는 로그 처리 방식을 변경하지 않습니다. 보내기 후 공개됩니다.',
  'Develop, review and build the Wizard in this canonical repository. No source import or extra repository is required. Production promotion stays explicit.':
    '이 기준 저장소에서 Wizard를 개발, 검토 및 빌드하세요. 소스 가져오기나 추가 저장소가 필요하지 않습니다. 운영 환경 승격은 명시적으로 실행해야 합니다.',
  Disagree: '동의하지 않음',
  'Docker containers in one shared instance runner pool. Push and Restart apply the count.':
    '공유 인스턴스 Runner 풀의 Docker 컨테이너입니다. 보내기와 다시 시작을 실행하면 수량이 적용됩니다.',
  Download: '다운로드',
  Edit: '수정',
  'Empty repository — add your own source later': '빈 저장소 — 나중에 소스 추가',
  'Enable Beta Environment': 'Beta 환경 활성화',
  'Enable Production Environment': '운영 환경 활성화',
  'Enable Review Environment': 'Review 환경 활성화',
  'Enable Synchronization Server': '동기화 서버 활성화',
  'Enable Wizard': 'Wizard 활성화',
  'Enable build pipeline': '빌드 파이프라인 활성화',
  'Enable environments': '환경 활성화',
  'Enabling the build pipeline…': '빌드 파이프라인을 활성화하는 중…',
  'Environment preview failed.': '환경 미리보기에 실패했습니다.',
  'Environment preview is incomplete or unsupported. Refresh preview or update the controller.':
    '환경 미리보기가 불완전하거나 지원되지 않습니다. 미리보기를 새로고침하거나 컨트롤러를 업데이트하세요.',
  'Environment recipe status is unavailable. Refresh status.':
    '환경 레시피 상태를 확인할 수 없습니다. 상태를 새로고침하세요.',
  'Environment setup could not be verified. Refresh status and review a fresh preview.':
    '환경 설정을 검증하지 못했습니다. 상태를 새로고침하고 최신 미리보기를 검토하세요.',
  'Environment setup is reserved. Refresh status before reviewing a safe continuation.':
    '환경 설정이 예약되어 있습니다. 안전한 계속 진행 여부를 검토하기 전에 상태를 새로고침하세요.',
  'Environment status is unverified. Refresh status and obtain a fresh preview.':
    '환경 상태가 검증되지 않았습니다. 상태를 새로고침하고 최신 미리보기를 불러오세요.',
  'Environment verification failed.': '환경 검증에 실패했습니다.',
  'Existing keys are preserved.': '기존 키는 유지됩니다.',
  'Export settings as JSON': '설정을 JSON으로 내보내기',
  Fetch: '가져오기',
  'Files:': '파일:',
  Finish: '완료',
  'For example: 7 days. Enter the actual retention used by your deployment.':
    '예: 7일. 이 배포에서 실제로 사용하는 보관 기간을 입력하세요.',
  General: '일반',
  'General web project — HTML, CSS, JavaScript': '일반 웹 프로젝트 — HTML, CSS, JavaScript',
  'GitLab namespace': 'GitLab 네임스페이스',
  'Gitlab Runners': 'GitLab Runner',
  'Harvest completed.': 'Harvest가 완료되었습니다.',
  'Harvest failed.': 'Harvest에 실패했습니다.',
  'Harvest in progress...': 'Harvest 진행 중…',
  Hide: '숨기기',
  Host: '호스트',
  'Hotpatch started...': '핫패치를 시작했습니다…',
  'Import finished. ': '가져오기가 완료되었습니다. ',
  'Import finished: ': '가져오기 완료: ',
  'Import source': '소스 가져오기',
  'Imported commit:': '가져온 커밋:',
  'Importing source. Keep this dialog open while the operation completes.':
    '소스를 가져오는 중입니다. 작업이 완료될 때까지 이 대화상자를 열어 두세요.',
  'In order to use it, add the following entry to /etc/docker/daemon.json:':
    '사용하려면 /etc/docker/daemon.json에 다음 항목을 추가하세요:',
  'Initialize Wizard source': 'Wizard 소스 초기화',
  'Initiating Seed...': 'Seed 시작 중…',
  'Internal Port': '내부 포트',
  'Leave the count at 0 to use the shared instance runner pool configured under General, when instance runners are enabled for the GitLab project. Only increase it if this application needs additional runner containers.':
    'GitLab 프로젝트에서 인스턴스 Runner가 활성화되어 있다면 수량을 0으로 두어 일반에서 설정한 공유 인스턴스 Runner 풀을 사용하세요. 이 애플리케이션에 추가 Runner 컨테이너가 필요한 경우에만 수량을 늘리세요.',
  'Loading build preview…': '빌드 미리보기를 불러오는 중…',
  'Loading environment preview…': '환경 미리보기를 불러오는 중…',
  'Loading source preview…': '소스 미리보기를 불러오는 중…',
  'Location for persistent Data, will be synced with rsync':
    '영구 데이터 위치, rsync로 동기화됩니다',
  'Managed by Bootstrapper': 'Bootstrapper가 관리함',
  Manual: '수동',
  'Merge requests and default-branch pushes run the checks and image build in this repository. Refresh reads their native pipeline evidence; it does not import source or start another pipeline. Production promotion stays explicit.':
    '병합 요청과 기본 브랜치 푸시는 이 저장소에서 검사와 이미지 빌드를 실행합니다. 새로고침은 해당 네이티브 파이프라인의 증거를 읽으며 소스를 가져오거나 다른 파이프라인을 시작하지 않습니다. 운영 환경 승격은 명시적으로 실행해야 합니다.',
  'Native Wizard build status': '네이티브 Wizard 빌드 상태',
  'Native build status': '네이티브 빌드 상태',
  'Native pipeline evidence could not be verified. Check GitLab and refresh status. Production is unchanged.':
    '네이티브 파이프라인 증거를 검증하지 못했습니다. GitLab을 확인하고 상태를 새로고침하세요. 운영 환경은 변경되지 않았습니다.',
  Next: '다음',
  Open: '열기',
  'Open pipeline': '파이프라인 열기',
  'Open source repository': '소스 저장소 열기',
  'Operator name': '운영자 이름',
  Password: '비밀번호',
  'Path to Registry SSL Certificate': '레지스트리 SSL 인증서 경로',
  'Path to Registry SSL Key': '레지스트리 SSL 키 경로',
  'Path to SSL Certificate': 'SSL 인증서 경로',
  'Path to SSL Key': 'SSL 키 경로',
  'Pipeline Configuration (.gitlab-ci.yml)': '파이프라인 설정 (.gitlab-ci.yml)',
  Pipelines: '파이프라인',
  'Postal address': '우편 주소',
  'Preview the managed build recipe, then explicitly enable checks for the imported Wizard source. It builds and verifies a candidate only. Production is not deployed or replaced.':
    '관리되는 빌드 레시피를 미리 보고 가져온 Wizard 소스의 검사를 명시적으로 활성화하세요. 후보만 빌드하고 검증합니다. 운영 환경을 배포하거나 교체하지 않습니다.',
  Production: '운영 환경',
  'Production points to the running system interface. Configure Beta and Review separately.':
    '운영 환경은 실행 중인 시스템 인터페이스를 가리킵니다. Beta와 Review는 별도로 설정하세요.',
  'Project Key': '프로젝트 키',
  'Project Key already exists locally.': '프로젝트 키가 로컬에 이미 존재합니다.',
  'Project creation failed. Retry Save.': '프로젝트 생성에 실패했습니다. 저장을 다시 시도하세요.',
  'Project successfully added.': '프로젝트를 추가했습니다.',
  'Project successfully deleted.': '프로젝트를 삭제했습니다.',
  Projects: '프로젝트',
  Proxies: '프록시',
  'Public after Push.': '보내기 후 공개됩니다.',
  Push: '보내기',
  'Pushing Seed Information...': 'Seed 정보를 보내는 중…',
  'Ready.': '준비되었습니다.',
  'Recipe version:': '레시피 버전:',
  'Refresh preview': '미리보기 새로고침',
  'Refresh status': '상태 새로고침',
  'Refresh status before confirming another update. Do not retry an uncertain write.':
    '다른 업데이트를 확인하기 전에 상태를 새로고침하세요. 결과가 불확실한 쓰기 작업을 다시 시도하지 마세요.',
  'Refreshing build information…': '빌드 정보를 새로고침하는 중…',
  'Refreshing environment information…': '환경 정보를 새로고침하는 중…',
  Register: '등록',
  'Registering runners...': 'Runner를 등록하는 중…',
  Repository: '저장소',
  'Repository already exists. Choose another key.':
    '저장소가 이미 존재합니다. 다른 키를 선택하세요.',
  'Repository ready — deployment awaits application source.':
    '저장소 준비 완료 — 배포하려면 애플리케이션 소스가 필요합니다.',
  'Repository:': '저장소:',
  'Required: lowercase a-z and digits 0-9 only.': '필수: 소문자 a-z와 숫자 0-9만 사용하세요.',
  Reset: '초기화',
  Restart: '다시 시작',
  'Restarting...': '다시 시작하는 중…',
  'Resume activation': '활성화 계속',
  'Resume environment setup': '환경 설정 계속',
  'Review App Domain(s)': 'Review App 도메인',
  'Review Apps': 'Review 앱',
  'Review supports one active merge request at a time. Stop the current MR in GitLab before deploying a different MR to the same host. Stop active deployments before changing environment settings. Hostnames and certificate coverage must be verified; unavailable environments stay disabled.':
    'Review는 한 번에 하나의 활성 병합 요청을 지원합니다. 같은 호스트에 다른 MR을 배포하기 전에 GitLab에서 현재 MR을 중지하세요. 환경 설정을 변경하기 전에 활성 배포를 중지하세요. 호스트 이름과 인증서 적용 범위를 검증해야 하며, 사용할 수 없는 환경은 비활성 상태로 유지됩니다.',
  'Runner authentication token': 'Runner 인증 토큰',
  'SSL Certificate Key': 'SSL 인증서 키',
  'SSL Certificate Path': 'SSL 인증서 경로',
  'SSL encrypted': 'SSL 암호화',
  Save: '저장',
  'Save Main Configuration': '주 설정 저장',
  'Save Project Configurations': '프로젝트 설정 저장',
  'Saved settings are locked until a fresh preview confirms that an update is safe.':
    '최신 미리보기에서 업데이트가 안전하다고 확인될 때까지 저장된 설정은 잠깁니다.',
  'Saving and verifying the environment recipe…': '환경 레시피를 저장하고 검증하는 중…',
  'Select namespace': '네임스페이스 선택',
  'Sending Data...': '데이터를 보내는 중…',
  'Server Address': '서버 주소',
  'Setup example — replace or clear it. Public after Push.':
    '초기 설정 예시 — 수정하거나 지우세요. 보내기 후 공개됩니다.',
  Show: '표시',
  'Shutting down Project Proxies...': '프로젝트 프록시를 종료하는 중…',
  'Source import failed. Close and preview again to retry.':
    '소스 가져오기에 실패했습니다. 닫은 뒤 미리보기를 다시 열어 재시도하세요.',
  'Source preview failed.': '소스 미리보기에 실패했습니다.',
  'Source revision:': '소스 리비전:',
  Submit: '적용',
  Synchronize: '동기화',
  'The JSON File can be imported using the import Dialog':
    'JSON 파일은 가져오기 대화상자에서 불러올 수 있습니다',
  'The current default branch has no verified native delivery pipeline yet. Check the pipeline in GitLab and refresh status.':
    '현재 기본 브랜치에는 검증된 네이티브 배포 파이프라인이 아직 없습니다. GitLab에서 파이프라인을 확인하고 상태를 새로고침하세요.',
  'The existing private Wizard repository receives the source pinned by this System version. Its README is preserved; the source README is stored separately. Occupied or edited source files are never overwritten.':
    '기존 비공개 Wizard 저장소에 이 System 버전이 지정한 소스를 가져옵니다. 기존 README는 유지되며 소스의 README는 별도로 저장됩니다. 이미 있거나 수정된 소스 파일은 덮어쓰지 않습니다.',
  'The managed environment recipe is verified. Deploy and stop candidates using its manual GitLab jobs.':
    '관리되는 환경 레시피가 검증되었습니다. GitLab의 수동 작업으로 후보를 배포하고 중지하세요.',
  'The managed recipe is installed. Refresh status to verify setup.':
    '관리되는 레시피가 설치되었습니다. 상태를 새로고침하여 설정을 검증하세요.',
  'The pipeline is in progress. Refresh status to update its checks.':
    '파이프라인이 진행 중입니다. 상태를 새로고침하여 검사 결과를 갱신하세요.',
  'The recipe is installed. Refresh status, or review a fresh preview before resuming.':
    '레시피가 설치되었습니다. 계속하기 전에 상태를 새로고침하거나 최신 미리보기를 검토하세요.',
  'These details are public. A successful Push publishes them on this website’s Privacy and Imprint pages. Enter only information intended for public display. The prefilled name, address and email are setup examples and will be published until you replace or clear them. Optional fields remain blank until you fill them in.':
    '이 정보는 공개됩니다. 보내기에 성공하면 이 웹사이트의 개인정보 보호 및 운영자 정보 페이지에 게시됩니다. 공개하려는 정보만 입력하세요. 미리 입력된 이름, 주소 및 이메일은 초기 설정 예시이며 수정하거나 지울 때까지 공개됩니다. 선택 항목은 직접 입력할 때까지 비어 있습니다.',
  'This action will overwrite any settings on the System and cause potential Data loss.':
    '이 작업은 System의 기존 설정을 덮어쓰며 데이터 손실을 일으킬 수 있습니다.',
  'This imports source only. It does not start a build or deploy Production. The running Wizard stays available; Beta and Review remain disabled.':
    '이 작업은 소스만 가져옵니다. 빌드를 시작하거나 운영 환경을 배포하지 않습니다. 실행 중인 Wizard는 계속 사용할 수 있으며 Beta와 Review는 비활성 상태로 유지됩니다.',
  'Token for additional runners': '추가 Runner용 토큰',
  'Unavailable values are left blank; credentials and runner settings must be supplied manually.':
    '확인할 수 없는 값은 비어 있습니다. 인증 정보와 Runner 설정은 직접 입력해야 합니다.',
  Unregister: '등록 해제',
  'Unregistering runners...': 'Runner 등록을 해제하는 중…',
  Update: '업데이트',
  'Update environments': '환경 업데이트',
  'Use an HTTP or HTTPS URL without embedded credentials.':
    '인증 정보가 포함되지 않은 HTTP 또는 HTTPS URL을 사용하세요.',
  Username: '사용자 이름',
  'Verified candidate image:': '검증된 후보 이미지:',
  Warning: '경고',
  Website: '웹사이트',
  'Website / Legal information': '웹사이트 / 법적 정보',
  'Wildcard HTTP': '와일드카드 HTTP',
  'Wildcard SSL encrypted': '와일드카드 SSL 암호화',
  'Wizard Review and Beta environments': 'Wizard Review 및 Beta 환경',
  'Wizard source': 'Wizard 소스',
  'Wizard source repository': 'Wizard 소스 저장소',
  'You are using an insecure-registry. This is not recommended.':
    '암호화되지 않은 레지스트리를 사용하고 있습니다. 권장하지 않습니다.',
  'a dense table': '프로젝트 개요',
  delete: '삭제',
  edit: '수정',
  'error reading file': '파일 읽기 오류',
  'error reading file: ': '파일 읽기 오류: ',
  export: '내보내기',
  'text primary button group': '프로젝트 작업',
  'this form does not assign runner permissions.': '이 양식에서는 Runner 권한을 부여하지 않습니다.',
  'vertical contained primary button group': '설정 파일',
  'Build status could not be verified. Previous artifact claims are hidden. Refresh status or review a fresh preview before resuming. Server ownership and pipeline checkpoints still apply.':
    '빌드 상태를 검증하지 못했습니다. 이전 아티팩트 증거는 숨겨집니다. 계속하기 전에 상태를 새로고침하거나 최신 미리보기를 검토하세요. 서버의 소유권 검사와 파이프라인 체크포인트는 계속 적용됩니다.',
  'Pipeline creation has an uncertain outcome. Refresh only. An administrator must inspect the recorded operation and GitLab before repair. Do not clear the checkpoint or activate again.':
    '파이프라인 생성 결과가 불확실합니다. 상태 새로고침만 하세요. 복구하기 전에 관리자가 기록된 작업과 GitLab을 확인해야 합니다. 체크포인트를 지우거나 다시 활성화하지 마세요.',
  'Required checks did not pass. Inspect the pipeline and refresh after retrying jobs in GitLab.':
    '필수 검사를 통과하지 못했습니다. GitLab에서 파이프라인을 확인하고 작업을 다시 시도한 후 상태를 새로고침하세요.',
  'The update has an uncertain outcome. Refresh only. An administrator must inspect the recorded operation before any repair; do not start another update.':
    '업데이트 결과가 불확실합니다. 상태 새로고침만 하세요. 복구하기 전에 관리자가 기록된 작업을 확인해야 합니다. 다른 업데이트를 시작하지 마세요.',
  'Existing Wizard interface — configured under General. Initialize source, verify a candidate and configure optional Review/Beta explicitly.':
    '기존 Wizard 인터페이스 — 일반에서 설정합니다. 소스를 초기화하고 후보를 검증한 뒤 선택적 Review/Beta를 명시적으로 설정하세요.',
  'Leave empty for automatic setup on this GitLab instance. Fetch after setup; Backup includes this secret.':
    '이 GitLab 인스턴스에서 자동으로 설정하려면 비워 두세요. 설정 후 가져오기를 실행하세요. 백업에는 이 비밀 정보가 포함됩니다.',
  'These values were derived automatically. Please verify that they are correct and usable before pushing the configuration.':
    '이 값은 자동으로 도출되었습니다. 설정을 보내기 전에 값이 올바르고 사용 가능한지 확인하세요.',
  ' Importing source and configuring environments preserve the running interface.':
    ' 소스 가져오기와 환경 설정은 실행 중인 인터페이스를 유지합니다.',
  ' Native pipeline checks and environment configuration preserve the running interface.':
    ' 네이티브 파이프라인 검사와 환경 설정은 실행 중인 인터페이스를 유지합니다.',
  ' · System interface': ' · 시스템 인터페이스',
  '(Insecure Registries': '(암호화되지 않은 레지스트리',
  'Source:': '출처:',
  'derived value.': '자동으로 도출된 값입니다.',
  'Enable Review': 'Review 활성화',
  'Enable Beta': 'Beta 활성화',
  'Review host': 'Review 호스트',
  'Beta host': 'Beta 호스트',
  'Review HTTPS certificate path': 'Review HTTPS 인증서 경로',
  'Beta HTTPS certificate path': 'Beta HTTPS 인증서 경로',
  'Review HTTPS private key path': 'Review HTTPS 비공개 키 경로',
  'Beta HTTPS private key path': 'Beta HTTPS 비공개 키 경로',
  Done: '완료',
  Logout: '로그아웃',
  'Required for additional runners. GitLab determines project access from the token; this form does not assign runner permissions.':
    '추가 Runner에 필요합니다. GitLab은 토큰을 기준으로 프로젝트 접근 권한을 결정합니다. 이 양식에서는 Runner 권한을 부여하지 않습니다.',
  success: '성공',
  failed: '실패',
  passed: '통과',
  running: '실행 중',
  pending: '대기 중',
  created: '생성됨',
  canceled: '취소됨',
  skipped: '건너뜀',
  manual: '수동',
  '(Skipped ': '(건너뛴 파일: ',
  ' File(s)': '개',
  'Login expired.': '로그인 세션이 만료되었습니다.',
  '8.12 Dependency security': '8.12 의존성 보안',
  'The declared Node/npm toolchains, committed lockfiles and the affected application/build checks.':
    '지정된 Node/npm 도구 모음, 커밋된 잠금 파일 및 관련 애플리케이션/빌드 검사.',
  'You can audit actual dependency paths, apply stable compatible fixes and validate scoped overrides without bypassing release gates.':
    '실제 의존성 경로를 감사하고, 호환되는 안정 버전의 수정 사항을 적용하며, 릴리스 검증을 우회하지 않고 범위가 제한된 재정의를 검증할 수 있습니다.',
  '8.11 Dependency update operations': '8.11 의존성 업데이트 운영',
  'Protected source branches, reviewed Renovate configuration and private operator provisioning inputs.':
    '보호된 소스 브랜치, 검토된 Renovate 설정 및 운영자의 비공개 프로비저닝 입력값.',
  'Scheduled discovery proposes grouped stable updates only after explicit dashboard approval; existing merge and deployment gates remain.':
    '예약된 검색은 대시보드에서 명시적으로 승인한 후에만 안정 버전 업데이트를 묶어서 제안합니다. 기존 병합 및 배포 검증은 유지됩니다.',
  '1.5 Quick Install': '1.5 빠른 설치',
  '1.6 Public releases and changelog': '1.6 공개 릴리스 및 변경 이력',
  '8.9 Architecture, origins and vision': '8.9 아키텍처, 기원 및 비전',
  '8.10 Optional System candidate Beta': '8.10 선택적 System 후보 Beta',
  'A fresh Ubuntu 24.04 / 26.04 LTS x86_64 host with sudo, curl, internet, 8 GiB RAM and 40 GiB free disk.':
    'sudo, curl, 인터넷, RAM 8 GiB 및 여유 디스크 공간 40 GiB를 갖춘 새로운 Ubuntu 24.04 / 26.04 LTS x86_64 호스트.',
  'One maintained command starts the initial Wizard; you continue platform setup in the browser.':
    '관리되는 명령 하나로 초기 Wizard를 시작하고, 브라우저에서 플랫폼 설정을 계속합니다.',
  'Public release access and the source/image identities of the version you want to install.':
    '공개 릴리스에 대한 접근 권한 및 설치할 버전의 소스/이미지 식별 정보.',
  'You can inspect versioned public metadata, release notes and the accepted publication boundary.':
    '버전별 공개 메타데이터, 릴리스 노트 및 승인된 공개 범위를 확인할 수 있습니다.',
  'Read Getting Started for the platform’s practical installation and configuration workflow.':
    '플랫폼의 실제 설치 및 설정 절차는 시작하기를 읽어 보세요.',
  'You understand the 2019 origin, source-as-DNA principle, generation model and future vision.':
    '2019년의 시작, 소스를 DNA로 보는 원칙, 세대 모델 및 미래 비전을 이해합니다.',
  'An accepted candidate, an explicitly reserved Beta HTTPS host and the required System checks.':
    '승인된 후보, 명시적으로 예약된 Beta HTTPS 호스트 및 필수 System 검사.',
  'You can inspect and stop the exact bundled Wizard candidate before deliberate Production promotion.':
    '의도적으로 운영 환경에 승격하기 전에 정확히 번들된 Wizard 후보를 확인하고 중지할 수 있습니다.',
  'Documentation chapters': '문서 장 목록',
  Handbook: '안내서',
  Documentation: '문서',
  'From your first platform to its next generation.': '첫 플랫폼부터 다음 세대까지.',
  'Search all docs': '전체 문서 검색',
  'Clear documentation search': '문서 검색 지우기',
  Chapters: '장 목록',
  'Docs chapters': '문서 장 목록',
  'Close chapters': '장 목록 닫기',
  'Documentation search results': '문서 검색 결과',
  'Search results': '검색 결과',
  '{count} chapter matching “{query}”': '“{query}”에 일치하는 장 {count}개',
  '{count} chapters matching “{query}”': '“{query}”에 일치하는 장 {count}개',
  'No matching chapters. Try a service name, command or a shorter phrase.':
    '일치하는 장이 없습니다. 서비스 이름, 명령 또는 더 짧은 검색어를 사용해 보세요.',
  'Before you begin': '시작 전 준비',
  'Expected result': '예상 결과',
  'On this page': '이 페이지의 내용',
  'Chapter navigation': '장 이동',
  'Previous:': '이전:',
  'Next:': '다음:',
  'Example output': '출력 예시',
  Copied: '복사 완료',
  'Copy {language} example': '{language} 예제 복사',
  'Could not copy. Select the example and copy it manually; clipboard access requires a secure browser context and permission.':
    '복사하지 못했습니다. 예제를 선택하여 직접 복사하세요. 클립보드 접근에는 보안 브라우저 컨텍스트와 권한이 필요합니다.',
  'Start here': '여기서 시작',
  Installation: '설치',
  Configuration: '설정',
  'Projects and runners': '프로젝트 및 Runner',
  Operations: '운영',
  Recovery: '복구',
  Evolution: '진화',
  Reference: '참고 자료',
  '0. Getting Started': '0. 시작하기',
  'An Ubuntu computer or WSL2 console, sudo access and a tested public release. For a public server, also prepare your domain and DNS.':
    'Ubuntu 컴퓨터 또는 WSL2 콘솔, sudo 권한 및 검증된 공개 릴리스. 공개 서버라면 도메인과 DNS도 준비하세요.',
  'You know which installation path to follow and how configuration, service data and recovery fit together.':
    '어떤 설치 경로를 따라야 하는지, 설정·서비스 데이터·복구가 어떻게 연결되는지 이해합니다.',
  '1. Installation · local Ubuntu / WSL2': '1. 설치 · 로컬 Ubuntu / WSL2',
  'Ubuntu or WSL2, sudo access, internet, enough GitLab resources and accepted release source/image identities.':
    'Ubuntu 또는 WSL2, sudo 권한, 인터넷, 충분한 GitLab 자원 및 승인된 릴리스의 소스/이미지 식별 정보.',
  'The platform starts, Sync connects, saved configuration is verified and GitLab becomes healthy.':
    '플랫폼이 시작되고 Sync에 연결되며, 저장된 설정을 검증하고 GitLab이 정상 상태가 됩니다.',
  '1.1 Choose an installation path': '1.1 설치 경로 선택',
  'Choose fresh installation, Seed recovery or retained-volume reuse.':
    '새로 설치, Seed 복구 또는 보존된 볼륨 재사용 중 하나를 선택하세요.',
  'You select the path that matches your host and existing data.':
    '호스트와 기존 데이터에 맞는 경로를 선택합니다.',
  '1.2 Public server · domain and HTTPS': '1.2 공개 서버 · 도메인 및 HTTPS',
  'A fresh Ubuntu host, sudo/SSH access, DNS control, public ports and accepted release identities.':
    '새 Ubuntu 호스트, sudo/SSH 권한, DNS 제어 권한, 공개 포트 및 승인된 릴리스 식별 정보.',
  'HTTPS routes work, credentials are saved and certificate renewal is verified.':
    'HTTPS 라우팅이 작동하고 인증 정보가 저장되며 인증서 갱신을 검증합니다.',
  '1.3 Installation and recovery timings': '1.3 설치 및 복구 소요 시간',
  'Your installation inputs and a declared readiness checklist; recovery also needs matching configuration and a Seed.':
    '설치 입력값과 명시된 준비 상태 점검표. 복구에는 서로 일치하는 설정과 Seed도 필요합니다.',
  'You can repeat the documented timing method and distinguish its verification scopes.':
    '문서에 설명된 시간 측정 방법을 반복하고 검증 범위를 구분할 수 있습니다.',
  '1.4 Host preparation and releases': '1.4 호스트 준비 및 릴리스',
  'Ubuntu with sudo, Docker access, selected working storage and trusted release source/image identities.':
    'sudo 및 Docker 접근 권한이 있는 Ubuntu, 선택한 작업 저장소 및 신뢰할 수 있는 릴리스의 소스/이미지 식별 정보.',
  'The selected release starts with the intended images, storage mode and host integration.':
    '선택한 릴리스가 의도한 이미지, 저장 모드 및 호스트 통합으로 시작됩니다.',
  '2. Foundations': '2. 기초 개념',
  'Read Getting Started and choose an installation path.':
    '시작하기를 읽고 설치 경로를 선택하세요.',
  'You understand the services, state boundaries and the order of everyday configuration tasks.':
    '서비스, 상태의 관리 경계 및 일상적인 설정 작업의 순서를 이해합니다.',
  '3. Configuration · main actions': '3. 설정 · 주요 작업',
  'A running Bootstrapper and your own Sync address and credentials. Fetch before editing saved settings.':
    '실행 중인 Bootstrapper와 사용자의 Sync 주소 및 인증 정보. 저장된 설정을 수정하기 전에 가져오기를 실행하세요.',
  'You can distinguish browser edits, configuration transfer, restart and persistent-data recovery.':
    '브라우저에서의 수정, 설정 전송, 다시 시작 및 영구 데이터 복구를 구분할 수 있습니다.',
  '3.1 Canonical Wizard aliases': '3.1 기준 Wizard 별칭',
  'A configured canonical Wizard hostname, DNS for every alias and certificates covering HTTPS aliases.':
    '설정된 기준 Wizard 호스트 이름, 모든 별칭의 DNS 및 HTTPS 별칭에 적용되는 인증서.',
  'Alias requests redirect to the canonical Wizard while preserving paths, queries and certificate challenges.':
    '별칭 요청은 경로, 쿼리 및 인증서 챌린지를 유지하면서 기준 Wizard로 리디렉션됩니다.',
  '4. GitLab runners': '4. GitLab Runner 설정',
  'Healthy GitLab 16 or newer, saved configuration and host capacity for the selected runner count.':
    '정상 상태의 GitLab 16 이상, 저장된 설정 및 선택한 Runner 수를 감당할 호스트 자원.',
  'The shared runner pool is registered and its individual managers are online in GitLab.':
    '공유 Runner 풀이 등록되고 각 관리자가 GitLab에서 온라인 상태가 됩니다.',
  '4.1 Runner persistence': '4.1 Runner 영속성',
  'Selected persistent working storage and a configured runner pool. Fetch before changing its scale or token.':
    '선택한 영구 작업 저장소와 설정된 Runner 풀. 규모나 토큰을 변경하기 전에 가져오기를 실행하세요.',
  'Runner managers retain their individual identities across container recreation and scale changes.':
    '컨테이너를 다시 만들거나 규모를 바꾸어도 Runner 관리자의 개별 식별 정보가 유지됩니다.',
  '5. Projects and environments': '5. 프로젝트 및 환경',
  'Connect and Fetch first; prepare your GitLab namespace, application domains and a suitable runner.':
    '먼저 연결하고 가져오기를 실행하세요. GitLab 네임스페이스, 애플리케이션 도메인 및 적절한 Runner를 준비하세요.',
  'An editable private project is created and its successful build/deployment reaches the selected environment.':
    '수정 가능한 비공개 프로젝트가 생성되고, 빌드/배포 성공 후 선택한 환경에서 실행됩니다.',
  '5.1 Create an application · detailed guide': '5.1 애플리케이션 만들기 · 상세 안내',
  'Connect and Fetch; select a GitLab namespace, unique lowercase/digit Project Key, template and environment domains.':
    '연결하고 가져오기를 실행하세요. GitLab 네임스페이스, 소문자/숫자로 된 고유 프로젝트 키, 템플릿 및 환경 도메인을 선택하세요.',
  'The private repository and managed pipeline are created; successful jobs deploy each automatic environment.':
    '비공개 저장소와 관리되는 파이프라인이 생성됩니다. 성공한 작업이 각 자동 환경에 배포합니다.',
  '5.2 Project bootstrap reference': '5.2 프로젝트 부트스트랩 참고 자료',
  'A configured GitLab instance and Sync connection; choose a new unoccupied repository identity.':
    '설정된 GitLab 인스턴스와 Sync 연결. 아직 사용되지 않은 새 저장소 식별자를 선택하세요.',
  'You understand template provisioning, retry behavior, ownership and the separate Wizard workflow.':
    '템플릿 프로비저닝, 재시도 동작, 소유권 및 별도의 Wizard 절차를 이해합니다.',
  '6. Operations · host maintenance': '6. 운영 · 호스트 유지보수',
  'A trusted administration host, explicit maintenance authority, private SSH inputs, backups and accepted tools.':
    '신뢰할 수 있는 관리 호스트, 명시적인 유지보수 권한, 비공개 SSH 입력값, 백업 및 승인된 도구.',
  'The reviewed host maintenance completes with runtime and storage checks, or safely defers while busy.':
    '검토된 호스트 유지보수가 실행 상태 및 저장소 검사와 함께 완료되거나, 작업 중이면 안전하게 연기됩니다.',
  '6.1 Troubleshooting': '6.1 문제 해결',
  'Identify the failing step; retain private logs and configuration and check the selected storage mode.':
    '실패한 단계를 파악하고, 비공개 로그와 설정을 보존하며, 선택한 저장 모드를 확인하세요.',
  'You can choose a targeted check without overwriting configuration, data or operation checkpoints.':
    '설정, 데이터 또는 작업 체크포인트를 덮어쓰지 않고 필요한 검사를 선택할 수 있습니다.',
  '7. Recovery · retained live volume': '7. 복구 · 보존된 운영 볼륨',
  'A retained filesystem, matching saved configuration, image/source manifest and accepted host-tools checkout.':
    '보존된 파일시스템, 일치하는 저장 설정, 이미지/소스 매니페스트 및 승인된 호스트 도구 체크아웃.',
  'The replacement host reuses the existing data and verifies the original runtime identities.':
    '교체 호스트가 기존 데이터를 재사용하고 원래 실행 환경의 식별 정보를 검증합니다.',
  '7.1 Working data and independent backups': '7.1 작업 데이터 및 독립 백업',
  'Choose local working data or an explicitly mounted live volume, and a separate backup target when needed.':
    '로컬 작업 데이터 또는 명시적으로 마운트된 운영 볼륨을 선택하고, 필요하면 별도 백업 대상을 선택하세요.',
  'Live paths, storage guards, certificate state and independent Seed media match your selected layout.':
    '운영 경로, 저장소 보호 장치, 인증서 상태 및 독립적인 Seed 매체가 선택한 구성에 맞습니다.',
  '7.2 Configuration and Seed recovery': '7.2 설정 및 Seed 복구',
  'A completed verified Seed, matching private configuration, compatible GitLab image and fresh live storage.':
    '완료되고 검증된 Seed, 일치하는 비공개 설정, 호환되는 GitLab 이미지 및 새로운 운영 저장소.',
  'Service data is restored before writers start, then authenticated runtime and retained data are verified.':
    '쓰기 서비스를 시작하기 전에 서비스 데이터를 복원하고, 인증된 실행 환경과 보존 데이터를 검증합니다.',
  '8. Evolving a running system': '8. 실행 중인 시스템의 진화',
  'Accepted source, isolated candidate resources, representative existing state, a matching recovery checkpoint and promotion authority.':
    '승인된 소스, 격리된 후보 자원, 대표적인 기존 상태, 일치하는 복구 체크포인트 및 승격 권한.',
  'A reviewed successor passes migration checks, is deliberately promoted and has verified recovery inputs.':
    '검토된 후속 버전이 마이그레이션 검사를 통과하여 명시적으로 승격되고, 검증된 복구 입력값을 갖춥니다.',
  '8.1 GitLab primary and GitHub mirror': '8.1 GitLab 기본 저장소 및 GitHub 미러',
  'Choose the canonical GitLab project, resolve source history and prepare an existing optional GitHub mirror plus private credentials.':
    '기준 GitLab 프로젝트를 선택하고 소스 이력을 정리하세요. 선택 사항인 기존 GitHub 미러와 비공개 인증 정보를 준비하세요.',
  'Reviewed merged code is mirrored while GitLab state and service-data recovery retain their separate contracts.':
    '검토 후 병합된 코드는 미러링되며, GitLab 상태와 서비스 데이터 복구는 각각의 별도 계약을 유지합니다.',
  '8.2 Initialize Wizard source': '8.2 Wizard 소스 초기화',
  'Matching System/Wizard versions, an owned managed Wizard scaffold and the prepared pinned source package.':
    '호환되는 System/Wizard 버전, 소유권이 확인된 관리형 Wizard 기본 틀 및 준비된 고정 버전 소스 패키지.',
  'The exact source is explicitly imported without starting a pipeline or replacing the running interface.':
    '파이프라인을 시작하거나 실행 중인 인터페이스를 교체하지 않고 정확한 소스를 명시적으로 가져옵니다.',
  '8.3 Build and verify Wizard': '8.3 Wizard 빌드 및 검증',
  'Imported Wizard source, matching controller recipe, registry and a trusted runner with sufficient build resources.':
    '가져온 Wizard 소스, 일치하는 컨트롤러 레시피, 레지스트리 및 빌드 자원이 충분한 신뢰할 수 있는 Runner.',
  'Required build/browser evidence verifies an immutable candidate image without promoting Production.':
    '필수 빌드/브라우저 증거로 변경 불가능한 후보 이미지를 검증하며 운영 환경에는 승격하지 않습니다.',
  '8.4 Wizard Review and Beta': '8.4 Wizard Review 및 Beta',
  'A verified candidate, reserved Review/Beta hosts, matching certificates and an explicitly provisioned helper.':
    '검증된 후보, 예약된 Review/Beta 호스트, 일치하는 인증서 및 명시적으로 프로비저닝된 도우미.',
  'Manual candidate environments can be deployed and removed without replacing the Production Wizard.':
    '운영 Wizard를 교체하지 않고 수동 후보 환경을 배포하거나 제거할 수 있습니다.',
  '8.5 Wizard Production and rollback': '8.5 Wizard 운영 환경 및 롤백',
  'Exact accepted candidate evidence, explicit promotion authority and a retained previous immutable image/checkpoint.':
    '정확한 승인 후보 증거, 명시적인 승격 권한 및 보존된 이전의 변경 불가능한 이미지/체크포인트.',
  'A reviewed plan switches the Wizard deliberately and preserves an inspectable rollback path.':
    '검토된 계획에 따라 Wizard를 명시적으로 전환하고 확인 가능한 롤백 경로를 유지합니다.',
  '8.6 Upgrade managed Wizard': '8.6 관리형 Wizard 업그레이드',
  'An owned managed project, accepted upgrade source, current repository head and a reserved CI slot.':
    '소유권이 확인된 관리형 프로젝트, 승인된 업그레이드 소스, 현재 저장소 HEAD 및 예약된 CI 슬롯.',
  'The reviewed migration preserves user changes and upgrades source or managed recipes through an ordinary merge request.':
    '검토된 마이그레이션은 사용자 변경 사항을 보존하며 일반 병합 요청으로 소스 또는 관리되는 레시피를 업그레이드합니다.',
  '8.7 One source-primary repository': '8.7 단일 소스 기준 저장소',
  'An existing private Wizard source project, registry, native checks and retained ownership/recovery inputs.':
    '기존 비공개 Wizard 소스 프로젝트, 레지스트리, 네이티브 검사 및 보존된 소유권/복구 입력값.',
  'One adopted repository supplies source, reviews, builds and immutable delivery evidence.':
    '연결한 단일 저장소가 소스, 검토, 빌드 및 변경 불가능한 배포 증거를 제공합니다.',
  '8.8 Managed build reference': '8.8 관리되는 빌드 참고 자료',
  'A supported imported Wizard source revision, matching managed recipe and trusted Docker build/browser runner.':
    '지원되는 가져온 Wizard 소스 리비전, 일치하는 관리형 레시피 및 신뢰할 수 있는 Docker 빌드/브라우저 Runner.',
  "The recipe's activation, required gates, toolchain and trust-store contracts can be verified.":
    '레시피의 활성화, 필수 검증, 도구 모음 및 신뢰 저장소 계약을 검증할 수 있습니다.',
  '9. Controller and recovery reference': '9. 컨트롤러 및 복구 참고 자료',
  "A clean accepted checkout, exact source/image identities, chosen persistence selector and the operation's private inputs.":
    '깨끗한 승인된 체크아웃, 정확한 소스/이미지 식별 정보, 선택한 영구 저장소 선택자 및 작업의 비공개 입력값.',
  'You can select the documented controller install, initialization, promotion or recovery-export operation and verify its receipts.':
    '문서화된 컨트롤러 설치, 초기화, 승격 또는 복구 내보내기 작업을 선택하고 실행 기록을 검증할 수 있습니다.',
  '9.1 Component and platform checks': '9.1 구성 요소 및 플랫폼 검사',
  'An accepted checkout with exact submodules, Docker and the capacity/isolation required by the selected check.':
    '정확한 서브모듈이 있는 승인된 체크아웃, Docker 및 선택한 검사에 필요한 자원과 격리 환경.',
  'The applicable component or platform checks produce reproducible evidence with explicit live-test boundaries.':
    '해당 구성 요소 또는 플랫폼 검사는 실제 환경 테스트의 경계를 명시하며 재현 가능한 증거를 생성합니다.',
  '9.2 Disposable platform acceptance': '9.2 일회용 플랫폼 인수 검사',
  'Trusted candidate code, an explicit capacity lease, isolated disposable state and required fixture/image inputs.':
    '신뢰할 수 있는 후보 코드, 명시적인 자원 임대, 격리된 일회용 상태 및 필수 픽스처/이미지 입력값.',
  'The candidate is checked against declared startup, migration and recovery boundaries, with owned cleanup recorded.':
    '명시된 시작, 마이그레이션 및 복구 경계에 따라 후보를 검사하고, 소유한 자원의 정리 결과를 기록합니다.',
  'Credential expiry': '인증 정보 만료',
  'Expiry valid': '유효 기간 내',
  'Expiring soon': '곧 만료됨',
  Expired: '만료됨',
  Revoked: '취소됨',
  'Unknown expiry': '만료일 알 수 없음',
  'Expiry status does not verify permissions or current authentication. Secret values stay on the server.':
    '만료 상태는 권한이나 현재 인증 여부를 검증하지 않습니다. 비밀 값은 서버에 남아 있습니다.',
  'GitLab automation project paths': 'GitLab 자동화 프로젝트 경로',
  'Enter one namespace/project path per line. Only these projects are inspected.':
    '한 줄에 namespace/project 경로를 하나씩 입력하세요. 입력한 프로젝트만 확인합니다.',
  'Warn before expiry (days)': '만료 사전 알림 (일)',
  'Save monitoring settings to form': '모니터링 설정을 양식에 저장',
  'Monitoring settings are saved to the form. Use Backup and Push, then reconnect and refresh to apply them.':
    '모니터링 설정을 양식에 저장했습니다. 백업과 보내기를 사용한 뒤 다시 연결하고 새로고침하여 적용하세요.',
  'Choose up to eight distinct project paths and a warning period between 1 and 90 days.':
    '서로 다른 프로젝트 경로를 최대 8개 선택하고 알림 기간을 1~90일로 설정하세요.',
  'Credential metadata is unavailable. Check GitLab readiness and retry.':
    '인증 정보 메타데이터를 사용할 수 없습니다. GitLab이 준비되었는지 확인하고 다시 시도하세요.',
  'Loading credential metadata…': '인증 정보 메타데이터를 불러오는 중…',
  'No automation projects are selected in the saved server configuration.':
    '저장된 서버 설정에 선택된 자동화 프로젝트가 없습니다.',
  'Metadata is cached for up to five minutes. Observed at:':
    '메타데이터는 최대 5분간 캐시됩니다. 확인 시각:',
  'Expiry date:': '만료일:',
  'Days remaining:': '남은 일수:',
  'No configured credential was observed for this project and purpose.':
    '이 프로젝트와 용도에 설정된 인증 정보가 확인되지 않았습니다.',
  'Source: local GitLab token metadata.': '출처: 로컬 GitLab 토큰 메타데이터.',
  'Source: operator-recorded date; the current external credential has not been verified.':
    '출처: 운영자가 기록한 날짜. 현재 외부 인증 정보는 검증되지 않았습니다.',
  'The provider or current permissions do not expose an expiry date.':
    '제공자 또는 현재 권한으로 만료일을 확인할 수 없습니다.',
  'Record external expiry date (optional)': '외부 만료일 기록 (선택 사항)',
  'Renewal instructions': '갱신 안내',
  'Refresh metadata': '메타데이터 새로고침',
  'Release metadata access': '릴리스 메타데이터 접근',
  'GitHub release publication': 'GitHub 릴리스 게시',
  'Container publication': '컨테이너 게시',
  'Diagnostics are blocked while maintenance is in progress or runner configuration has changed. Review the server state before retrying.':
    '유지보수 중이거나 Runner 설정이 변경되어 진단이 차단되었습니다. 다시 시도하기 전에 서버 상태를 확인하세요.',
  'Diagnostics are busy. Wait for the current checks before retrying.':
    '진단이 실행 중입니다. 현재 검사가 끝난 뒤 다시 시도하세요.',
  'The endpoint returned an unexpected HTTP status or an unrecognized registry response. Redirects are not followed.':
    '엔드포인트가 예상하지 못한 HTTP 상태 또는 인식할 수 없는 레지스트리 응답을 반환했습니다. 리디렉션은 따라가지 않습니다.',
  'System diagnostics': '시스템 진단',
  'Checks run only when you press a button. No pipeline, restart or configuration change is started.':
    '버튼을 눌러야 검사가 실행됩니다. 파이프라인, 다시 시작 또는 설정 변경은 실행하지 않습니다.',
  'Diagnostics are unavailable. Check the Sync connection, authentication and server configuration.':
    '진단을 사용할 수 없습니다. Sync 연결, 인증 및 서버 설정을 확인하세요.',
  'Diagnostics in progress…': '진단 진행 중…',
  'Registry target': '레지스트리 대상',
  'Configured GitLab registry': '설정된 GitLab 레지스트리',
  'Helper-image registry': '도우미 이미지 레지스트리',
  'Check connection': '연결 검사',
  'HTTP 401 with an authentication challenge proves endpoint reachability. It does not verify credentials, authorization or an image digest.':
    '인증 챌린지가 포함된 HTTP 401 응답은 엔드포인트에 도달할 수 있음을 확인합니다. 인증 정보, 권한 또는 이미지 다이제스트를 검증하지는 않습니다.',
  'Connection check results': '연결 검사 결과',
  Check: '검사',
  Result: '결과',
  Duration: '소요 시간',
  Details: '세부 정보',
  'not-checked': '검사하지 않음',
  'Registry HTTP': '레지스트리 HTTP',
  'The pull uses anonymous registry access through the selected runner’s verified host Docker socket. Runner-specific credentials and remote Docker hosts are not supported.':
    '선택한 Runner의 검증된 호스트 Docker 소켓을 통해 레지스트리에 익명으로 접근하여 다운로드합니다. Runner별 인증 정보와 원격 Docker 호스트는 지원되지 않습니다.',
  'Helper-image pull': '도우미 이미지 다운로드',
  'Try helper-image pull': '도우미 이미지 다운로드 시도',
  'Try helper-image pull may download layers and use disk/cache space on the selected runner’s Docker daemon. It does not prune or delete images. A timeout may leave a daemon pull running.':
    '이 테스트는 선택한 Runner의 Docker 데몬에 이미지 레이어를 다운로드하고 디스크/캐시 공간을 사용할 수 있습니다. 이미지를 정리하거나 삭제하지 않습니다. 시간이 초과되어도 데몬의 다운로드는 계속될 수 있습니다.',
  'Runner manager': 'Runner 관리자',
  'No configured running runner manager is available. The controller connection check remains available.':
    '설정된 실행 중인 Runner 관리자가 없습니다. 컨트롤러의 연결 검사는 계속 사용할 수 있습니다.',
  'Sync controller process network; this does not establish runner or Docker-daemon connectivity':
    'Sync 컨트롤러 프로세스 네트워크. Runner 또는 Docker 데몬의 연결 가능 여부를 확인하는 것은 아닙니다',
  'A preceding check failed; this step was not run.':
    '앞선 검사에 실패하여 이 단계는 실행하지 않았습니다.',
  'This check did not complete successfully. The result does not establish a root cause.':
    '이 검사를 성공적으로 완료하지 못했습니다. 이 결과만으로 근본 원인을 확인할 수는 없습니다.',
  'The server resolver returned an address. Subsequent checks use the first address; other addresses are not tested.':
    '서버의 이름 해석기가 주소를 반환했습니다. 이후 검사는 첫 번째 주소를 사용하며 다른 주소는 검사하지 않습니다.',
  'A TCP connection was established to the selected address and configured port.':
    '선택한 주소와 설정된 포트로 TCP 연결을 수립했습니다.',
  'TLS trust and certificate hostname verification succeeded using the controller trust store.':
    '컨트롤러 신뢰 저장소를 사용한 TLS 신뢰 및 인증서 호스트 이름 검증에 성공했습니다.',
  'The configured target uses HTTP; TLS was not checked.':
    '설정된 대상이 HTTP를 사용하므로 TLS는 검사하지 않았습니다.',
  'HTTP 401 authentication challenge received from /v2/. The endpoint is reachable; credentials, authorization and image availability remain unverified.':
    '/v2/에서 HTTP 401 인증 챌린지를 수신했습니다. 엔드포인트에 도달할 수 있지만 인증 정보, 권한 및 이미지 사용 가능 여부는 검증되지 않았습니다.',
  'Registry API responded successfully. Image availability and runner authentication remain unverified.':
    '레지스트리 API가 정상 응답했습니다. 이미지 사용 가능 여부와 Runner 인증은 검증되지 않았습니다.',
  'Host Docker daemon via /var/run/docker.sock; verified runner socket bind':
    '/var/run/docker.sock을 통한 호스트 Docker 데몬. Runner 소켓 바인딩 검증 완료',
  'Anonymous helper pull; runner-specific credential configuration is not verified':
    '익명 도우미 다운로드. Runner별 인증 정보 설정은 검증되지 않았습니다',
  'The selected daemon completed this exact helper-image pull. CI startup, runner credentials and other images remain unverified.':
    '선택한 데몬이 지정된 도우미 이미지의 다운로드를 완료했습니다. CI 시작, Runner 인증 정보 및 다른 이미지는 검증되지 않았습니다.',
  'The selected daemon did not confirm a completed pull. This result alone does not establish a network ban, credential failure or missing digest. Layers may have been cached; a timed-out daemon operation may continue.':
    '선택한 데몬에서 다운로드 완료를 확인하지 못했습니다. 이 결과만으로 네트워크 차단, 인증 정보 오류 또는 다이제스트 누락을 판단할 수 없습니다. 레이어가 캐시되었을 수 있으며 시간 초과된 데몬 작업이 계속 실행될 수 있습니다.',
  'Set up development previews': '개발 미리보기 설정',
  'Optional after Quickstart: prepare GitLab, its registry, an online Docker runner, DNS and exact-host HTTPS certificates first. Production keeps its accepted public release. Native source, build and browser checks take additional time.':
    '빠른 시작 후 선택적으로 설정합니다. 먼저 GitLab, 해당 레지스트리, 온라인 Docker Runner, DNS 및 정확한 호스트의 HTTPS 인증서를 준비하세요. 운영 환경은 승인된 공개 릴리스를 유지합니다. 네이티브 소스, 빌드 및 브라우저 검사에는 추가 시간이 필요합니다.',
  'Setup status': '설정 상태',
  'Select a namespace': '네임스페이스 선택',
  'Canonical Wizard source project': '기준 Wizard 소스 프로젝트',
  'System source project': 'System 소스 프로젝트',
  'Source selection': '소스 선택',
  'Import upstream or fork into a new private project':
    '업스트림 또는 포크를 새 비공개 프로젝트로 가져오기',
  'Use an existing private source project': '기존 비공개 소스 프로젝트 사용',
  'Project name in the selected namespace': '선택한 네임스페이스의 프로젝트 이름',
  'Public HTTPS Git origin ending in .git': '.git으로 끝나는 공개 HTTPS Git 원본',
  'Enable the existing System merge-request Wizard preview integration':
    '기존 System 병합 요청 Wizard 미리보기 통합 활성화',
  'Review (one explicitly leased HTTPS host)': 'Review (명시적으로 임대한 HTTPS 호스트 하나)',
  'Enable optional Beta': '선택적 Beta 활성화',
  'Exact HTTPS hostname': '정확한 HTTPS 호스트 이름',
  'Certificate path under /ssl': '/ssl 아래의 인증서 경로',
  'Private key path under /ssl': '/ssl 아래의 비공개 키 경로',
  'Saved settings contain intent only. Opening or fetching a backup never creates projects, starts pipelines or deploys environments. Deploy and Stop remain explicit native GitLab jobs; Production promotion is separate.':
    '저장된 설정에는 원하는 구성만 포함됩니다. 백업을 열거나 가져와도 프로젝트 생성, 파이프라인 시작 또는 환경 배포는 실행되지 않습니다. 배포와 중지는 네이티브 GitLab 작업으로 명시적으로 실행하며, 운영 환경 승격은 별도입니다.',
  'Preflight passed. Confirm the selected projects and hosts to start or resume native setup.':
    '사전 검사를 통과했습니다. 선택한 프로젝트와 호스트를 확인하여 네이티브 설정을 시작하거나 계속하세요.',
  'Desired settings saved for the next JSON/ZIP backup. Setup has not started.':
    '원하는 설정을 다음 JSON/ZIP 백업에 저장했습니다. 설정 작업은 시작하지 않았습니다.',
  'Review the desired setup settings.': '원하는 설정 내용을 검토하세요.',
  'Reserved Review URL': '예약된 Review URL',
  'Available after a successful manual deployment.': '수동 배포에 성공한 후 사용할 수 있습니다.',
  'Open native pipeline': '네이티브 파이프라인 열기',
  'Save desired settings': '원하는 설정 저장',
  'Check prerequisites': '준비 사항 검사',
  'Confirm setup / resume': '설정 확인 / 계속',
  'Setup is running…': '설정 진행 중…',
  '8.13 Set up development previews': '8.13 개발 미리보기 설정',
  '7.3 Coordinated backup': '7.3 통합 백업',
  '6.2 Credential expiry': '6.2 인증 정보 만료',
  '6.3 System diagnostics': '6.3 시스템 진단',
  '9.3 Native guided preview acceptance': '9.3 네이티브 안내형 미리보기 인수 검사',
  'A retained installation identity, matching native controller/source, TLS hosts and runner prerequisites are available.':
    '보존된 설치 식별 정보, 일치하는 네이티브 컨트롤러/소스, TLS 호스트 및 Runner 준비 사항을 갖추었습니다.',
  'Native shared Beta setup/binding, HTTPS deploy/stop and unchanged Production are verified; pipeline authorization uses an explicit contract verifier, without native MR/default-branch pipelines or System Review.':
    '네이티브 공유 Beta 설정과 바인딩, HTTPS 배포와 중지, 운영 환경 유지를 검증합니다. 파이프라인 권한 검증에는 명시적인 계약 검증기를 사용하며 네이티브 MR/기본 브랜치 파이프라인이나 System Review는 포함하지 않습니다.',
  'Healthy GitLab, registry and runners; selected source projects, exact preview DNS names and certificates.':
    '정상 상태의 GitLab, 레지스트리 및 Runner. 선택한 소스 프로젝트와 정확한 미리보기 DNS 이름 및 인증서.',
  'Explicit setup creates verified preview bindings while the accepted Production image remains selected.':
    '명시적으로 시작한 설정 작업은 선택된 승인 운영 이미지를 유지하면서 검증된 미리보기 연결을 생성합니다.',
  'A configured platform and the selected mounted external backup medium with sufficient free space.':
    '설정된 플랫폼 및 여유 공간이 충분하고 마운트된 선택 외부 백업 매체.',
  'A native Harvest and matching configuration ZIP form two independently retained recovery inputs.':
    '네이티브 Harvest와 일치하는 설정 ZIP이 각각 독립적으로 보관할 두 가지 복구 입력값을 구성합니다.',
  'An authenticated Sync connection and explicit automation project paths in saved configuration.':
    '인증된 Sync 연결 및 저장된 설정에 명시된 자동화 프로젝트 경로.',
  'Known expiry dates and honest unknown states guide renewal without exposing or rotating credentials.':
    '확인된 만료일과 명확히 표시된 알 수 없는 상태를 통해 인증 정보를 공개하거나 교체하지 않고 갱신을 준비합니다.',
  'An authenticated Sync connection and configured registry, helper image and managed runner pool.':
    '인증된 Sync 연결 및 설정된 레지스트리, 도우미 이미지와 관리형 Runner 풀.',
  'Bounded server checks and an optional explicit Docker pull distinguish connectivity from authentication and image availability.':
    '범위가 제한된 서버 검사와 선택적으로 명시해 실행하는 Docker 다운로드로 연결 가능 여부를 인증 및 이미지 사용 가능 여부와 구분합니다.',
  Korean: '한국어',
  'Platform operations': '플랫폼 운영',
  'Harvest and configuration backup': 'Harvest 및 설정 백업',
  'docs.searchResults_one': '“{{query}}”에 일치하는 장 {{count}}개',
  'docs.searchResults_other': '“{{query}}”에 일치하는 장 {{count}}개',
  'code.copyExample': '{{language}} 예제 복사',
  'status.skippedFiles': '(건너뛴 파일: {{count}}개',
};

export default korean;
