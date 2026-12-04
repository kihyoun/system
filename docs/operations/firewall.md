# Host firewall and security

The accepted 2.1.0 installation provisions host protection before starting
the platform. Establish access to the host console or retain an explicitly
allowed SSH management source first. The provider's external firewall remains
a separate boundary. No additional container capabilities are required by the
installed Controller or Wizard.

The default policy protects IPv4 and IPv6. TCP and UDP ports 80 and 443 are
public. SSH ports 22 and 2222 accept TCP only from the operator's whitelist,
which starts empty. A new TCP SYN or UDP flow to a closed port triggers a
seven-day ban across unsolicited TCP and UDP traffic. A threshold above one
uses a per-address token bucket over one minute. Closed-port traffic is still
dropped before that threshold is reached.

## Inspect and change policy

Open **Firewall & Security** in the authenticated Wizard or run the host CLI.
Both use the selected installation's policy and the same service. The Wizard
uses a private Unix socket through Sync. Generation B can validate a full policy
without access to Generation A's firewall.

```bash
sudo system-bootstrapper firewall status
sudo system-bootstrapper firewall stats
sudo system-bootstrapper firewall show
system-bootstrapper firewall verify --file /absolute/policy.json
sudo system-bootstrapper firewall set --file /absolute/settings.json
sudo system-bootstrapper firewall apply
```

The full policy fields are `enabled`, `ipv4`, `ipv6`, `publicPorts`,
`restrictedPorts`, `banSeconds`, `threshold` and `whitelist`.
`set` takes a settings patch. Whitelist changes use the distinct commands
below and take effect immediately. `reset` stages the aggressive defaults
for review before `apply`. Changes that remove the current SSH route
reported by the invoking session are refused. The Wizard also protects the
public web administration ports and the last established whitelist entry.
Use the host console to make an intentional change that removes those routes.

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

Use your actual trusted public address or CIDR. An administrative source can
be allowed from the host console before starting the platform. When invoking
an approved change through SSH, preserve the session's `SSH_CONNECTION`
environment variable across the privilege boundary so the CLI can protect that
path. Logs can also be filtered with ISO UTC timestamps using `--from` and
`--to`. The Wizard has searchable and paginated ban and whitelist views.

## Native enforcement and state

The host owns an nftables table ahead of destination NAT and Docker port
forwarding. It preserves established and related connections before checking
any ban, accepts essential network-control traffic and preserves DHCP client
replies. Source IP exemptions derived from the host's assigned addresses and
configured public hostnames prevent a self-ban. Those exemptions do not grant
SSH access. The same closed-port decision applies when a local source reaches
one of the installation's public addresses through loopback or a container
bridge. Review your DNS and NAT arrangement when adding a new public hostname.

UFW retains unrelated rules and uses tagged allowances for the managed
public and trusted SSH endpoints. An active firewalld service blocks changes
until the operator resolves ownership. Other independently installed policies
can still block connections they govern. A scoped Fail2Ban process observes
SSH authentication failures. Its evidence and original expiries enter the same
kernel ban sets as denied connections. GitLab SSH log monitoring activates when
the supported local log appears. Missing GitLab logs do not disable packet
protection or host SSH monitoring.

The host calculates the remaining lifetime of an imported Fail2Ban ticket or a
restored ban immediately before submitting it to nftables. It omits tickets
that expired during validation. A manual ban's configured duration starts when
the host submits its rule.

The reviewed `infrastructure/firewall/` directory contains the ordered nftables
rule expressions in `nftables.json` and the supported UFW allowances in
`ufw.json`, alongside the Fail2Ban and systemd definitions. The build validates
and embeds both policy files in the runtime distributed with the CLI and
candidate images. Operators change settings through Firewall & Security or the
CLI. The runtime combines those typed settings and discovered addresses with the
reviewed rules.

The systemd units maintain enforcement without NestJS, the Wizard or Docker.
Save the selected live storage's private `configuration/.firewall` directory
when moving the installation; retain its root ownership and restrictive modes.
Reuse that state when provisioning the replacement host. On reboot the
checkpoint restores unexpired bans with their original deadlines. Adjusting ban
duration affects future bans. The refresh timer and orderly shutdown save
checkpoints. The timer targets its first refresh 15 seconds after boot and
later refreshes 15 seconds after the previous refresh service finishes.
Actual start times depend on systemd timer accuracy. An abrupt loss can
discard changes made since the last successful checkpoint. Avoid relying on
firewall state for authentication or recovery.

If a ban or unban command reports `firewall-state-busy`, it could not acquire
the state lock and changed no bans. If a long refresh holds the lock, wait for
the refresh to finish before retrying the rejected command. If the command's
outcome is unclear, check `system-bootstrapper firewall banned` before deciding
whether to retry.

Blocked packets are kernel counters. Unique blocked IPs are addresses observed
in the rolling 24-hour set. Active bans count each address once, even if it
appears in Fail2Ban and nftables. Historical ban events and unique historically
banned IPs are separate counts. The kernel logs are rate limited and retained in
a bounded event ledger. A saturated ledger or set can limit historical
coverage without making a denied port public.

A single unauthorized packet can reflect a mistaken destination or a forged
source address, particularly for UDP or an isolated TCP SYN. An attacker can
try to induce a ban against another address. Validate uplink anti-spoofing,
whitelist only trusted management networks and choose a threshold and duration
suited to the host. Provider filtering and independent access to the console
remain useful controls.

## Existing installations and recovery

An existing host can provision the current units with
`system-bootstrapper firewall install` after preparing the reviewed checkout
and native host dependencies. When provisioning a successor changes the managed
units, the installer refreshes enforcement with the selected CLI and restarts
an active control service on that runtime. The installer waits up to 30 seconds
for each required lock acquisition while a scheduled checkpoint finishes. At boot the private socket can open
early. Requests wait for enforcement before the control service handles them.

Updating the platform images leaves the host
Node and CLI installation independent. Before removing an older host runtime,
run the installed firewall provisioner with the reviewed successor's Node,
CLI and checkout. Keep the selected persistence environment and configuration
state the same across the change.

```bash
sudo /opt/reviewed-runtime/node \
  /opt/reviewed-runtime/cli/node_modules/@systembootstrapper/cli/dist/cli/main.js \
  firewall install --checkout /absolute/reviewed-checkout \
  --persistence-env /etc/system-bootstrapper/persistence.env
sudo systemctl show system-bootstrapper-firewall.service -p ExecStart -p ExecStop
sudo systemctl status system-bootstrapper-firewall-control.socket \
  system-bootstrapper-firewall-fail2ban.service
```

The paths are examples. Use the root-owned runtime and source selected for your
installation. After provisioning, verify the successor CLI path and retrieve
Firewall & Security status through the authenticated Wizard before retiring the
predecessor. Use the console or retain the protected SSH session details during
these checks. An ambiguous pre-existing firewall is retained.
The recognized legacy policy has a separate review and migration command.
Run it from the host console if another management path is unavailable.

```bash
sudo system-bootstrapper firewall migration-plan > /absolute/private/firewall-plan.json
sudo system-bootstrapper firewall migrate --file /absolute/private/firewall-plan.json
```

The plan fingerprints the supported legacy tables and the corresponding
root-owned source and supervisor configuration. Review these exact files and
jails before applying. A changed plan, an unknown table shape or a ban whose
original deadline cannot be determined stops migration. The tool leaves
unrelated tables and jails in place and archives the reviewed legacy rules file
beside its original location. The managed policy remains separate from
provider rules and the host SSH daemon configuration.

The set's default timeout can supply the duration for a timed member with no
duration of its own. Migration reads each legacy nftables table separately and
uses the time remaining at that read to determine each ban's original deadline.
It recalculates the remaining time when activating the managed tables and again
when restoring the legacy tables after a failure. Only bans with time left are
carried into either transaction, within nftables timer precision.

An active legacy systemd unit must be a process-free `oneshot` in the
`active (exited)` state with no `ExecStop` or `ExecStopPost` actions. Migration
disables automatic startup and leaves the unit idle during provisioning. It
stops the old unit only after provisioning succeeds. On failure, this lets
rollback restore the live rules without restarting the old unit and replaying
stale bans from its rules file.

If the stop command loses its reply, migration checks the actual unit state.
If it cannot confirm retirement, inspect the legacy unit with `systemctl status`
and the managed policy with `firewall status`. The new policy remains installed
and the old unit remains disabled at boot.

During rollback, migration reloads only reviewed Fail2Ban jails that were
stopped and are still missing. It checks their status to confirm they are
running again. Unrelated jails keep their state.

A failed policy apply reinstates the previous working configuration where its
ownership can be confirmed. Inspect `firewall status` and the scoped systemd
journal if the result needs inspection. A failed host provisioning operation
can leave `configuration/.firewall/provision-recovery.json` with the previous
policy and service state. Use the host console to compare it against the
running kernel table and exact named units before retrying. Save the journal
with the operator's recovery records before deliberately clearing it after the
native state is known. Never flush unrelated firewall tables.

## Verification

The ordinary unit tests exercise validation, typed CLI management and
rollback. The candidate gate loads a test-only derivative of the candidate
Controller into the existing disposable daemon with no network access and no
host or Docker socket mounts. Its nested private kernel fixture verifies both
IP families, pre-DNAT restrictions, DHCP replies, local access, trusted SSH and
the original ban lifetime. A missing private namespace or failed check blocks
publication. The full candidate also resolves its configured GitLab hostname
and verifies trusted HTTPS through the installed rules from the host, the
Controller, the container bridge and the runner. It keeps that policy active
through the candidate's guided CI workflow and verifies removal of its owned
test rules during cleanup.

The private namespace fixture reads real kernel ban deadlines before migration
and after a deliberately delayed provisioning failure. It checks that rollback
preserves the original expiry within nftables timer precision, leaves expired
bans absent, restores the ownership files and allowlists, and leaves unrelated
tables unchanged.

Run the namespace fixture locally after building the application on a
Linux system with nftables, iproute2 and util-linux:

```bash
node --test tests/firewall/policy.js tests/firewall/service.js
node tests/firewall/namespace.js
```

The namespace fixture refuses to program the firewall without separate user,
network and mount namespaces. It uses only its private links and addresses.

The disposable verifier starts with `SYS_ADMIN` to create namespaces and
`SETFCAP` to map its UID 0 into the new user namespace. The kernel grants
network administration within that namespace. The container has a read-only
root and a private, non-executable temporary filesystem. See the UID mapping
rules in [user_namespaces(7)](https://man7.org/linux/man-pages/man7/user_namespaces.7.html).

In the candidate receipt, `firewall-native-namespace-isolation-required` identifies
a refused launcher or inherited namespace guard. The
`firewall-native-namespace-creation-refused` reason identifies a confirmed
`unshare` permission refusal while creating or mapping those namespaces.

### Reboot and successor verification

Candidate CI runs this host lifecycle check after the private nftables check
and before platform services start. It verifies the test image's source and job
identity. Both runtime locations in the guest come from the candidate's compiled
source. The release checks require that original candidate's passing stage and
versioned reboot receipt. The verifier image prepares the signed Ubuntu input
and exact matching kernel packages at build time. It boots with TCG in a
networkless container using its private test disk.

`tests/firewall/systemd-guest.js` runs a separate host lifecycle check in an
offline x86-64 QEMU guest. Use a Linux verifier with QEMU and its BIOS,
`e2fsprogs` with libarchive support, GNU tar with XZ support, Node and two CPU slots. The check starts
one VM at a time with 896 MiB of memory and a private sparse 2 GiB disk. It
boots twice within a shared 13-minute limit. The first boot has four minutes to
reach its next verified milestone and the second boot has three. Only a new
verified milestone restarts the inactivity timer. The shared deadline stays
fixed. On failure, the report identifies the boot, the outcome and the last
verified milestone. The error code can append `-during-<operation>` after
`-after-<milestone>` when the last verified milestone is
`offline-packages-installed` (legacy rollback), `initial-runtime-ready` (ban
verification), or `reboot-services-ready` (post-reboot verification). The suffix
names the last operation reported from the interval's fixed list, such as
`probe-traffic-counter` or `check-ban-deadlines` after reboot. Operation messages
are diagnostic only. The verified milestone and both deadlines stay in effect.
If the private uplink fails before the second boot reaches its first milestone,
the code can append an operation to `-after-no-milestone`, for example
`-during-uplink-create-veth` when creating the test link.

After both QEMU boots exit successfully, the verifier uses `debugfs` from
`e2fsprogs` to read the private ext4 test disk in read-only mode. It checks
that the completion receipt matches the first boot ID and the per-run nonce,
that the second boot ID is distinct, and that all required proof fields match
the receipt schema. A missing or unreadable receipt reports
`firewall-native-host-disk-receipt-unavailable`. An invalid receipt reports
`firewall-native-host-disk-receipt-invalid`.

Allocate the same runner lease used for other guest checks on that verifier. The guest has no virtual NIC,
shared host filesystems or Docker socket. It creates its own veth link and uses
only documentation addresses for the permitted TCP health connections.

Select the Ubuntu 26.04 Minimal Cloud `amd64-root.tar.xz` image and verify
its signed SHA256 list. [Ubuntu cloud image releases](https://cloud-images.ubuntu.com/minimal/releases/resolute/)

Stage the QEMU binaries and firmware from your verifier distribution. Use an Ubuntu
generic kernel with virtio PCI, virtio block and ext4 built in, with the exact
matching package module directory. Stage Ubuntu `ufw`, `fail2ban`, `nftables`
and their dependencies as offline `.deb` files for that root archive. Resolve
them with the guest's package status against your prepared Ubuntu 26.04 package
index. These commands write only to a test workspace and download the packages
without installing on the verifier:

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

Build the current checkout and a reviewed firewall-capable predecessor with
`npm --prefix apps/bootstrapper ci` and `npm --prefix apps/bootstrapper run build`
in each checkout. When testing only runtime relocation, the current checkout
can provide both independent runtime locations. Set the absolute paths of the
selected verifier inputs and run from the current checkout. QEMU uses TCG by
default. Set `SYSTEM_TEST_GUEST_ACCELERATOR=kvm` on a verifier configured for
KVM.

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

A successful `system-firewall-host-reboot-v1` receipt covers the fresh install
SSH guard, actual native UFW and scoped Fail2Ban, systemd restart and reboot,
absolute ban deadlines, whitelist retention, successful runtime relocation
and rollback of an unusable successor unit. It also verifies that a scheduled
checkpoint and an operator command report a busy state before changing bans
and the command succeeds after the lock clears.

After reboot, the guest stops the host firewall's control socket and service
and its refresh timer and service. With those units inactive and Docker absent,
the guest verifies allowed traffic and reads the native nftables counter to
confirm a dropped connection. It then restarts the control socket and refresh
timer and checks that the control service responds.

Use the full candidate platform tests for Docker, GitLab, runner and public
domain connectivity.
