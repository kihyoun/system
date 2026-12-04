# 호스트 방화벽과 보안

2.1.0 설치 시 플랫폼보다 먼저 호스트 보호 기능을 구성합니다. 우선 호스트 콘솔에 접근할 수 있는지 확인하거나 명시적으로 허용한 SSH 관리 경로를 확보하세요. 제공업체의 외부 방화벽은 별도로 관리합니다. 설치된 Controller와 Wizard에 컨테이너 권한을 추가할 필요는 없습니다.

기본 정책은 IPv4와 IPv6를 보호합니다. 80번과 443번 포트는 TCP와 UDP에 공개됩니다. SSH용 22번과 2222번 포트는 허용 목록에 있는 출발지에서만 TCP를 허용하며 처음에는 목록이 비어 있습니다. 닫힌 포트에 새 TCP SYN 또는 UDP 흐름이 도달하면 해당 주소에서 시작하는 TCP 및 UDP 트래픽을 7일 동안 차단합니다. 임곗값이 1보다 크면 주소별 토큰 버킷으로 1분 단위의 발생 빈도를 계산합니다. 임곗값에 도달하기 전에도 닫힌 포트로 온 패킷은 폐기합니다.

## 정책 조회와 변경

인증한 Wizard에서 **Firewall & Security**를 열거나 호스트 CLI를 실행하세요. 두 인터페이스 모두 같은 서비스를 통해 선택한 설치의 정책에 접근합니다. Wizard는 Sync를 통해 비공개 Unix 소켓을 사용합니다. B 세대는 A 세대 방화벽에 접근하지 않고도 전체 정책을 검증할 수 있습니다.

```bash
sudo system-bootstrapper firewall status
sudo system-bootstrapper firewall stats
sudo system-bootstrapper firewall show
system-bootstrapper firewall verify --file /absolute/policy.json
sudo system-bootstrapper firewall set --file /absolute/settings.json
sudo system-bootstrapper firewall apply
```

전체 정책의 필드는 `enabled`, `ipv4`, `ipv6`, `publicPorts`, `restrictedPorts`, `banSeconds`, `threshold`, `whitelist`입니다. `set`은 변경할 설정만 받습니다. 아래의 허용 목록 명령은 즉시 적용됩니다. `reset`은 엄격한 기본값을 준비하며 검토 후 `apply`로 적용합니다. 현재 명령을 실행한 SSH 세션의 경로를 없애는 변경은 거부됩니다. Wizard는 공개 웹 관리 포트와 마지막으로 확보한 허용 목록 항목도 보호합니다. 이 경로를 의도적으로 제거하려면 호스트 콘솔을 사용하세요.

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

실제로 신뢰하는 공인 주소 또는 CIDR을 입력하세요. 플랫폼 시작 전에 호스트 콘솔에서 관리 출발지를 허용할 수 있습니다. SSH로 승인된 변경을 할 때는 권한을 전환해도 세션의 `SSH_CONNECTION` 환경 변수가 유지되어야 CLI가 해당 경로를 보호할 수 있습니다. 로그는 ISO 형식의 UTC 시각으로 `--from`과 `--to`를 지정해 필터링할 수 있습니다. Wizard에서는 차단 목록과 허용 목록을 검색하고 페이지별로 조회할 수 있습니다.

## 호스트 수준의 적용과 상태 보존

호스트가 관리하는 nftables 테이블은 목적지 NAT와 Docker 포트 포워딩보다 먼저 적용됩니다. 차단 여부를 검사하기 전에 이미 연결되었거나 연관된 트래픽을 보존하고 필수 네트워크 제어 트래픽과 DHCP 클라이언트 응답을 허용합니다. 호스트에 할당한 주소와 설정된 공개 호스트 이름에서 도출한 출발지 예외는 자기 차단을 방지합니다. SSH 접근에는 별도의 허용 목록이 적용됩니다. 로컬 출발지가 루프백이나 컨테이너 브리지를 거쳐 설치의 공개 주소에 접근할 때도 닫힌 포트를 차단합니다. 공개 호스트 이름을 추가할 때 DNS와 NAT 구성을 검토하세요.

UFW는 다른 규칙을 유지하며 관리 대상 공개 엔드포인트와 신뢰하는 SSH 경로에 표식이 있는 허용 규칙을 사용합니다. firewalld가 활성 상태이면 운영자가 관리 주체를 확인할 때까지 변경이 중단됩니다. 독립된 다른 정책이 연결을 차단할 수 있습니다. 전용 Fail2Ban 프로세스가 실패한 SSH 인증을 감시합니다. 해당 차단 기록과 원래 만료 시각은 거부된 연결과 같은 커널 차단 집합에 반영됩니다. 지원하는 로컬 GitLab SSH 로그가 나타나면 그 로그도 감시합니다. 로그가 없어도 패킷 보호와 호스트 SSH 감시는 계속됩니다.

호스트는 Fail2Ban에서 가져온 차단 항목이나 재부팅 후 복원하는 차단 항목을 nftables에 제출하기 직전에 남은 유효 시간을 계산합니다. 검증 중에 만료된 항목은 제외합니다. 수동 차단에 설정한 유효 시간은 호스트가 해당 규칙을 제출할 때부터 시작합니다.

검토된 `infrastructure/firewall/` 디렉터리에는 적용 순서대로 정의한 nftables 규칙인 `nftables.json`, 지원하는 UFW 허용 규칙인 `ufw.json`, 그리고 Fail2Ban 및 systemd 설정이 들어 있습니다. 빌드 시 두 정책 파일을 검증하고 CLI 및 후보 이미지와 함께 배포하는 런타임에 포함합니다. 운영자는 Wizard의 방화벽 및 보안 메뉴 또는 CLI에서 설정을 바꿀 수 있습니다. 런타임은 검증한 설정과 감지한 주소를 검토된 규칙에 적용합니다.

systemd 유닛은 NestJS, Wizard, Docker와 독립적으로 정책을 적용합니다. 설치를 옮길 때 선택한 운영 저장소의 비공개 `configuration/.firewall` 디렉터리를 보관하고 root 소유권과 제한된 권한을 유지하세요. 교체 호스트 구성 시 이 상태를 사용합니다. 재부팅하면 체크포인트에서 유효한 차단과 원래 만료 시각을 복원합니다. 차단 기간 변경은 이후 차단에 적용됩니다. 갱신 타이머와 정상 종료 시 체크포인트를 저장합니다. 타이머는 부팅 15초 후에 첫 갱신을, 이후에는 직전 갱신 서비스가 끝난 시점에서 15초 후에 다음 갱신을 예약합니다. 실제 시작 시점은 systemd 타이머의 정확도에 따라 달라집니다. 갑작스러운 중단으로 마지막으로 저장에 성공한 체크포인트 이후의 변경이 사라질 수 있습니다. 인증과 복구에는 독립적인 수단을 유지하세요.

차단 또는 차단 해제 명령이 `firewall-state-busy`를 반환하면 상태 잠금을 얻지 못해 차단 목록이 바뀌지 않은 것입니다. 오래 걸리는 갱신이 잠금을 보유 중이면 완료될 때까지 기다린 뒤 거부된 명령을 다시 실행하세요. 명령의 실행 결과가 불분명하다면 다시 실행할지 결정하기 전에 `system-bootstrapper firewall banned`로 확인하세요.

차단 패킷 수는 커널 카운터 값입니다. 고유 차단 IP는 최근 24시간 동안 관찰한 서로 다른 주소입니다. 활성 차단은 같은 주소가 Fail2Ban과 nftables에 모두 있어도 한 번만 셉니다. 과거 차단 횟수와 과거에 차단된 서로 다른 IP 수는 별도로 집계합니다. 커널 로그는 발생 속도가 제한되며 보관 기록에도 크기 제한이 있습니다. 기록이나 집합이 가득 차면 과거 내역이 불완전할 수 있지만 닫힌 포트는 계속 보호됩니다.

허용되지 않은 패킷 하나는 잘못 지정한 목적지나 위조된 출발지에서 비롯될 수 있습니다. 특히 UDP와 개별 TCP SYN에서 주의하세요. 타인이 다른 주소를 차단하도록 유도할 수 있습니다. 업링크에서 출발지 위조 방지 설정을 확인하고 신뢰하는 관리 네트워크만 허용하세요. 호스트에 맞는 임곗값과 차단 기간을 선택하세요. 제공업체의 필터와 독립적인 콘솔 접근 수단도 유지하세요.

## 기존 설치와 복구

검토된 체크아웃과 네이티브 호스트 의존 항목을 준비한 후 기존 호스트에서 `system-bootstrapper firewall install`로 유닛을 설치할 수 있습니다. 후속 세대 설치로 관리 유닛이 바뀌면 설치기가 선택한 CLI로 정책 적용 상태를 갱신하고 실행 중인 제어 서비스를 새 런타임으로 재시작합니다. 예약된 체크포인트가 끝나도록 설치기는 필요한 잠금을 획득할 때마다 최대 30초 동안 기다립니다. 부팅 초기에 비공개 소켓이 열릴 수 있으며, 제어 서비스는 규칙 적용이 완료된 뒤 요청을 처리합니다.

플랫폼 이미지를 갱신하더라도 호스트의 Node 및 CLI 설치는 독립적으로 관리합니다. 이전 호스트 런타임을 제거하기 전에 검토한 후속 세대의 Node, CLI, 체크아웃으로 방화벽 설치 명령을 실행하세요. 전환 중에는 선택한 영구 저장소 환경과 구성 상태를 그대로 사용합니다.

```bash
sudo /opt/reviewed-runtime/node \
  /opt/reviewed-runtime/cli/node_modules/@systembootstrapper/cli/dist/cli/main.js \
  firewall install --checkout /absolute/reviewed-checkout \
  --persistence-env /etc/system-bootstrapper/persistence.env
sudo systemctl show system-bootstrapper-firewall.service -p ExecStart -p ExecStop
sudo systemctl status system-bootstrapper-firewall-control.socket \
  system-bootstrapper-firewall-fail2ban.service
```

경로는 예시입니다. 해당 설치에 선택된 root 소유 런타임과 소스를 사용하세요. 설치를 마친 후 후속 CLI 경로를 확인하고 인증된 Wizard에서 방화벽 상태를 조회한 다음 이전 런타임을 정리하세요. 점검 중에는 콘솔을 사용하거나 보호된 SSH 세션 정보를 유지하세요. 소유 주체가 불분명한 기존 방화벽은 유지합니다. 지원하는 기존 정책에는 별도 검토 및 마이그레이션 명령이 있습니다. 다른 관리 경로가 없으면 호스트 콘솔에서 실행하세요.

```bash
sudo system-bootstrapper firewall migration-plan > /absolute/private/firewall-plan.json
sudo system-bootstrapper firewall migrate --file /absolute/private/firewall-plan.json
```

계획은 지원되는 기존 테이블과 이에 대응하는 root 소유 소스 및 서비스 관리 설정의 지문을 기록합니다. 적용하기 전에 명시된 파일과 jail을 검토하세요. 계획이 바뀌거나, 테이블 형식이 알려진 구조와 다르거나, 차단의 원래 만료 시각을 판단할 수 없으면 마이그레이션이 중단됩니다. 다른 테이블과 jail은 보존하며 검토한 기존 규칙 파일은 원래 위치 옆에 보관합니다. 관리 정책과 제공업체 규칙, 호스트 SSH 데몬 설정은 별도로 유지됩니다.

시간 제한이 있는 집합 항목에 개별 차단 기간이 없으면 마이그레이션은 집합의 기본 시간 제한을 사용할 수 있습니다. 마이그레이션은 기존 nftables 테이블을 각각 읽고, 읽는 시점의 남은 시간으로 각 차단의 원래 만료 시각을 정합니다. 관리 대상 테이블을 활성화할 때와 실패 후 기존 테이블을 복원할 때 남은 차단 시간을 다시 계산합니다. 두 작업 모두 nftables 타이머 정밀도 범위에서 시간이 남아 있는 차단만 적용합니다.

활성 상태인 기존 systemd 유닛은 실행 중인 프로세스가 없는 `oneshot` 유닛이어야 하며, 상태는 `active (exited)`이고 `ExecStop`이나 `ExecStopPost` 동작이 없어야 합니다. 마이그레이션은 기존 유닛의 부팅 시 자동 시작을 끄고, 새 방화벽을 구성하는 동안에는 기존 유닛을 그대로 둡니다. 새 방화벽 구성이 성공한 뒤에만 기존 유닛을 중지합니다. 구성이 실패하면 기존 유닛을 다시 시작하거나 기존 규칙 파일의 오래된 차단을 다시 적용하지 않고도 실행 중이던 규칙을 복원할 수 있습니다.

중지 명령의 응답을 받지 못하면 마이그레이션은 유닛의 실제 상태를 확인합니다. 기존 유닛이 중지되었는지 확인할 수 없다면 `systemctl status`로 기존 유닛을, `firewall status`로 관리 정책을 확인하세요. 새 정책은 설치된 상태로 유지되고 기존 유닛의 부팅 시 자동 시작은 계속 꺼져 있습니다.

롤백할 때는 검토한 Fail2Ban jail 중 마이그레이션에서 중지했고 여전히 실행되지 않는 jail만 다시 불러옵니다. 각 jail의 상태를 읽어 다시 실행 중인지 확인합니다. 다른 jail의 상태는 그대로 유지됩니다.

정책 적용이 실패하면 소유권을 확인할 수 있는 이전의 정상 설정으로 되돌립니다. 결과를 확인하려면 `firewall status`와 해당 systemd 유닛의 저널을 조회하세요. 호스트 구성 중 실패하면 `configuration/.firewall/provision-recovery.json`에 이전 정책과 서비스 상태가 남을 수 있습니다. 재시도하기 전에 호스트 콘솔에서 실행 중인 커널 테이블 및 명시된 유닛과 대조하세요. 실제 상태를 확인한 뒤 기록을 지울 때는 운영자의 복구 자료에 먼저 보관하세요. 다른 방화벽 테이블을 일괄 초기화하지 마세요.

## 검증

단위 테스트는 입력 검증, 형식이 정의된 CLI 관리 명령과 롤백을 검사합니다. 후보 검사는 테스트용으로 파생된 Controller 이미지를 기존 일회용 데몬에 로드합니다. 검사 환경에는 외부 네트워크 접근이나 호스트 및 Docker 소켓 마운트가 없습니다. 별도 커널 네임스페이스에서 두 IP 계열, DNAT 이전 제한, DHCP 응답, 로컬 접근, 신뢰하는 SSH 및 원래 차단 유효 기간을 확인합니다. 격리된 네임스페이스가 없거나 검사가 실패하면 게시를 중단합니다. 전체 후보에서는 설정된 GitLab 호스트 이름을 조회하고 호스트, Controller, 컨테이너 브리지 및 Runner에서 설치한 규칙을 통과하는 신뢰된 HTTPS 연결을 확인합니다. 안내형 CI 흐름 동안 정책을 유지하며 정리할 때는 소유한 테스트 규칙이 제거되었는지 검증합니다.

전용 네임스페이스 검사는 마이그레이션 전과 의도적으로 지연시킨 구성 실패 후에 커널의 실제 차단 만료 시각을 읽습니다. 롤백이 nftables 타이머 정밀도 범위에서 원래 만료 시각을 보존하고, 만료된 차단을 다시 추가하지 않으며, 소유권 파일과 허용 목록을 복원하고, 다른 테이블은 변경하지 않는지 확인합니다.

애플리케이션을 빌드한 뒤 nftables, iproute2 및 util-linux가 설치된 Linux에서 다음 명령으로 네임스페이스 검사를 실행하세요.

```bash
node --test tests/firewall/policy.js tests/firewall/service.js
node tests/firewall/namespace.js
```

이 검사는 사용자, 네트워크 및 마운트 네임스페이스가 각각 분리되어 있어야 방화벽을 구성합니다. 자체 비공개 링크와 주소만 사용합니다.

일회용 검증 컨테이너는 네임스페이스를 생성하기 위해 `SYS_ADMIN` 권한을, 자신의 UID 0을 새 사용자 네임스페이스에 매핑하기 위해 `SETFCAP` 권한을 사용합니다. 커널은 해당 네임스페이스 안에서 네트워크 관리를 허용합니다. 컨테이너의 루트 파일시스템은 읽기 전용이며, 전용 임시 파일시스템에서는 프로그램을 실행할 수 없습니다. UID 매핑 규칙은 [user_namespaces(7)](https://man7.org/linux/man-pages/man7/user_namespaces.7.html)에서 확인할 수 있습니다.

후보 검증 결과에 `firewall-native-namespace-isolation-required`가 기록되면 실행을 시작한 프로세스나 상속한 네임스페이스 핸들을 확인하는 데 실패했다는 뜻입니다. `firewall-native-namespace-creation-refused`는 네임스페이스를 생성하거나 사용자 ID를 매핑할 때 `unshare`가 권한 부족을 보고했다는 뜻입니다.

### 재부팅과 후속 런타임 검증

후보 CI는 전용 nftables 검사를 마친 뒤 플랫폼 서비스를 시작하기 전에 호스트 수명 주기를 검증합니다. 테스트 이미지가 해당 소스와 작업에서 생성되었는지 확인합니다. 게스트의 두 런타임 경로에는 모두 후보 소스의 컴파일 결과를 설치합니다. 릴리스 검사에는 원래 후보의 성공한 검사 단계와 버전이 명시된 재부팅 검증 기록이 필요합니다. 검증 이미지 빌드 시 서명된 Ubuntu 입력과 정확히 일치하는 커널 패키지를 준비합니다. 네트워크가 없는 컨테이너에서 전용 테스트 디스크를 사용해 TCG로 부팅합니다.

`tests/firewall/systemd-guest.js`는 오프라인 x86-64 QEMU 게스트에서 별도로 호스트 수명 주기를 검사합니다. Linux 검증 호스트에 QEMU와 BIOS, libarchive를 지원하는 `e2fsprogs`, XZ를 지원하는 GNU tar, Node 및 CPU 슬롯 두 개를 준비하세요. 한 번에 하나의 VM을 실행하며 메모리 896 MiB와 게스트 전용 2 GiB 희소 디스크를 사용합니다. 두 번의 부팅에 사용할 수 있는 시간은 총 13분입니다. 다음 검증 단계를 완료할 때까지 첫 부팅에서는 4분, 두 번째 부팅에서는 3분을 허용합니다. 새 검증 단계의 완료가 확인될 때만 비활성 타이머를 다시 시작합니다. 전체 시간 제한은 고정되어 있습니다. 실패 보고서에는 몇 번째 부팅인지, 실패 유형과 마지막으로 확인된 단계가 표시됩니다. 세 검증 구간에서는 오류 코드에 `-during-<operation>` 접미사가 `-after-<milestone>` 뒤에 붙을 수 있습니다. 해당 구간은 `offline-packages-installed`(기존 방화벽 마이그레이션 롤백), `initial-runtime-ready`(차단 검증), `reboot-services-ready`(재부팅 후 검증)입니다. 이 접미사는 구간별 고정 목록에서 마지막으로 보고된 작업을 나타냅니다. 재부팅 후의 `probe-traffic-counter` 또는 `check-ban-deadlines`가 그 예입니다. 작업 메시지는 진단용이며, 확인된 검증 단계와 두 시간 제한은 그대로 유지됩니다. 두 번째 부팅의 첫 검증 단계에 도달하기 전에 전용 업링크 설정이 실패하면 `-after-no-milestone` 뒤에 작업 이름이 붙을 수 있습니다. 예를 들어 테스트 링크 생성 중에는 `-during-uplink-create-veth`가 붙습니다.

두 번의 QEMU 부팅이 모두 정상적으로 종료되면 검증 호스트는 `debugfs`(`e2fsprogs`에 포함)를 사용해 전용 ext4 테스트 디스크를 읽기 전용으로 엽니다. 완료 검증 기록의 첫 번째 부팅 ID와 실행마다 생성한 일회용 값이 각각 일치하는지 확인합니다. 또한 두 번째 부팅 ID가 첫 번째와 다른지, 필수 검증 필드가 모두 스키마에 맞는지 검사합니다. 검증 기록이 없거나 읽을 수 없으면 `firewall-native-host-disk-receipt-unavailable`을 보고합니다. 검증 기록이 유효하지 않으면 `firewall-native-host-disk-receipt-invalid`를 보고합니다.

같은 호스트에서 다른 게스트 검사에 쓰는 Runner 임대를 확보하세요. 게스트에는 가상 NIC, 공유 호스트 파일시스템, Docker 소켓이 없습니다. 자체 veth 링크에서 문서용 주소만 사용해 허용된 TCP 상태 확인 연결을 검사합니다.

Ubuntu 26.04 Minimal Cloud의 `amd64-root.tar.xz` 이미지를 선택하고 서명된 SHA256 목록을 검증하세요. [Ubuntu 클라우드 이미지 릴리스](https://cloud-images.ubuntu.com/minimal/releases/resolute/)

검증 호스트 배포판에서 제공하는 QEMU 실행 파일과 펌웨어를 준비하세요. virtio PCI, virtio block, ext4가 내장된 Ubuntu 범용 커널과 정확히 일치하는 모듈 디렉터리가 필요합니다. 선택한 루트 아카이브용 Ubuntu `ufw`, `fail2ban`, `nftables` 및 의존 패키지를 오프라인 `.deb` 파일로 준비합니다. 게스트의 패키지 상태와 준비된 Ubuntu 26.04 패키지 색인으로 필요한 파일을 확인하세요. 다음 명령은 검증 호스트에 패키지를 설치하지 않고 테스트 작업 디렉터리에 다운로드합니다.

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

현재 체크아웃과 방화벽을 지원하는 검토된 이전 체크아웃 각각에서 `npm --prefix apps/bootstrapper ci`와 `npm --prefix apps/bootstrapper run build`를 실행하세요. 런타임 경로 변경만 검사할 때는 현재 체크아웃으로 서로 독립적인 두 런타임 경로를 준비해도 됩니다. 검증에 사용할 입력의 절대 경로를 설정하고 현재 체크아웃에서 실행합니다. 기본 가속 방식은 TCG입니다. KVM을 구성한 검증 호스트에서는 `SYSTEM_TEST_GUEST_ACCELERATOR=kvm`을 지정할 수 있습니다.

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

성공한 `system-firewall-host-reboot-v1` 기록은 신규 설치의 SSH 접근 보호, 실제 UFW와 전용 Fail2Ban, systemd 서비스 재시작과 게스트 재부팅, 원래의 차단 만료 시각, 허용 목록 보존, 런타임 경로 변경 성공 및 사용할 수 없는 후속 유닛의 롤백을 확인합니다. 예약된 체크포인트와 운영자 명령 모두 차단 목록을 바꾸기 전에 잠금 경합을 알리고, 잠금이 해제된 후 명령이 성공하는지도 확인합니다.

재부팅 후 게스트는 호스트 방화벽의 제어 소켓과 서비스, 갱신 타이머와 서비스를 중지합니다. 해당 유닛이 비활성 상태이고 Docker가 없는 동안 허용된 트래픽을 검사하고, 커널의 nftables 카운터로 연결이 차단되었음을 확인합니다. 그런 다음 제어 소켓과 갱신 타이머를 다시 시작하고 제어 서비스가 응답하는지 확인합니다.

Docker와 GitLab, Runner 및 공개 도메인의 연결은 전체 후보 플랫폼에서 검사하세요.
