# System 후보의 선택적 Wizard Beta

System과 Wizard는 하나의 저장소를 공유합니다. 선택적 Wizard Beta는 고정
HTTPS 주소와 승인된 System 후보의 정확한 Wizard 이미지를 사용합니다. 추가
빌드나 전체 플랫폼 파이프라인을 시작하지 않습니다. Production 승격은 별도로
명시적으로 승인합니다. 일반 애플리케이션 프로젝트는 Review, Beta, Production을
유지합니다. 격리된 플랫폼 테스트는 임시 검증 설치이며 상시 Beta 플랫폼이 아닙니다.

## Beta 설정

기존 비공개 System 프로젝트에 루트 CI 구성, 보호된 기본 브랜치와 필수
파이프라인 및 토론 조건을 유지하세요. System 후보 검사용 Docker Runner를
구성하세요.

Wizard에서 **System Beta 구성**을 선택하세요. 기존 System 소스 프로젝트와 해당
네임스페이스를 선택하세요. System 프로젝트와 등록된 Wizard는 서로 다른 GitLab
네임스페이스에 속해도 됩니다. 정확한 HTTPS Beta 호스트와 `/ssl` 아래의 인증서 및
키 경로를 지정하세요. 소스 트리, DNS와 인증서 사전 검사 후 예약을 확인하세요.

MR 작업에는 MR Beta를 지원하는 검토된 컨트롤러가 필요합니다. System 프로젝트의
CI/CD 변수 `SYSTEM_BETA_SYNC_URL`을 컨트롤러의 HTTPS Sync 주소로 설정하세요.
예시는 `https://sync.example.com`입니다. 이 공개 주소는 MR 작업에서 사용할 수
있어야 합니다. `wizard-beta-client` 태그가 있는 프로젝트 Runner를 할당하세요.
호스트 마운트나 Docker 소켓 없이 비특권 Docker 실행기를 사용하고 Sync HTTPS
주소에 연결할 수 있도록 설정하세요. 작업은 수명이 짧은 자체 GitLab 작업 토큰을
사용합니다. 컨트롤러는 GitLab에서 작업과 Maintainer 권한을 확인합니다.

## Beta에서 병합 요청 검증

1. System 프로젝트에서 기본 브랜치를 대상으로 MR을 열고 현재 소스 커밋의 필수
   작업이 완료될 때까지 기다리세요.
2. Maintainer 또는 Owner로 해당 MR 파이프라인에서 `deploy:wizard-beta`를
   수동 실행하세요. 컨트롤러가 검증된 후보를 자동으로 지정하고 변경 불가능한
   Wizard 이미지를 배포합니다.
3. GitLab 환경 링크를 여세요. 작업 로그에서 해당 작업이 배포한 MR과 커밋을
   확인하고 MR이 열린 상태에서 변경을 검증하세요.
4. 다른 MR이나 변경된 커밋을 검증하려면 필수 검사를 통과한 해당 MR의 최신
   파이프라인에서 Deploy를 실행하세요. 공유 Beta는 마지막으로 성공한 수동 배포로
   전환하고 이전 후보를 정리합니다. 업데이트가 실패하면 기존 후보에 계속 접속할
   수 있습니다.
5. 검증이 끝나면 현재 Beta를 제공하는 파이프라인에서 `stop:wizard-beta`를
   실행하세요. 이전 파이프라인은 이후 배포를 중지할 수 없습니다.

GitLab은 각 MR의 환경을 `wizard-beta/<project-id>/mr-<iid>`로 기록하고 MR별로
배포 순서를 판단합니다. 모든 환경 링크가 가리키는 공유 Beta 호스트는 현재 배포된
후보를 제공합니다. MR이 닫힌 뒤 이 후보를 중지하려면 해당 파이프라인의 Stop
작업을 직접 실행하세요.

MR 작업은 MR 소스 커밋의 파이프라인(GitLab의 `detached` 유형)을 사용합니다.
컨트롤러는 배포 전에 현재 MR 헤드와 필수 작업을 검증합니다. Beta를 제공하는
파이프라인은 MR이 닫히거나 커밋이 바뀐 후에도 해당 배포를 중지할 수 있습니다.
공개 릴리스와 Production 승격은 별도 절차로 진행합니다.

## 보호된 기본 브랜치 후보 배포

System 후보가 모든 필수 검사를 통과한 후 비공개 JSON 입력 파일과 저장소의
운영자 도구를 사용하세요. 입력에는 operation, projectId, projectPath,
namespaceId, defaultBranch, pipelineId, candidateJobId, sourceCommit,
wizardSourceTree, helperImage, wizardImageId, wizardImageRef가 필요합니다.
승인된 후보 릴리스 메타데이터와 예약의 정확한 값을 사용하세요. 소스 커밋은 공유
저장소를, Wizard 트리는 커밋된 하위 디렉터리를 식별합니다. Stop을 위해 도우미
이미지를 보관하세요.

인증된 Sync 상태 엔드포인트 /projects/wizard/preview-setup에서 예약 작업 값을
읽으세요. 승인된 후보의 release.json에서 sourceRevision은 sourceCommit으로,
imageId는 helperImage로, wizardRegistryReference는 wizardImageRef로 옮기고
projectId, pipelineId, candidateJobId, wizardSourceTree, wizardImageId는 정확히
복사하세요. projectPath, namespaceId, defaultBranch는 같은 선택된 공유 GitLab
프로젝트에서 가져옵니다. Helper 이미지는 정확한 승인 소스/작업 라벨과 함께
컨트롤러의 Docker 호스트에 이미 있어야 하며 Stop을 위해 보존해야 합니다.
다른 파이프라인의 값은 이 예약에 권한을 부여할 수 없습니다.

```sh
system-bootstrapper system-beta bind plan /state/beta-input.json
system-bootstrapper system-beta bind apply /state/beta-input.json PLAN_HASH
```

정식 컨트롤러가 실행 중인 Docker 호스트의 검토된 체크아웃에서 Node 24와 해당
Docker 소켓 접근 권한으로 연결 도구를 실행하세요. 비공개 입력은 후보 선택이며
자격 증명 파일이 아닙니다. 정확한 해시를 적용하기 전에 계획을 검토하세요.
그다음 이미 승인된 보호 기본 브랜치 push 파이프라인을 열고 deploy:wizard-beta 또는
stop:wizard-beta를 수동으로 실행하세요. 이 선택적 작업은 활성화 프로젝트 변수 없이
존재하며 설정과 연결은 다른 파이프라인을 시작하지 않습니다. 실행기는 명시적으로
저장된 v2 연결을 읽고 현재 작업의 프로젝트, 파이프라인, 소스 커밋이 일치하는지
검사한 뒤 연결된 예약에서 정확한 HTTPS 호스트를 읽습니다. 연결이 없거나 오래되거나
다른 소유자이면 거부합니다. Deploy 클릭은 연결을 생성하지 않습니다. 기존에 남은
SYSTEM_BETA_OPERATION 및 WIZARD_BETA_HOST 변수는 일치해야 하며 불필요한 값은
의도적으로 제거하세요. 이 실행 경로에는 수동으로 준비한 API 토큰이 필요하지 않습니다.
성공한 실행과 소유 helper 정리 후 test-results/system-beta/environment.env가
GitLab 환경 링크용 SYSTEM_BETA_URL을 제공합니다. Deploy와 Stop은 기존 릴리스 아티팩트와 변경 불가능한 이미지를 재사용합니다. 라우팅 전에 프로젝트,
작업, 후보 파이프라인, 공유 소스 트리, 이미지 식별자, 저장소 및 업그레이드 승인과
브라우저 정리를 확인합니다. 임의 이미지 배포 엔드포인트는 없습니다. 빌드
아티팩트가 만료되어도 Stop은 가능합니다.

## 기존 설치와 복구

기존 JSON/ZIP 설정은 계속 읽을 수 있고 비활성 데이터로 취급됩니다. 백업을
열거나 가져와도 프로젝트나 배포가 생성되지 않습니다. 기존 미리보기 희망 설정은
사용자가 명시적으로 Configure System Beta를 선택할 때까지 버전 1로 유지됩니다.
Review 값을 Beta 호스트로 재해석하지 않습니다. 기존 저장소 식별자, 관리 소스
기록, 사용자 변경과 가져오기 이력도 유지됩니다.

새로운 System Review 배포와 연결은 폐지되었습니다. 기존 실행 중인 Review는
보관된 원래 작업과 연결을 사용하여 과거 실행기의 Stop 모드로 중지하세요.
그런 다음 소유권이 확인된 중지 라우트를 정리하세요. 전환 전에 대기 중이거나
퇴역한 리소스를 검사하세요. 정리는 정확한 작업, 프로젝트, 세대 및 라벨을 확인하며
Production이나 다른 프로젝트의 리소스를 삭제하지 않습니다. 충돌을 우회하려고
연결, 기록, 세대 하한선 또는 묘비를 삭제하지 마세요. Beta 설정은 활성, 대기,
퇴역 리소스나 아직 정리하지 않은 중지 라우트가 있으면 거부합니다.

```sh
system-bootstrapper system-review stop
system-bootstrapper project-environments-cleanup OPERATION
```

Stop 실행기에는 원래 작업 식별자와 보관된 도우미 이미지가 필요합니다. 원래
승인된 작업에서 실행하고 CI 증거를 꾸며내지 마세요. 해당 작업을 실행할 수
없다면 보관된 과거 릴리스 도구와 소유권 기록으로 복구하세요. 연결과 이력은
영구 컨트롤러 상태에 속하므로 일치하는 Harvest/Seed 복구에 함께 보관해야
합니다. 설정 백업은 서비스 데이터 백업과 별개입니다. 소스 레이아웃 필드가
없는 과거 릴리스는 별도 Wizard gitlink 식별자를 유지합니다. 그 커밋을 공유
트리로 재해석하지 마세요.

## 검증과 용량

구성 요소와 후보 검증은 계속 필수입니다. Beta 연결, 실행기 및 검증기 테스트는
다른 소유권, 오래된 작업, 이미지와 소스 불일치, 자격 증명 정리 및 아티팩트
만료 후 Stop을 검사합니다. 비교 가능한 승인 후보 실행의 시간과 리소스 사용량을
비교하세요. 선택적 Review 작업 제거만으로 격리된 전체 플랫폼 테스트가 단축되는
것은 아닙니다. 이 변경 자체가 측정된 절감 효과를 의미하지는 않습니다.

폐기 가능한 플랫폼 시나리오는 `native-lifecycle-with-contract-verifier`를 선언합니다.
공유 설정, 연결, Docker Beta 배포와 중지, 정확한 호스트 TLS, Production 보존,
소유 리소스 정리는 실제로 실행됩니다. 권한 검증기는 `contract-fixture` 증거를
사용합니다. 상위 후보가 아직 실행 중이므로 완료된 파이프라인으로 자기 자신에게 권한을
부여할 수 없습니다. 긍정·부정 계약은 production 검증기를 별도로 검사합니다.
Production 실행기에는 fixture 선택 스위치가 없습니다. 오프라인 테스트나 읽기 전용
사전 검사만으로 완료된 네이티브 실행이 입증되지는 않습니다.
