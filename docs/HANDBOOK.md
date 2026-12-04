# System Bootstrapper Handbook

Before native host installation, start/stop, persistence checks or recovery,
complete [host runtime preparation](../Prepare-Host.md#prepare-the-host-operations-runtime).
Fresh Quickstart prepares Node and operations automatically. Manual/source and
replacement-host paths must prepare or restore them first; `--install-host`
installs native host dependencies, not the missing operations runtime. Keep the
verified Node installation, `dist`, `node_modules` and `assets`
available offline before maintenance.

Choose the complete installation path for your environment:

- [Quick Install](QUICKSTART.md): one command on a fresh supported Ubuntu host,
  followed by browser configuration.

- [Local Ubuntu / WSL2 with HTTP](#0-getting-started): try the platform on your
  own computer, without public DNS or a certificate.
- [Public Ubuntu server with your domain and HTTPS](#public-server-own-domain-and-https):
  prepare DNS, issue certificates with Certbot and configure the services.
- [Replacement host from an external Seed](RECOVERY_CONTRACT.md#restore-an-external-seed-into-a-fresh-local-installation):
  restore a completed backup into fresh local working storage.
- [Replacement host with a retained data volume](#replace-a-host-while-retaining-its-data-volume):
  reuse an existing installation, rather than initializing it again.
- [Measured installation and recovery times](#measured-installation-and-recovery-times):
  observed durations, their verification scopes and a repeatable measurement method.
- [Evolve a running system](#5-evolving-a-running-system): use one generation
  to build and test a reviewed successor, then promote it with a recovery path.

## 0. Getting Started

### Quick Install on a fresh Ubuntu host

On Ubuntu 24.04 / 26.04 LTS x86_64 with sudo access, curl, internet,
at least 8 GiB RAM, 40 GiB free for data plus 1 GiB for source and free ports
80/443, run this command in the host’s terminal:

```bash
curl -fsSL https://github.com/kihyoun/system/releases/latest/download/quickstart.sh | sudo bash
```

The thin installer obtains the tested public release, prepares the host and
starts the initial Wizard. Follow its local first-access instructions, using an
SSH tunnel for a remote host, then continue configuration in your browser.
Downloads and service startup take time. The command does not configure public
DNS/HTTPS, restore a Seed or migrate an existing installation. See
[Quick Install](QUICKSTART.md) for requirements, release selection and failure
handling, and [public releases](RELEASES.md) for source/image verification.

The manual local installation below remains available for Ubuntu/WSL2. For a
public service, use the [domain and HTTPS path](#public-server-own-domain-and-https).

This is the **local Ubuntu / WSL2 HTTP** installation. Keep it on a trusted local
computer; do not expose this unencrypted setup as a public service. You do not
need Kubernetes experience. Run commands in Ubuntu, then configure the platform
in your browser. Native Ubuntu users can skip the Windows installation step.

The **Bootstrapper** starts and manages the services. The **Wizard** is its
React interface. The **Sync service** connects the interface to the Bootstrapper
instance. GitLab, the registry and runners are added after configuration.

### 0.1 Open Ubuntu and check out the project

On Windows, open an Ubuntu WSL2 console. If Ubuntu is not installed yet, first
run this command in PowerShell:

```powershell
wsl --install -d Ubuntu
```

Follow the installation steps and restart Windows if prompted. Then open Ubuntu.
Run all subsequent shell commands in the **Ubuntu console**, rather than PowerShell.

Choose a tested public release and record its exact System source revision,
complete controller digest and matching Wizard digest from the publisher's
trusted release evidence. These are operator inputs: replace the placeholders
below with that release's values. Public Docker Hub pulls do not require an
account. The declared release targets `linux/amd64`.

Install Git and check out that exact release including its Wizard source. New
releases include apps/wizard/ directly; submodule initialization below applies only
to historical releases that record a Wizard gitlink:

```bash
sudo apt-get update
sudo apt-get install -y git
SYSTEM_REVISION='REPLACE_WITH_40_CHARACTER_RELEASE_COMMIT'
git clone https://github.com/kihyoun/system.git
cd system
git checkout --detach "$SYSTEM_REVISION"
git submodule update --init --recursive
CONTROLLER_RELEASE='docker.io/your-namespace/system@sha256:REPLACE_WITH_64_HEX_DIGEST'
WIZARD_RELEASE='docker.io/your-namespace/wizard@sha256:REPLACE_WITH_64_HEX_DIGEST'
```

The screenshots illustrate a local setup. The interface runs as a container
image: updating the Git checkout alone does not update that image. The release
installer verifies source/image identities and pulls the tested images; it does
not compile the controller or Wizard on the new host. See
[public release selection](../Prepare-Host.md#install-a-tested-public-release)
for the difference between a complete controller and a runtime base.

### 0.2 Prepare Docker and local hostnames

Install the required Docker tools:

```bash
sudo system-bootstrapper host-bootstrap install-host --checkout "$PWD"
```

The installer installs Docker and Compose and checks Docker using a test
container. For the local HTTP test, also configure the local hostnames and the
registry's HTTP exception:

```bash
sudo system-bootstrapper host-bootstrap prepare-local --checkout "$PWD"
```

WSL may regenerate `/etc/hosts` at startup. If the registry or other local
hostnames later stop resolving, run this preparation step again. It reloads the
Docker configuration without restarting the containers. The HTTP exception
remains limited to the local test.

This guide uses HTTP exclusively for local testing. A publicly accessible
instance requires its own domain and HTTPS configuration.

The controller and Wizard were built and tested in the publisher's pipeline.
Their source remains available in this checkout for inspection and development;
first installation does not run their Dockerfiles or resolve Alpine APK packages.
Building a changed version remains a separate reviewed development operation.

### 0.3 Start the Bootstrapper for the first time

Before native host installation, start/stop, persistence checks or recovery,
complete [host runtime preparation](../Prepare-Host.md#prepare-the-host-operations-runtime).
Fresh Quickstart prepares Node and operations automatically. Manual/source and
replacement-host paths must prepare or restore them first; `--install-host`
installs native host dependencies, not the missing operations runtime. Keep the
verified Node installation, `dist`, `node_modules` and `assets`
available offline before maintenance.

Fresh Ubuntu/WSL installations use local working data at
`/var/lib/system-bootstrapper/platform` on the system disk. No second disk, USB
stick, cloud volume or Seed backup is needed for first startup. Keep WSL data
inside its Linux filesystem, rather than on a Windows-mounted path such as
`/mnt/c`, so Unix ownership and filesystem behavior are available.

Create a root-owned storage selector shared by the release installer and
lifecycle tools. This example selects the default local working directory:

```bash
sudo install -d -m 0700 /etc/system-bootstrapper
sudo tee /etc/system-bootstrapper/persistence.env >/dev/null <<'EOF'
PERSISTENCE_MODE=local
PERSISTENT_MOUNT=/
PERSISTENT_DIR=/var/lib/system-bootstrapper/platform
EOF
sudo chmod 0600 /etc/system-bootstrapper/persistence.env
```

The native lifecycle also supports default local storage without a selector;
this walkthrough uses an explicit one. Existing selectors with
`PERSISTENT_MOUNT` and no mode retain volume semantics; they never
fall back to local storage when a required volume is absent. See the
[persistence guide](PERSISTENT_VOLUME.md) before changing an existing layout.
Configure independent backup storage when you want to Harvest or restore a Seed.
Normal operation and certificate renewal do not require that backup medium.

Then run this command from the project's root directory:

```bash
sudo env GITLAB_SSH_BIND=127.0.0.1:2222 GITLAB_REGISTRY_BIND=127.0.0.1:5050 \
  system-bootstrapper install --checkout "$PWD" \
  --controller "$CONTROLLER_RELEASE" --wizard "$WIZARD_RELEASE" \
  --persistence-env /etc/system-bootstrapper/persistence.env
```

The installer requires clean source matching the controller release and its
recorded Wizard tree (or separate commit in a historical gitlink release). It refuses existing GitLab data or saved main configuration;
use the replacement/recovery procedure for an existing installation. It records
the selected public images in the private working configuration directory and
starts with builds disabled. Later normal startup reuses that release profile;
explicit image selectors in saved main configuration take precedence.

The Bootstrapper initially starts the Wizard and Sync access point. GitLab is not
fully configured at this stage. Image downloads and later GitLab initialization
still take time; a public release removes the source build, not service startup.

Check managed services and recent startup events:

```bash
sudo system-bootstrapper status
sudo system-bootstrapper logs controller
```

**Keep an Ubuntu console open under WSL** while using the platform. A running
systemd service alone does not keep the WSL instance alive.

### 0.4 Find the signature, server address and actual credentials

The original System Cube and listening address appear in the Bootstrapper output:

```text
server listening on http://<internal-container-ip>:8071
Sync authentication is configured.
```

Credentials are not printed in the logs. At first startup, generated credentials
are saved privately in `PERSISTENT_DIR/configuration/sync-auth.env`. Once a main
configuration exists, its `SYNC_USER` and `SYNC_PASS` override those initial values.

Run this command locally on your own Docker host to display only the active Sync
username and password. It uses the same precedence as startup:

```bash
sudo bash -c '
  set -euo pipefail
  PERSISTENT_DIR=/var/lib/system-bootstrapper/platform
  if [[ -f /etc/system-bootstrapper/persistence.env ]]; then
    source /etc/system-bootstrapper/persistence.env
  fi
  source "$PERSISTENT_DIR/configuration/sync-auth.env"
  if [[ -f "$PERSISTENT_DIR/configuration/.docker.env" ]]; then
    source "$PERSISTENT_DIR/configuration/.docker.env"
  fi
  printf "Username: %s\nPassword: %s\n" "$SYNC_USER" "$SYNC_PASS"
'
```

Use the printed values in the connection dialog. Keep this terminal output
private. If you selected a custom `PERSISTENCE_ENV_FILE` at startup, use that
selector file in the command instead. Screenshots and placeholders do not
supply valid credentials for your installation.

The displayed container IP and port `8071` are the internal Node address. During
local first startup, access Sync from the browser at **`http://localhost/sync`**.
NGINX forwards this address to the Node service. The internal IP may change
whenever the container restarts.

### 0.5 Open the Wizard in your browser

Open [http://localhost/](http://localhost/).

The **Overview** opens with a short project introduction, **How it works** cards
and **Quick Install**. The install button scrolls to a command for the host’s
terminal. Choose the top **Wizard** tab to reach the configuration workspace shown below.
Switching between Overview, Wizard and
the footer's legal pages preserves your connection and unsent form values;
reloading the browser resets that local state.

![Overview with the platform introduction and Quick Install](images/getting-started/00-overview.png)

If an older version is already open, reload the page. Use **Ctrl+F5** if the
interface looks outdated; the browser cache may still contain the previous version.

![Wizard before connecting: the pencil icon and Connect button are at the top right](images/getting-started/01-wizard-start.png)

Before loading a configuration, the form may contain Example values. This does
not mean GitLab has already been configured at those addresses. Do not click
Push or Seed yet.

### 0.6 Open Edit and enter the connection details first

Click the **pencil icon immediately to the left of Connect**. It opens the
**Connect** dialog with three input fields.

![Edit dialog showing Server Address and empty Username and Password fields](images/getting-started/03-edit-connection.png)

Enter the following:

| Field in the Edit dialog | Source of the value |
| --- | --- |
| **Server Address** | For this local first startup: `http://localhost/sync` |
| **Username** | The active Sync username displayed by the private local command in section 0.4 |
| **Password** | The active Sync password displayed by the same command |

**These credentials come from your own persistent configuration.** They are
separate from GitLab credentials. Do not copy them from the screenshot.

### 0.7 Connect after entering all three fields

Confirm the dialog with **Submit** after filling in all three fields. This
button signs you in; you do not need to click Connect again afterwards.

The Connect button in the main window is a shortcut using the connection settings
already stored there. Use the Edit dialog described above for your first login.

![Connected successfully: the server address, Disconnect and Synchronize are visible](images/getting-started/04-connected.png)

The server address, green dot, changed **Disconnect** button color and additional
**Synchronize** menu indicate a successful connection to the Bootstrapper instance.

### 0.8 Load the configuration with Fetch

Open **Synchronize** and select **Fetch**.

![Synchronize menu with the Fetch entry](images/getting-started/05-fetch-menu.png)

There are two cases:

- **The instance has a saved configuration:** Fetch loads those exact settings
  and the existing projects into the Wizard.
- **No main configuration has been transferred yet:** the current version requests
  derived suggestions from the connected Bootstrapper and loads them into the form.

![First startup after Fetch: suggested local hostnames marked with asterisks](images/getting-started/06-derived-settings.png)

An **asterisk** marks a derived value. Hover over it or focus it with the Tab key.
Its tooltip explains the source and asks you to verify the value before transfer.

![Asterisk tooltip explaining that derived data must be verified](images/getting-started/07-derived-tooltip.png)

Existing NGINX routes take priority when deriving suggestions. Otherwise,
hostnames may be suggested from the connection address. Suggestions do not set
up DNS or prove that a certificate exists. Unknown values remain empty;
passwords and runner tokens are not guessed.

Fetch does not write a new configuration to the server, but it replaces values
in your browser form. Use Backup first if you need to preserve unsent changes.

### 0.9 Complete the suggestions for the local test

Check the **Start**, **SSL**, **Sync** and **Wizard** sections under General:

| Setting | Value for this local test |
| --- | --- |
| `SEED_DIR` | Optional independent backup destination; leave empty until choosing Seed storage |
| `GITLAB_HOST` | `gitlab.localhost` |
| `GITLAB_REGISTRY_HOST` | `registry.localhost` |
| Gitlab Runners | Initially `0`; configure the runner after signing into GitLab |
| GitLab and registry under SSL | **Default, HTTP** |
| Enable Synchronization Server | Enable |
| `SYNC_HOST` | `sync.localhost` |
| `SYNC_USER` and `SYNC_PASS` | Choose and remember your own credentials for subsequent connections |
| Sync mode | **Default, HTTP** |
| Enable Wizard | Enable |
| `WIZARD_HOST` | `localhost` |
| Wizard mode | **Default, HTTP** |

The Seed path is a backup destination on the Docker host, not the live working
directory. First startup does not restore anything automatically. An external
backup target is required only during an explicit Harvest or Seed operation;
configure its mount/identity in the host selector before using it.

#### Public website and operator information

In **General → Website**, review the information displayed by the footer's
**Imprint** and **Privacy** pages. Operator name, postal address and contact email
start with the visible setup examples **Max Mustermann**, **Musterstraße 1,
12345 Musterstadt, Deutschland** and **kontakt@example.com**. These are actual
form values as well as input placeholders: replace them with your own public
details, or clear them. The public pages identify unchanged examples as such.
An explicitly cleared field stays empty; absent fields in older configurations
receive the setup examples.

![Website settings with public operator setup examples and optional privacy fields](images/getting-started/08-website-settings.png)

Optional fields provide a link to an additional privacy notice, the access-log
retention actually used by your deployment and additional privacy text. The
retention description does not change logging or rotation. All six fields are
public; do not enter passwords, tokens or other confidential information there.

**Backup**, **Open**, **Fetch** and **Push** include these settings. A successful
Push applies them through the normal platform restart, without an image rebuild
or CI pipeline. Startup writes only these six public strings to
`privacy-instance.json` on dedicated persistent storage. The Wizard reads that
publication without retrieving the authenticated Sync configuration.

### 0.10 Back up, transfer and apply the configuration

1. Select **Backup → bootstrapper.json → Download** to save the editable
   configuration, or **Backup → bootstrapper.zip** for JSON plus generated
   environment files. Both contain credentials; keep them private.
2. Select **Synchronize → Push** and confirm the transfer. This sends the Wizard
   settings to the instance. Review the displayed service impact: existing
   application routing edits reload the proxy while GitLab stays available; wider
   changes restart services. The interface is temporarily unavailable during a
   platform restart.
3. Wait for the interface to return, then reconnect and Fetch to verify the settings.

**Push transfers and applies settings. No separate Restart click is required.**
Open loads a previously downloaded JSON file into the Wizard; loading the file
alone does not change the server configuration.

### 0.11 Open GitLab and sign in for the first time

GitLab's first startup may take several minutes. Check its status in Ubuntu:

```bash
sudo system-bootstrapper status gitlab
```

The GitLab container should eventually report `healthy`. Then open
[http://gitlab.localhost/](http://gitlab.localhost/).

The GitLab administrator username is **`root`**. For a fresh database, the
Bootstrapper generates a random initial password. An installation prepared with
a complete private configuration may instead set `GITLAB_INITIAL_ROOT_PASSWORD`
to at least 12 characters in `PERSISTENT_DIR/configuration/.docker.env` before
GitLab's first startup. The Wizard has no dedicated field for this optional value.

Read the initial password locally after the first startup:

```bash
sudo docker exec system_gitlab_1 cat /etc/gitlab/bootstrapper_initial_root_password
```

This root-readable file is stored in GitLab's persistent configuration volume
and survives restarts. Sign in as `root` and keep the credentials private. The
file records the initial password; later password changes are not written back
to it. Harvest also includes it in the seed through the GitLab configuration
volume, so keep the seed private too.

An existing database is left unchanged. If it was set up without this mechanism,
no file containing an assumed login password is created retroactively. You can
check GitLab's native temporary file if it is still present:

```bash
sudo docker exec system_gitlab_1 grep 'Password:' /etc/gitlab/initial_root_password
```

GitLab may remove this native file on a container restart after 24 hours. If no
valid password is known, a targeted GitLab password reset is required. Sync
credentials are independent of the GitLab login.

### 0.12 Reconnect later and change settings

Open the Wizard again at [http://localhost/](http://localhost/). After completing
the setup above, the Sync address is **`http://sync.localhost`**, replacing the
first-startup `/sync` path.

Use the Edit dialog and the Sync credentials you chose in section 0.9. Load the
saved configuration with **Synchronize → Fetch**. You can change it, save a local
Backup, then apply it with Push (which restarts automatically).

For public use, configure your own DNS, HTTPS certificates and host certificate
renewal. Reusing a database or moving persistent storage requires the separate
[recovery procedure](RECOVERY_CONTRACT.md).

## Public server: own domain and HTTPS

This path installs a **fresh** platform on an Ubuntu 24.04 LTS server with sudo
access, enough local disk space and a domain you control. An explicit mounted
live volume is optional. Reusing GitLab data requires the [replacement-host procedure](#replace-a-host-while-retaining-its-data-volume)
instead. Allocate memory, CPU and disk for GitLab plus the runner jobs you intend
to run; the Docker installation check does not establish that capacity.

The example uses `www.example.com` for the Wizard, `sync.example.com` for Sync,
`gitlab.example.com` for GitLab and `registry.example.com` for the registry.
Replace these names, the server address, administrator account and contact email
throughout. No service is configured on the bare `example.com` name in this
example; obtaining a certificate alone does not create routing for an alias.

### Public 1. Prepare DNS, ports and the host

Create these DNS records at your DNS provider. `203.0.113.10` is a documentation
address: use your server's real public IPv4 address.

| DNS name | Type | Value |
| --- | --- | --- |
| `www.example.com` | A | `203.0.113.10` |
| `sync.example.com` | A | `203.0.113.10` |
| `gitlab.example.com` | A | `203.0.113.10` |
| `registry.example.com` | A | `203.0.113.10` |

Publish AAAA records only if this server actually serves these names over IPv6.
Remove stale IPv6 records before requesting certificates. Check all four names
from a computer outside the server, for example with `dig +short A NAME` and
`dig +short AAAA NAME`. They must resolve to this host; allow DNS changes to
propagate before proceeding.

Configure the **provider's external firewall** for this fresh server:

| Inbound traffic | Initial certificate issuance | Initial Wizard setup | Finished HTTPS installation |
| --- | --- | --- | --- |
| Your SSH port, normally TCP 22 | Allow from your administration address | Keep allowed | Keep allowed |
| TCP 80 | Allow publicly for HTTP-01 | Block public access | Allow publicly for redirects and HTTP-01 renewal |
| TCP 443 | Keep closed | Keep closed until HTTPS is configured | Allow publicly |
| TCP 8071, 5050 and 2222 | No public rule required | No public rule required | No public rule required for this example |

Apply the same restrictions in any host firewall. Keep your working SSH session
open while changing rules. The later SSH tunnel secures your browser connection;
it does **not** restrict the Bootstrapper's port-80 listener. The external rule
is therefore required during its temporary HTTP setup. Docker-published bridge
ports bypass UFW's ordinary INPUT rules and need separate attention.
The optional [separate SSH ports](#public-7-separate-administrative-and-gitlab-ssh)
procedure explains that boundary; this first-start example keeps GitLab SSH and
the direct registry port on loopback.

Connect with SSH and run these commands on the server:

```bash
sudo apt-get update
sudo apt-get install -y git certbot dnsutils openssl
certbot --version
SYSTEM_REVISION='REPLACE_WITH_40_CHARACTER_RELEASE_COMMIT'
git clone https://github.com/kihyoun/system.git
cd system
git checkout --detach "$SYSTEM_REVISION"
git submodule update --init --recursive
CONTROLLER_RELEASE='docker.io/your-namespace/system@sha256:REPLACE_WITH_64_HEX_DIGEST'
WIZARD_RELEASE='docker.io/your-namespace/wizard@sha256:REPLACE_WITH_64_HEX_DIGEST'
sudo system-bootstrapper host-bootstrap install-host --checkout "$PWD"
```

Choose the source revision and both public image digests from one accepted
release, as described in [public release selection](../Prepare-Host.md#install-a-tested-public-release).
Do not use an untested branch, a runtime-base image or a floating `latest` tag.
The fresh host pulls the complete controller and Wizard instead of building
these images locally.

Use Certbot **2.3.0 or newer**, which supports `reconfigure`; the Ubuntu 24.04
[package provides that interface](https://packages.ubuntu.com/noble/certbot).
The host integration below invokes
`/usr/bin/certbot` and `certbot.timer`, so this recipe uses the distribution
package, rather than a separate Snap installation. Do not run
`system-bootstrapper host-bootstrap prepare-local --checkout "$PWD"`: public DNS and a trusted HTTPS registry replace
its local hosts-file and insecure-registry changes.

### Public 2. Select working storage and install certificate integration

Before native host installation, start/stop, persistence checks or recovery,
complete [host runtime preparation](../Prepare-Host.md#prepare-the-host-operations-runtime).
Fresh Quickstart prepares Node and operations automatically. Manual/source and
replacement-host paths must prepare or restore them first; `--install-host`
installs native host dependencies, not the missing operations runtime. Keep the
verified Node installation, `dist`, `node_modules` and `assets`
available offline before maintenance.

This fresh installation keeps live data on the server's system disk. Create an
explicit selector so the certificate integration and lifecycle tools share the
same working directory:

```bash
sudo install -d -m 0700 /etc/system-bootstrapper
sudo tee /etc/system-bootstrapper/persistence.env >/dev/null <<'EOF'
PERSISTENCE_MODE=local
PERSISTENT_MOUNT=/
PERSISTENT_DIR=/var/lib/system-bootstrapper/platform
EOF
sudo chmod 0600 /etc/system-bootstrapper/persistence.env
sudo system-bootstrapper host-bootstrap install-volume-host --checkout "$PWD"
sudo systemctl stop certbot.timer
```

The `system-bootstrapper host-bootstrap install-volume-host` command also supports local storage.
It validates working storage, connects `/etc/letsencrypt` to
`PERSISTENT_DIR/host/letsencrypt`, and installs the `system-certbot` lock wrapper
and certificate deploy hook. It does not add a Docker or renewal dependency on
an external Seed target. Reconcile conflicting active Certbot trees rather than
deleting certificate state. The timer is temporarily stopped while changing the
renewal method below.

For a deliberate volume-backed live layout instead, use `PERSISTENCE_MODE=volume`
and the actual mount point/UUID from the [persistence guide](PERSISTENT_VOLUME.md).
Do not format an existing volume. A missing selected live volume blocks startup.

### Public 3. Obtain the first certificate before starting the platform

At this point **nothing may occupy host port 80**. Inspect `sudo ss -ltnp` and
resolve any existing host web server or container deliberately. Keep public TCP
80 open for this step. Certbot's standalone server can then answer HTTP-01
without needing NGINX or a certificate first:

```bash
sudo system-certbot certonly --standalone --non-interactive --agree-tos \
  --email YOUR_CONTACT_EMAIL --cert-name example.com \
  -d www.example.com -d sync.example.com \
  -d gitlab.example.com -d registry.example.com
sudo system-certbot certificates --cert-name example.com
sudo env RENEWED_LINEAGE=/etc/letsencrypt/live/example.com \
  /usr/local/sbin/system-install-certificate
```

Use a real contact email. The certificate must list all four service names and
must come from the production CA, rather than a staging certificate. If issuance
fails, check DNS/AAAA records, TCP 80 reachability and an occupied port before
retrying; do not repeatedly request new certificates to diagnose routing.

`--cert-name example.com` fixes the lineage directory name; it does not add the
bare domain to the certificate. The installed deploy hook copies the certificate
and private key to `PERSISTENT_DIR/ssl/live/example.com/`. The explicit command
also makes that first copy available before a proxy exists. The hook asks Docker
whether the proxy is running. A stopped or absent proxy will use the copied
certificate at startup. A running proxy validates and reloads its configuration.
If Docker cannot confirm the proxy state, restore access to the daemon and
repeat the explicit install command above for the existing lineage.

| Purpose | Path |
| --- | --- |
| Complete retained Certbot state | `PERSISTENT_DIR/host/letsencrypt/`, exposed on the host as `/etc/letsencrypt` |
| Host source certificate and key | `/etc/letsencrypt/live/example.com/fullchain.pem` and `privkey.pem` |
| Deployed copies on the data volume | `PERSISTENT_DIR/ssl/live/example.com/fullchain.pem` and `privkey.pem` |
| Paths to enter in the Wizard, inside NGINX | `/ssl/live/example.com/fullchain.pem` and `/ssl/live/example.com/privkey.pem` |

Keep the whole Certbot tree, including `archive`, account and renewal state.
Copying just its `live` symlinks is insufficient. The Wizard does not issue a
certificate, and NGINX does not read a host `/etc/letsencrypt` path directly.

### Public 4. Configure the first startup through an SSH tunnel

**Block public TCP 80 again at the provider firewall before starting the
Bootstrapper.** Keep TCP 443 closed for now. From the project directory on the
server, start the fresh installation:

```bash
sudo env GITLAB_SSH_BIND=127.0.0.1:2222 GITLAB_REGISTRY_BIND=127.0.0.1:5050 \
  system-bootstrapper install --checkout "$PWD" \
  --controller "$CONTROLLER_RELEASE" --wizard "$WIZARD_RELEASE" \
  --persistence-env /etc/system-bootstrapper/persistence.env
sudo system-bootstrapper status
sudo system-bootstrapper logs controller
```

The installer validates the source, exact controller and matching Wizard,
pulls the public images and starts without a source build. Its fresh-install
checks reject existing GitLab data or main configuration. A public release does
not authorize changing an existing database to another GitLab version: use the
upgrade procedure for that transition. GitLab SSH stays on loopback port 2222,
so it cannot take the host's administration port. Registry clients will use its
HTTPS name on port 443; direct host port 5050 stays private.

On **your own computer**, open another terminal and keep this tunnel running:

```bash
ssh -N -o ExitOnForwardFailure=yes \
  -L 127.0.0.1:8080:127.0.0.1:80 ADMIN_USER@SERVER_IP
```

Use your SSH account, server address and `-p PORT` if needed. Open
`http://localhost:8080/`, choose **Wizard**, then use the pencil/Edit dialog with
Server Address **`http://localhost:8080/sync`**. Read the generated Sync credentials
on the server using the private command in [section 0.4](#04-find-the-signature-server-address-and-actual-credentials).
Submit the connection and select **Synchronize → Fetch**. For a fresh instance,
Fetch returns suggestions: verify and replace them with this table.

| Section / Wizard field | Value for this public example |
| --- | --- |
| General → Start: `SEED_DIR` | Empty until selecting a separate Seed backup destination |
| General → Start: `GITLAB_HOST` | `gitlab.example.com` |
| General → Start: `GITLAB_REGISTRY_HOST` | `registry.example.com` |
| General → Start: Gitlab Runners / Runner authentication token | Initially `0` / empty; register after GitLab is healthy |
| General → SSL: `GITLAB_DOMAIN_MODE`, `GITLAB_REGISTRY_DOMAIN_MODE` | **SSL encrypted**, value `2`, for both |
| General → SSL: `GITLAB_SSL`, `GITLAB_REGISTRY_SSL` | `/ssl/live/example.com/fullchain.pem` for both |
| General → SSL: `GITLAB_SSL_KEY`, `GITLAB_REGISTRY_SSL_KEY` | `/ssl/live/example.com/privkey.pem` for both |
| General → Sync: Enable Synchronization Server / `SYNC_HOST` | Enable / `sync.example.com` |
| General → Sync: `SYNC_USER`, `SYNC_PASS` | Your own non-default username and strong password |
| General → Sync: `SYNC_DOMAIN_MODE` | **SSL encrypted**, value `2` |
| General → Sync: `SYNC_SSL`, `SYNC_SSL_KEY` | `/ssl/live/example.com/fullchain.pem`, `/ssl/live/example.com/privkey.pem` |
| General → Wizard: Enable Wizard / `WIZARD_HOST` | Enable / `www.example.com` |
| General → Wizard: `WIZARD_DOMAIN_MODE` | **SSL encrypted**, value `2` |
| General → Wizard: `WIZARD_SSL`, `WIZARD_SSL_KEY` | `/ssl/live/example.com/fullchain.pem`, `/ssl/live/example.com/privkey.pem` |

To redirect additional names such as `example.com` to this Wizard, configure
[canonical Wizard aliases](WIZARD_ALIASES.md). Point each alias at this proxy
and include it in the selected certificate. Aliases are explicit saved
configuration; choosing `www.example.com` alone does not create a bare-domain
redirect. Test both HTTP and HTTPS with a path and query after Push.

The fields require the **full container paths**, including `/ssl`; any path
adornment displayed beside an input is not a replacement for that prefix. Use
hostnames without a scheme in the `*_HOST` fields. The generated GitLab and
registry external URLs must be `https://gitlab.example.com` and
`https://registry.example.com`, without `:5050`. The historical
`infrastructure/system/.docker.env.example` contains `/live/...` paths without the `/ssl` mount
prefix; those paths are inactive in HTTP mode and must not be copied unchanged
when enabling HTTPS. Review **General → Website** and
replace the public operator examples before publishing your site.

Save **Backup → bootstrapper.json** or **bootstrapper.zip** privately, then use
**Synchronize → Push**. A successful Push applies the configuration and restarts
the platform; the temporary `/sync` tunnel endpoint stops working as configured
HTTPS routing takes over. Do not invoke Seed to perform this fresh setup.

### Public 5. Check HTTPS, then allow public traffic

Keep SSH access and the external restriction while services start. On the server:

```bash
sudo system-bootstrapper status
sudo docker exec system_web_1 nginx -t
curl --resolve www.example.com:443:127.0.0.1 -I https://www.example.com/
curl --resolve gitlab.example.com:443:127.0.0.1 -I https://gitlab.example.com/users/sign_in
curl --resolve registry.example.com:443:127.0.0.1 -I https://registry.example.com/v2/
```

Wait for GitLab to report `healthy`. The Wizard must return HTTP 200, GitLab's
sign-in page must be reachable, and an unauthenticated registry request normally
returns HTTP 401 with an authentication challenge. Do not use `curl -k`: a
hostname mismatch or untrusted certificate needs correction.

Now allow **public TCP 80 and 443** at the provider and host firewalls. From your
computer, open `https://www.example.com/`. Connect the Wizard to
**`https://sync.example.com`** with the Sync credentials you saved, then Fetch and
check the saved hostnames, modes and projects. HTTP requests for the four service
names should redirect to HTTPS, while HTTP-01 challenge files remain available
on port 80. Close the temporary SSH tunnel when it is no longer needed.

Read the initial GitLab `root` password on the server using
[section 0.11](#011-open-gitlab-and-sign-in-for-the-first-time), then sign into
`https://gitlab.example.com/` and change it. For a runner, follow
[chapter 2](#2-setting-up-gitlab-runners) using the public Wizard and Sync URLs:
set the count to `1`, keep the token empty, Push, wait for registration and check
the online manager under **Admin → CI/CD → Runners**. Git clones and registry
access in this example use HTTPS; publicly enabling GitLab SSH needs a separate,
deliberate port and firewall configuration. See
[Public 7](#public-7-separate-administrative-and-gitlab-ssh) after completing HTTPS
and renewal setup.

### Public 6. Switch unattended renewal to the running proxy

Initial issuance saved **standalone** as the authenticator. Leaving that setting
unchanged would make later renewal compete with NGINX for port 80. The current
mode-2 proxy serves HTTP-01 from the shared webroot; the initial startup proxy
does not provide that route for each configured host. Current ordinary HTTP
routes also serve the shared webroot, allowing an existing application to obtain
a certificate before switching to HTTPS. See the [application HTTPS procedure](PROJECT_BOOTSTRAP_GUIDE.md#give-an-application-a-trusted-https-hostname)
for an independent application lineage and browser-data considerations.

On the server, create a harmless probe in the actual webroot:

```bash
sudo bash -c '
  set -euo pipefail
  source /etc/system-bootstrapper/persistence.env
  chmod 0711 "$PERSISTENT_DIR/ssl"
  install -d -m 0755 "$PERSISTENT_DIR/ssl/acme-http01" \
    "$PERSISTENT_DIR/ssl/acme-http01/.well-known" \
    "$PERSISTENT_DIR/ssl/acme-http01/.well-known/acme-challenge"
  printf "%s\n" bootstrapper-acme-check > "$PERSISTENT_DIR/ssl/acme-http01/.well-known/acme-challenge/bootstrapper-check"
  chmod 0644 "$PERSISTENT_DIR/ssl/acme-http01/.well-known/acme-challenge/bootstrapper-check"
'
```

Native storage preparation adds traversal permission to the mounted `/ssl` root
and creates the public ACME webroot. This probe also creates the public challenge
subdirectories and token; it leaves `ssl/live` lineage directories and private-key
modes unchanged. Do not apply a recursive permission change to the certificate tree.

From **outside** the server, request
`http://www.example.com/.well-known/acme-challenge/bootstrapper-check` and repeat
for `sync`, `gitlab` and `registry`. All four must return `bootstrapper-acme-check`
with HTTP 200, without a redirect. For example:

```bash
for name in www sync gitlab registry; do
  curl --fail --silent --show-error "http://$name.example.com/.well-known/acme-challenge/bootstrapper-check"
done
```

Repeat the same challenge probe for every configured Wizard alias. Its normal
redirect must leave the HTTP-01 challenge path reachable directly.

After the probe succeeds, run on the server:

```bash
sudo bash -c '
  set -euo pipefail
  source /etc/system-bootstrapper/persistence.env
  /usr/local/sbin/system-certbot reconfigure --cert-name example.com \
    --authenticator webroot --webroot-path "$PERSISTENT_DIR/ssl/acme-http01"
  /usr/local/sbin/system-certbot renew --cert-name example.com --dry-run --run-deploy-hooks
  RENEWED_LINEAGE=/etc/letsencrypt/live/example.com /usr/local/sbin/system-install-certificate
  cmp /etc/letsencrypt/live/example.com/fullchain.pem "$PERSISTENT_DIR/ssl/live/example.com/fullchain.pem"
  cmp /etc/letsencrypt/live/example.com/privkey.pem "$PERSISTENT_DIR/ssl/live/example.com/privkey.pem"
  docker exec system_web_1 nginx -t
  curl --fail --silent --show-error --output /dev/null \
    --resolve www.example.com:443:127.0.0.1 https://www.example.com/
  rm "$PERSISTENT_DIR/ssl/acme-http01/.well-known/acme-challenge/bootstrapper-check"
  systemctl enable --now certbot.timer
'
systemctl list-timers certbot.timer
```

`reconfigure` tests against the CA staging service, then saves the successful
webroot method for future renewals. `system-bootstrapper host-bootstrap install-volume-host` rebinds existing
**webroot** paths on recovery; it does not convert a standalone lineage into
webroot renewal for you. Do not finish setup if reconfiguration or the dry-run
fails. If a lock reports an active/interrupted renewal or Harvest, resolve the
owned operation rather than deleting its lock while it may still be running.

The dry-run above explicitly runs deploy hooks using the **active trusted
certificate**, not the staging certificate. The hook copies the renewed files,
runs `nginx -t` and reloads the existing proxy. Check for a hook returning a
nonzero status: Certbot can report that failure without making renewal itself
fail. Normal `nginx -t` success messages use stderr and alone do not indicate
failure. The direct installer invocation additionally checks the installed deploy
operation with the proxy running; `cmp` confirms both deployed files match the
active lineage without printing their contents. Resolve any actual hook failure
before treating renewal as ready. The block stops on a failed
command before enabling the timer. A plain `renew --dry-run` omits deploy hooks
and is not the complete deployment check. Inspect a failure with
`sudo journalctl -u certbot.service` and `/var/log/letsencrypt/letsencrypt.log`;
check the timer and served certificate expiry periodically. Keep TCP 80 and
correct DNS available for future HTTP-01 renewals. No recurring proxy shutdown
or manual certificate copy is needed after this webroot setup.

See Certbot's upstream guides for
[standalone issuance](https://eff-certbot.readthedocs.io/en/stable/using.html#standalone),
[changing renewal configuration](https://eff-certbot.readthedocs.io/en/stable/using.html#modifying-the-renewal-configuration-of-existing-certificates)
and [deploy hooks during testing](https://eff-certbot.readthedocs.io/en/stable/using.html#testing).

### Public 7. Separate administrative and GitLab SSH

This optional procedure changes an existing HTTPS installation to this layout:

| Service | Host port | Intended inbound access |
| --- | --- | --- |
| Ubuntu administration | TCP 2222 | Only the trusted administrator's public source address |
| GitLab SSH | TCP 22 | Trusted sources on the managed firewall; GitLab authenticates repository users |
| HTTP and HTTPS | TCP 80 and 443 | Public, as configured above |
| Direct registry listener | `127.0.0.1:5050` | Loopback only; external registry clients use HTTPS 443 |

`ssh -p 2222 root@server.example.com` reaches the host administration account;
use your sudo account if root login is disabled. A repository URL such as
`git@gitlab.example.com:namespace/project.git` reaches GitLab on its standard
port 22. GitLab's `git` account does not provide a root administration shell.
Register repository SSH public keys with the intended GitLab user or deploy key;
host `authorized_keys` and GitLab permissions are separate. The two SSH services
also have separate host keys. Verify fingerprints independently instead of
accepting an unexpected key after the port changes.

The Bootstrapper preserves the host's SSH daemon configuration. On a managed
installation, configure trusted sources in the [host firewall](operations/firewall.md)
before testing a new SSH path. The provider firewall still needs its own rules.
The
following OS configuration examples use the locally assigned server IPv4
`203.0.113.10` and trusted administrator source `198.51.100.25/32`; replace both.
For a server behind NAT, bind an address actually assigned to the host and adapt
the external forwarding rules. Keep the current authenticated session open and
have provider-console recovery available throughout the change.

#### Stage and test the new administrative listener

For a host using an independently managed UFW policy, first allow TCP 2222 from the trusted source in the provider firewall and UFW,
while retaining the rule for the working administrative port. Keep the existing
80/443 rules. Use a default-deny incoming policy, with no broader allowance for
2222. If UFW is inactive, allow the working SSH path **before** enabling it;
review existing rules rather than resetting the firewall:

```bash
sudo ufw allow from 198.51.100.25/32 to any port 2222 proto tcp
sudo ufw status numbered
sudo systemctl status ssh.socket ssh.service --no-pager
sudo systemctl cat ssh.socket
sudo systemctl show ssh.service -p KillMode
sudo ss -lntp
```

Ubuntu commonly uses [SSH socket activation](https://discourse.ubuntu.com/t/sshd-now-uses-socket-based-activation-ubuntu-22-10-and-later/30189).
On Ubuntu 24.04, a generator reads `sshd_config`; earlier migrated or custom
installations may also have socket drop-ins. Inspect both the SSH configuration
and effective units. A daemon reload alone does not replace listening sockets.

In `/etc/ssh/sshd_config.d/`, consolidate the intended listeners with any existing
`Port`/`ListenAddress` entries. During staging, retain administration on 22 and add
only the server's explicit IPv4 on 2222:

```text
Port 22
Port 2222
ListenAddress 203.0.113.10:22
ListenAddress 203.0.113.10:2222
```

For a socket-activated installation, make its listeners agree in a local drop-in,
for example `/etc/systemd/system/ssh.socket.d/zz-bootstrapper-admin.conf`. Create
the directory if necessary and edit that file; inspect existing drop-ins and the
effective unit so a later override cannot restore unwanted listeners:

```ini
[Socket]
ListenStream=
ListenStream=203.0.113.10:22
ListenStream=203.0.113.10:2222
```

The empty assignment clears inherited listeners. Do not use a wildcard on 2222
while Docker still publishes GitLab SSH at `127.0.0.1:2222`: those binds conflict.
Keep authentication policy unchanged and validate it with `sudo sshd -t` before
applying anything. Inspect `sudo sshd -T` as well as the effective socket unit.

The following socket replacement assumes the installed SSH service reports
`KillMode=process`, which preserves established session processes when its main
daemon stops; see [systemd process handling](https://www.freedesktop.org/software/systemd/man/latest/systemd.kill.html).
If it does not, use the provider console instead of assuming the SSH session
will survive. After successful configuration validation:

```bash
sudo systemctl daemon-reload
sudo systemctl stop ssh.socket ssh.service
sudo systemctl start ssh.socket
sudo systemctl status ssh.socket --no-pager
sudo ss -lntp
```

With service-based SSH, validate the same daemon configuration and restart
`ssh.service` instead. Confirm the actual listeners before proceeding. From a
**new client connection** at the trusted source, disable connection reuse and
require key authentication:

```bash
ssh -S none -o PreferredAuthentications=publickey \
  -p 2222 root@server.example.com
```

Verify the expected host fingerprint and that the intended administration/sudo
access works. Do not remove the old listener or firewall access until this fresh
connection succeeds. Remove any broad 2222 allow rule that would defeat the
source restriction. Handle IPv6 explicitly too: this example binds administrative
SSH only on IPv4, rather than leaving an unrestricted IPv6 listener.

#### Give port 22 to GitLab and reconcile saved configuration

In the daemon configuration and socket override, remove the staged port-22
listener, leaving only `Port 2222`, `ListenAddress 203.0.113.10:2222` and the
corresponding socket listener. Retain the empty `ListenStream=` reset. Repeat
`sshd -t`, the applicable restart sequence and the fresh key-login check above.
Use `ss -lntp` to confirm **both IPv4 and IPv6 port 22 are free of host SSH**.
Then permit public TCP 22 at the provider firewall; the administration restriction
continues to apply to TCP 2222.

After reviewing access needed by any other services, the following UFW commands
express this layout's host policy. Do not reset existing rules. Remove broader
2222 allowances, including IPv6 rules; adding a source-specific allow rule does
not narrow an existing allow-from-anywhere rule. If UFW is inactive, enable it
only after the working 2222 administration path has been allowed and freshly
tested above:

```bash
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow from 198.51.100.25/32 to any port 2222 proto tcp
sudo ufw allow 22/tcp
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw enable
sudo ufw status verbose
```

Repeat the fresh administrative key login after applying the rules. Keep IPv6
policy consistent with the addresses actually served; do not add a broad IPv6
2222 allowance to this IPv4-only administration example.

In the saved `$PERSISTENT_DIR/configuration/.docker.env`, change only the SSH
binding and retain the private registry binding:

```bash
export GITLAB_SSH_BIND='22'
export GITLAB_REGISTRY_BIND='127.0.0.1:5050'
```

Preserve the exact Cube/header, image pins, secrets and all other settings. A
one-time shell override does not replace saved configuration. Schedule the GitLab
restart when jobs are idle; this operation recreates its container while retaining
the same image and persistent data. From the host, run the existing entry points
inside the accepted controller:

```bash
sudo docker exec system_bootstrapper_1 system-bootstrapper lifecycle gitlab-start /system
sudo docker exec system_bootstrapper_1 system-bootstrapper projects-routing routing reload /system /templates
```

The NGINX reload regenerates HTTPS/registry upstreams if GitLab's container IP
changed. This is a configuration change, with no image build, Seed restore or
database-version migration. Wait for GitLab readiness and verify Wizard, Sync,
HTTPS and registry access again. Fetch the saved settings in an already open
Wizard before its next Push so an old form cannot restore the previous binding.

Docker-published bridge ports can bypass UFW's INPUT rules; a default incoming
deny policy does not by itself protect a published container port. Public GitLab
22 is intentional here. Keep other bindings, especially 5050, on loopback; inspect
`docker port system_gitlab_1` and test reachability externally. Preserve Docker's
firewall management: do not set its `iptables`/`ip6tables` options to false. See
[Docker and UFW](https://docs.docker.com/engine/network/packet-filtering-firewalls/#docker-and-ufw)
and the [socket-unit reference](https://www.freedesktop.org/software/systemd/man/latest/systemd.socket.html).

Finally, confirm host key login still uses 2222 and test repository access from
an intended GitLab user:

```bash
git ls-remote git@gitlab.example.com:namespace/project.git HEAD
```

This validates repository read access, not push permission. The
[native runtime verifier](BOOTSTRAPPER.md#reviewed-replacement-host-initialization)
checks the platform's other application/storage contracts; it does not replace
these SSH and firewall checks.

## Measured installation and recovery times

Two operator-assisted runs on **7 November 2026** used Ubuntu **26.04.1 AMD64**,
**8 vCPUs**, approximately **32 GB RAM** and a **225 GB system disk** on each
host. Both used GitLab **19.5.3**, **four Runner managers** and System source
revision `c12a00cebe27b5d7601052448480c12494b95c19` with its pinned Wizard
submodule. Live service data used `PERSISTENCE_MODE=local` on the system disk.

| Scenario | First SSH command (UTC) | Verified ready (UTC) | Elapsed |
| --- | --- | --- | --- |
| Fresh installation without Seed or external disk | 18:39:13.884 | 18:50:12.231 | **10 min 58 s** (658.347 s) |
| External Seed restored into fresh local working storage | 18:57:12.746 | 19:13:35.166 | **16 min 22 s** (982.420 s) |

The fresh installation reused only domain and Runner-count settings. It had no
previous database, service data, projects or old instance credentials. Trusted
certificates were newly issued. The complete controller and matching Wizard were
pulled from tested public release images, without building them on the host.

Recovery copied and verified approximately **3.1 GB of Seed payload** into empty
internal working storage using the matching, separately saved Wizard
configuration. The Seed retained GitLab databases, repositories, registry,
secrets and certificate/renewal state. The saved controller selector was
deliberately changed to the accepted public release; other settings and
credentials were preserved. The exact retained private Wizard and an optional
historical CI helper image were recovered from the restored registry. No separate
image archives or host builds of these images were used. Backup storage was
unmounted before platform startup.

These are three distinct storage workflows:

- **Fresh initialization:** create new service state in local working storage;
  no Seed or external medium is needed.
- **Seed recovery:** validate and copy a completed backup into fresh working
  storage, then run from that local copy. Ordinary operation, configuration
  changes and certificate renewal need no attached backup medium.
- **Retained live-volume reuse:** attach the existing live data filesystem and
  resume it without copying a Seed. This separate replacement-host path was
  **not measured** in these runs.

Harvest/Seed uses separately selected backup storage for service data. Wizard
Open/Backup and Sync Push/Fetch manage configuration independently; a Seed does
not replace the matching configuration backup. See the [storage guide](PERSISTENT_VOLUME.md)
and [recovery contract](RECOVERY_CONTRACT.md).

### Timing boundaries and readiness

The clock ran from the first SSH command until the declared ready point, using
UTC timestamps and elapsed seconds. Before timing, each run already had a
provisioned VM, its address and DNS, SSH authorization, internet access and the
operator's configuration inputs. Recovery additionally had an attached completed
Seed and matching configuration backup. VM provisioning, DNS propagation and
SSH-key provisioning were excluded.

Included work covered host prerequisites and Docker installation, checkout and
submodule setup, image pulls, configuration, service startup, certificate
integration and renewal verification. Operator preparation during the run,
waits and probe retries remained on the clock: an initial Runner recent-contact
assertion was retried in the fresh run, and a metadata probe was retried during
recovery. These were attended procedures, not measurements of an unattended
installer.

Fresh readiness required trusted public Wizard, GitLab and registry responses,
authenticated idle Sync, completed certificate renewal setup with a successful
dry-run, and all four current Runner managers confirmed online in GitLab.
Recovery additionally required retained-state checks, exact historical CI helper
recovery and revocation of temporary registry credentials. Public routes and
authenticated Sync had already passed at approximately **13 min 20 s** in that
run; the additional recovery checks completed at **16 min 22 s**. Historical
Runner-manager records alone did not count as current managers.

Post-readiness audits, including subsequent image/storage and final cleanup
checks, were outside these durations. Neither run started an additional full
system-test pipeline. The historical readiness scope did not assert canonical
Wizard alias redirects; include those explicitly when required by your
deployment. These observations do not establish every application or CI workload
as tested.

The two runs performed different work and checks, so they are not a controlled
A/B benchmark or a direct performance comparison. Host performance, network and
image caches, registry availability, certificate issuance, operator interaction,
data volume and selected acceptance checks all affect elapsed time. These values
are observations, not an installation-time guarantee.

### Repeat the measurement with your own inputs

1. Record the host OS/architecture, CPU, RAM, disk and storage mode, accepted
   source and image digests, GitLab version and desired Runner-manager count.
   Supply your own domains, DNS, SSH access, firewall rules and private
   configuration. For recovery, also record the completed Seed's payload size
   and identity and verify that its separate configuration backup matches.
   Select an empty live target; never overwrite a running installation to time
   a fresh setup.
2. Define the required checks before starting. On one administration computer,
   record UTC and start a monotonic stopwatch immediately before the first SSH
   command. Keep it running through operator input, waits and retries, including
   failures that are resolved within the attempt. Record each milestone's UTC
   and elapsed time privately; do not reset the clock after a failed probe.
3. For fresh initialization, follow the [public HTTPS walkthrough](#public-server-own-domain-and-https)
   using `system-bootstrapper host-bootstrap install-host --checkout "$PWD"`, `system-bootstrapper install` and
   `system-bootstrapper host-bootstrap install-volume-host --checkout "$PWD"` from the reviewed release checkout.
   Use the release's immutable controller and matching Wizard image selections.
   Configure through Wizard Fetch, Backup and Push; set four managers if
   reproducing this run's count. Complete first certificate issuance and the
   documented webroot renewal/deploy-hook check with `system-certbot`.
4. For recovery, follow [external Seed restore](RECOVERY_CONTRACT.md#restore-an-external-seed-into-a-fresh-local-installation),
   including native storage preparation and
   `system-bootstrapper restore --check-only` before the actual
   restore with the matching configuration backup. Keep GitLab stopped until
   restore verification finishes. After the helper completes, unmount the
   backup medium before startup to reproduce this run's storage separation.
   Install host certificate integration and start through `system-bootstrapper start --checkout /absolute/reviewed/source`. The
   [native private-Wizard recovery](RECOVERY_CONTRACT.md#pulling-a-restored-private-wizard-image)
   preserves its saved digest and cleans up scoped temporary registry access.
5. Check the public Wizard, GitLab and registry with trusted TLS, authenticated
   Sync Fetch and idle status, certificate renewal/deployment, and every current
   manager's online status in GitLab. The walkthrough gives routing and renewal
   commands; [runner setup](#2-setting-up-gitlab-runners) explains the shared pool
   and manager identities. For recovery, also verify retained repositories,
   registry content and the expected saved settings. Declare any additional
   managed-image or application checks and include their recovery and temporary
   credential cleanup in your ready boundary. In workflows using the
   [native runtime verifier](BOOTSTRAPPER.md#reviewed-replacement-host-initialization),
   supply its private API-token file to verify recent manager contact and
   `--redirect-from` when a canonical Wizard alias is required. A skipped check
   must remain marked as skipped.
6. At the last required successful check, record the ready UTC and elapsed
   seconds and stop the stopwatch. Record later audits and cleanup separately.
   Keep credentials, configuration exports, machine addresses and raw logs in
   private operator records. Publish only sanitized context, measurement
   boundaries and results. A failed or interrupted attempt is a separate result,
   not an omitted interval in a successful duration.

## Optional weekly host maintenance from a trusted Codex host

An operator can authorize a trusted, always-on administration host to run the
following Ubuntu maintenance procedure weekly. Codex is optional; the platform
does not depend on it. This updates host packages, with a reboot only when
`/var/run/reboot-required` exists; it does not change service images, source,
saved configuration or Seed. Keep recoverable backups and provider-console access.

Supply private operator inputs: target hostname, administrative SSH port (2222
for [Public 7](#public-7-separate-administrative-and-gitlab-ssh)), key path and
independently verified host-key file; accepted clean remote tools checkout and
revision; persistence selector and expected mount/UUID; private receipt root;
and, optionally, the verifier's administrator `read_api` token-file selector.
Record the authorized package sources and reboot policy. Never put credentials
in the task text or public documentation.

Perform each run as follows; preserve receipts outside the source checkout:

1. Use SSH with `BatchMode=yes`, `IdentitiesOnly=yes`, `StrictHostKeyChecking=yes`
   and the supplied `UserKnownHostsFile`, port and key. Verify the remote checkout,
   persistent mount/UUID and free space; record `/proc/sys/kernel/random/boot_id`,
   kernel, held packages and existing failed units. Defer on unexpected identity,
   storage, package-lock, `dpkg --audit` or unfinished platform-operation state.
2. From the remote accepted checkout, capture a new private baseline and run
   `system-bootstrapper host-bootstrap verify-runtime check` against it before changes. Use its
   [documented options](BOOTSTRAPPER.md#reviewed-replacement-host-initialization).
   Keep saved configuration/auth hashes and exact image identities unchanged.
   Refresh indexes with `sudo apt-get update`, then inspect
   `sudo apt-get -s --with-new-pkgs --no-remove upgrade`. Respect package holds
   and Ubuntu phasing; do not force phased updates, remove packages or upgrade
   the Ubuntu release. Docker/containerd, OpenSSH and firewall packages need
   particular review. If no upgrade or reboot is needed, report and finish.
3. Before any installation that can restart services, authenticate to Sync and
   inspect `/status`: require `needRestart`, `harvestInProgress`,
   `runnerSetupInProgress`, `defaultWizardSetupInProgress` and
   `projectOperationInProgress` explicitly false. Existing native operation leases,
   including environment leases, must be absent. Run the committed GitLab check:

   ```bash
   GITLAB_CONTAINER_ID="$(sudo docker inspect --format '{{.Id}}' system_gitlab_1)"
   sudo docker exec system_bootstrapper_1 system-bootstrapper gitlab-preflight "$GITLAB_CONTAINER_ID"
   ```

   Its JSON must show the accepted CE version, `runningJobs: 0` and
   `unfinishedBackgroundMigrations: 0`; exit zero alone is insufficient. If busy,
   leave jobs running and defer this maintenance without upgrades or reboot.
4. Reserve downtime against other operators; stop the owned public web proxy.
   In the existing GitLab container, use `gitlab-ctl stop` separately for `sshd`,
   `nginx`, `gitlab-workhorse`, `puma` and `sidekiq`; confirm they are down, then
   repeat the preflight before stopping databases. A raced job means resume the
   same GitLab services/proxy and defer with runners/controller untouched.
   Only after this final jobs-zero proof, stop the main runner pool through
   `docker exec system_bootstrapper_1 system-bootstrapper lifecycle runner-stop /system main`,
   preserving registrations. Privately record the original controller/GitLab
   restart policies, then `docker update --restart=no system_bootstrapper_1 system_gitlab_1`
   so a package-triggered Docker restart cannot revive these writers
   ([restart-policy semantics](https://docs.docker.com/engine/containers/start-containers-automatically/)). Stop the
   retained controller with `docker stop --time 30 system_bootstrapper_1`;
   wait for outstanding GitLab Docker execs to drain.
   Do not use the host CLI `stop` command here: it removes the controller
   container instead of retaining it for this maintenance procedure.
   Stop all GitLab services with `gitlab-ctl stop`, verify every runit service is
   down, then `docker stop --time 60 system_gitlab_1`; require exit zero and no OOM.
5. Install only the reviewed plan, keeping modified package configuration files:

   ```bash
   sudo env DEBIAN_FRONTEND=noninteractive apt-get -y --with-new-pkgs --no-remove \
     -o Dpkg::Options::=--force-confold upgrade
   ```

   Recheck `dpkg --audit` and package-manager completion. Preserve Docker's mounted
   volume dependency, SSH socket overrides and firewall policy. Restore the exact
   recorded restart policies before authorized reboot or explicit container start.
   Reboot only if the marker exists. Otherwise start the retained GitLab/controller
   containers so native startup reconciles runners and routing. On failure, retain
   the stopped state and policy receipts for recovery; do not reboot blindly.
   Do not rebuild, restore Seed, patch code or change image selectors.
   See [APT upgrade options](https://manpages.ubuntu.com/manpages/noble/man8/apt-get.8.html)
   and [Ubuntu phasing](https://ubuntu.com/server/docs/explanation/software/about-apt-upgrade-and-phased-updates/).
6. If rebooted, wait for a fresh pinned SSH connection and a changed boot ID;
   require the original mount and automatic Docker/controller startup. In both
   reboot and no-reboot paths, run the
   native verifier against the original baseline, with `--timeout 1200` and the
   optional token file for fresh runner-contact proof. Check `dpkg --audit`, failed
   units, SSH/firewall and Docker bindings separately: administrative 2222 remains
   source-restricted, GitLab SSH 22 public, HTTP/HTTPS 80/443 unchanged and direct
   registry 5050 loopback. Record failures and deferred/phased packages accurately.

If cloud-init fails to find a primary interface during a rename, inspect the
journal, `ip -br link`, Netplan's actual `match`/`set-name` and udev properties.
Correct an incorrect network definition first. For a confirmed startup race,
verify the installed unit is `cloud-init-main.service` and systemd supports
`udevadm wait` before adding
`/etc/systemd/system/cloud-init-main.service.d/10-wait-for-primary-interface.conf`:

```ini
[Unit]
Wants=systemd-udev-trigger.service
After=systemd-udev-trigger.service
[Service]
ExecStartPre=/usr/bin/udevadm wait --timeout=30 --initialized=yes /sys/class/net/REPLACE_WITH_CONFIGURED_INTERFACE
```

Replace the interface selector with Netplan's configured final name, then reload
systemd and verify the next boot. This waits for that specific initialized device;
it does not add a global udev settle or justify `cloud-init clean` on an existing
installation. See [udevadm wait](https://www.freedesktop.org/software/systemd/man/latest/udevadm.html).

To schedule the procedure, first test Codex authentication in a read-only run
and test pinned SSH from the actual cron account. The private task file should
reference this section and supply the inputs, authorization and failure policy.
Create its directory mode 0700 and inputs/reports mode 0600. Give each remote
run a new receipt directory and archive its result; `latest.md` is only a summary.
An optional **root user's crontab** entry below runs Sunday at 03:00 on a host
whose cron timezone is UTC. Substitute your absolute CLI, checkout and private
paths; verify the scheduler's timezone rather than assuming `TZ` changes cron.

```cron
0 3 * * 0 umask 077; /usr/bin/flock -n /private/maintenance/weekly.lock /usr/bin/timeout --kill-after=2m 90m /absolute/path/codex exec -C /path/to/reviewed/checkout --sandbox danger-full-access -c 'approval_policy="never"' --color never -o /private/maintenance/latest.md - < /private/maintenance/task.txt >> /private/maintenance/cron.log 2>&1
```

This explicitly grants unattended shell/network access: use only a trusted task,
checkout and host. The lock prevents overlapping cron runs; it is not a platform
lease. A timeout cannot prove a remote APT operation stopped: inspect its state
before recovery, never kill package managers or delete locks to force a retry.
Cron starts a separate agent run and saves local reports; it does not promise a
message in an existing chat. Check each run's time, exit result and log: an old
`latest.md` is not evidence of a new successful run. See the official
[Codex non-interactive documentation](https://learn.chatgpt.com/docs/non-interactive-mode).

### Host compatibility and container logs

Use [container compatibility and bounded logs](HOST_OPERATIONS.md) before choosing
MongoDB images or planning kernel maintenance, and when configuring or verifying
Docker log retention. It covers Ubuntu upstream-kernel evidence, CPU/image failure
diagnoses, size/count rotation, preserved configuration and deliberate recreation.

### Update the installed command

To install an exact reviewed public CLI release, replace the version placeholder
and run on the installed host:

```sh
sudo system-bootstrapper self-update install vMAJOR.MINOR.PATCH
sudo system-bootstrapper self-update status
```

The operation verifies the public CLI package and selects it atomically. The
previous version remains available through `self-update rollback`. Use
`self-update recover` after an interruption. Platform upgrades follow their
own reviewed procedure.

## Replace a host while retaining its data volume

Before native host installation, start/stop, persistence checks or recovery,
complete [host runtime preparation](../Prepare-Host.md#prepare-the-host-operations-runtime).
Fresh Quickstart prepares Node and operations automatically. Manual/source and
replacement-host paths must prepare or restore them first; `--install-host`
installs native host dependencies, not the missing operations runtime. Keep the
verified Node installation, `dist`, `node_modules` and `assets`
available offline before maintenance.

This section is the explicit volume-backed reuse path. For fresh local working
storage populated from an external backup instead, use the
[configuration-plus-Seed restore procedure](RECOVERY_CONTRACT.md#restore-an-external-seed-into-a-fresh-local-installation).
A default local installation does not preserve its working data when the VM is
deleted; Harvest to external storage and save matching configuration first.


This procedure reuses the current live data, including GitLab, configuration and
certificates. It does **not** restore an older Seed or upgrade the saved GitLab
version. Keep the volume when removing the old VM, and stop its writers cleanly
before detaching it when possible. Use the
[configuration-plus-Seed procedure](RECOVERY_CONTRACT.md) instead when only a
completed Seed and configuration backup are available. A version change follows
the separate [evolution procedure](#5-evolving-a-running-system).

Before starting, obtain your accepted host-tools revision, recorded runtime
source/image identities, filesystem UUID, mount/data paths and complete saved
configuration. The recovery manifest and declared image archives must already
have been prepared through the
[image-recovery procedure](PERSISTENT_VOLUME.md#replacing-a-vm-while-retaining-live-data).
Choose enough host resources for GitLab and any simultaneous builds or disposable
tests. Keep the configured DNS names; update their A/AAAA records if the public
address changes. Public HTTPS requires ports 80 and 443 to reach this host. Do
not apply the local HTTP preparation from section 0.2 to this deployment.

1. On the replacement Ubuntu host, fetch source as in section 0.1. Select a
   reviewed tools revision containing the initialization entry point and initialize
   its exact source, initializing submodules only for historical layouts. A prepublished accepted source mirror or Git bundle
   containing the required commits can provide this checkout while the platform's
   own GitLab is unavailable:

   ```bash
   SYSTEM_TOOLS_REVISION=REPLACE_WITH_REVIEWED_TOOLS_COMMIT
   git checkout --detach "$SYSTEM_TOOLS_REVISION"
   git submodule update --init --recursive
   ```

   A plain source ZIP without Git history does not satisfy the initialization
   tool's commit/tree verification. Keep the checkout clean. The recorded
   controller source in the image manifest may be an earlier accepted revision;
   the tool checks its tree and layout-specific Wizard
   identity separately and records the host-tools revision too. Do not update a
   submodule to its latest branch or change saved service versions to match the
   fresh-install examples.

2. Inspect `lsblk -f` and mount the **existing** filesystem at its previous
   absolute mount path. Replace these example assignments with your installation's
   values. Do not format the attached volume:

   ```bash
   PERSISTENCE_MODE=volume
   PERSISTENT_MOUNT=/mnt/bootstrapper-data
   PERSISTENT_DIR=/mnt/bootstrapper-data/platform
   SEED_DIR=/mnt/bootstrapper-data/seed
   PERSISTENT_UUID=REPLACE_WITH_EXISTING_UUID
   sudo install -d -m 0755 "$PERSISTENT_MOUNT"
   sudo mount "UUID=$PERSISTENT_UUID" "$PERSISTENT_MOUNT"
   findmnt --mountpoint "$PERSISTENT_MOUNT"
   ```

   If it is already mounted, verify its UUID and target instead of mounting it
   again. Recreate the private selector with only these storage settings; unrelated
   old image overrides could select the wrong services:

   ```bash
   sudo install -d -m 0700 /etc/system-bootstrapper
   sudo tee /etc/system-bootstrapper/persistence.env >/dev/null <<EOF
   PERSISTENCE_MODE=volume
   PERSISTENT_MOUNT=$PERSISTENT_MOUNT
   PERSISTENT_DIR=$PERSISTENT_DIR
   SEED_DIR=$SEED_DIR
   PERSISTENT_UUID=$PERSISTENT_UUID
   EOF
   sudo chmod 0600 /etc/system-bootstrapper/persistence.env
   ```

3. Verify that `platform/recovery/images.json` describes the recorded source,
   exact image IDs, local aliases and checksummed archives. The full manifest
   schema and input requirements are in the
   [initialization tool documentation](BOOTSTRAPPER.md). Missing source
   identities or aliases are a preparation failure, not permission to substitute
   a different image or copy a private recovery script onto the host.

4. If the retained configuration uses `GITLAB_SSH_BIND='22'`, first prepare and
   freshly test administration on port 2222 as described in
   [Public 7](#public-7-separate-administrative-and-gitlab-ssh), then free the host's
   port 22. A fresh Ubuntu host commonly reserves 22 for its own SSH service;
   the initializer will not move that listener for you. Perform the host/firewall
   steps before initialization and let the initializer start GitLab; the
   in-controller reconciliation commands in Public 7 are for an already running
   installation. Preserve the retained GitLab binding instead of reverting saved
   configuration to a first-install example.

   Run the committed initialization coordinator from this reviewed checkout:

   ```bash
   sudo env PERSISTENCE_ENV_FILE=/etc/system-bootstrapper/persistence.env \
     system-bootstrapper host-bootstrap initialize \
       --install-host \
       --receipt-dir /var/log/system-bootstrapper/initialize-REPLACE_WITH_OPERATION_ID \
       --timeout 1200
   ```

   Choose a new receipt directory for each attempt. `--install-host` installs the
   documented Ubuntu dependencies, Docker and Certbot. Omit it if the host is
   already prepared. The coordinator validates storage, source and archives,
   captures a baseline, loads the declared images, installs volume/TLS host
   integration, starts the services and checks their actual application readiness.
   It never formats a filesystem, restores Seed or changes the saved configuration.

   For a small host with sufficient **root-disk** space, explicitly add
   `--swap-gib 8` if you want the tool to create swap. It refuses an existing
   `/swapfile` or insufficient free space; swap does not replace RAM needed for
   simultaneous candidate tests. Add `--renewal-dry-run` on a retained public
   HTTPS installation to test Certbot through the shared renewal lease without
   stopping the proxy. Add `--redirect-from https://example.com` only when that
   origin is configured to redirect to the public Wizard.

   For fresh GitLab runner-manager contact verification, provide
   `--gitlab-token-file /root/REPLACE_WITH_PRIVATE_API_TOKEN_FILE`. The file must
   be private (mode 0600) and contain a token with the documented administrator
   `read_api` access. It is not a command-line token value. Without that input,
   the receipt marks the API contact check as skipped; running containers alone
   must not be reported as proof that managers are online.

5. Inspect the private operation status and structured verification receipt. The
   checks cover unchanged saved configuration, exact service images and Cube,
   persistent mount backing, authenticated Sync Fetch, Wizard/GitLab/registry
   routing and configured host TLS integration. Missing private Wizard images
   are pulled at the saved immutable digest through
   [temporary scoped registry recovery](RECOVERY_CONTRACT.md#pulling-a-restored-private-wizard-image).
   Do not publish the private configuration, token file or raw logs.

   To repeat runtime verification against the captured baseline, use the same
   committed verifier and add the optional token/redirect arguments as needed:

   ```bash
   sudo system-bootstrapper host-bootstrap verify-runtime --checkout "$PWD" check \
     --persistence-env /etc/system-bootstrapper/persistence.env \
     --baseline /var/log/system-bootstrapper/initialize-REPLACE_WITH_OPERATION_ID/baseline.json \
     --output /var/log/system-bootstrapper/initialize-REPLACE_WITH_OPERATION_ID/recheck.json \
     --timeout 1200
   ```

If a required entry point fails because behavior is missing, fix that behavior
through a merge request and its applicable checks before deploying the corrected
tools. Keep incomplete-operation markers and receipts for diagnosis; do not
bypass guards or restore a stale Seed to make a host replacement continue.

## 1. Main actions

| Action | What happens |
| --- | --- |
| Edit (pencil) | Opens the dialog for the server address and Sync credentials |
| Submit / Connect | Signs the Wizard into the Sync service |
| Disconnect | Disconnects the Wizard |
| Open | Loads a configuration file from your computer into the Wizard |
| Backup | Downloads configuration as JSON or a ZIP containing JSON, generated environment files, `recovery.json` and `RECOVERY.md` |
| Fetch | Retrieves saved instance settings; without a configuration, the current version loads marked suggestions |
| Push | Reviews and applies configuration; existing application routing reloads the proxy, while wider changes restart the instance |
| Restart | Restarts services using the transferred configuration |
| Register / Unregister | Checks/registers or unregisters configured runner managers |
| Harvest | Publishes a cold snapshot of GitLab data, certificates and certificate-renewal state in the seed directory |
| Harvest and configuration backup | Coordinates a native Harvest with a matching configuration ZIP to download and store independently |
| Configure System Beta | Explicitly reserves an existing shared source project and optional fixed Beta address; no extra build or Production change |
| Credential expiry | Reads selected automation credential metadata and shows known dates, warnings and unknown states |
| System diagnostics | Checks configured registry connectivity; an optional separate action pulls the exact helper image through the selected runner daemon |
| Seed | Validates a completed Seed and restores into fresh live service-data directories |
| Reset | Deletes the main and project configurations through the reset workflow |
| Update | Updates source code through the existing update workflow |

See [development previews](DEVELOPMENT_PREVIEWS.md),
[coordinated backups](COORDINATED_BACKUP.md), [credential expiry](TOKEN_EXPIRY.md)
and [system diagnostics](SYSTEM_DIAGNOSTICS.md) for prerequisites and limitations.

**Configuration and persistent service data are managed separately.** Open/Backup
and Push/Fetch manage configuration. Harvest/Seed handle service data. Neither
configuration download includes the Seed, databases or registry contents. Harvest
and Seed are not needed to view a configuration with Fetch.

A new configuration ZIP includes `recovery.json` and `RECOVERY.md`. They record
saved and observed release/source/image identities where available and explain
their completeness. An exported reference does not preserve its image: retain
accessible images, matching private configuration and a separate completed Seed
before relying on recovery. Older configuration backups can still be opened;
missing recovery metadata does not establish a verified recovery set. Extended ZIPs
require compatible accepted 1.0.0+ recovery tools; that requirement does not upgrade
the saved runtime images. Follow the
[recovery inputs guide](RECOVERY_CONTRACT.md) to verify all matching inputs.

Current implementation detail: the existing Wizard **Seed** action also
transfers the main configuration from the form before restoring data. Check the
form before invoking it. First-startup suggestions did not change this coupling.
Use Push for the initial setup in chapter 0.

Harvest stops GitLab and requires a clean shutdown before copying its data. It
coordinates with certificate renewal and publishes a checksummed completion
manifest only after copying succeeds; previous completed snapshots remain
available. Seed validates the snapshot and requires the matching GitLab image
before restoring. Save a matching configuration backup separately and follow the
[recovery contract](RECOVERY_CONTRACT.md). Local live layouts require a separate external Seed filesystem. Legacy
volume layouts may keep their disjoint Seed on the retained live volume; that
does not protect against losing that volume.

## 2. Setting up GitLab runners

A runner executes jobs in your GitLab pipelines. It can be set up automatically
for the Bootstrapper's own GitLab instance. Automatic setup requires GitLab 16
or newer; the historical GitLab 12 image default does not support this workflow.
Use the image settings from chapter 0 for the local test.

### 2.1 Set the count and start the runners

1. Open the Wizard and connect to Sync using **Edit → Submit**.
2. Load the existing configuration with **Synchronize → Fetch** so the next Push
   preserves your configured hosts.
3. Under **Gitlab Runners**, enter the desired count, initially **1**. The allowed
   range is 0 to 50; choose a count appropriate for your computer's memory and CPU.
4. Leave **Runner authentication token** empty for automatic setup. A token
   already loaded by Fetch can stay in place: it will be reused.
5. Transfer and apply the settings with **Synchronize → Push**; restart is automatic.
   Wait for GitLab startup and runner registration.
6. Check the Ubuntu console:

   ```bash
   sudo system-bootstrapper status runners
   sudo system-bootstrapper logs runners
   ```

   With a count of 1, the shared pool should show `runner/1`. The log snapshot
   can show failures while checking for jobs. Verify registration in GitLab.
7. Sign into GitLab as an administrator and check **System Bootstrapper Docker
   pool** under **Admin → CI/CD → Runners**. Its connected runner managers must
   be online. Projects can use this instance runner when instance runners are
   enabled for that project.

The count means **runner containers in a shared instance runner pool**. GitLab
shows one runner entry with multiple managers, rather than a separate global
runner entry for each container. Open the runner's detail page and inspect
**Runner managers** for each container's system ID and online status. The
automatically created pool has the tags `docker` and `aws` and also accepts
untagged jobs.

### 2.2 Show the token and download the configuration

1. After restarting, reconnect the Wizard to the configured Sync address if
   needed, for example `http://sync.localhost` locally.
2. Select **Synchronize → Fetch**. The Wizard now also loads the generated runner
   token from the Bootstrapper configuration.
3. The token is hidden by default. Use **Show** to display and copy it from the
   input field; **Hide** conceals it again.
4. Select **Backup** to download the configuration, including its runner token,
   as Bootstrapper JSON. Keep this file private.

The export stores the token under `gitlabRunnerToken` and the count under
`gitlabRunnerScale`. The token belongs to that GitLab instance; an independent
new GitLab database will not recognize it. Leave the field empty again for
automatic first setup against a new database. Manually supplied tokens are also
supported and are not replaced with automatically generated ones.

### 2.3 What happens internally

The Bootstrapper waits for GitLab's readiness check and uses its existing Docker
access to its own GitLab container. Inside that container, it creates a temporary
administrator access token with the `create_runner` scope, creates the instance
runner through the GitLab API, and immediately revokes the access token, including
on API failure. The access token stays inside the GitLab process and appears in
neither the Wizard nor the JSON backup. It expires the following day as a fallback
for abrupt process termination; subsequent setup also revokes leftover setup tokens.

Only the runner authentication token is saved in the Bootstrapper configuration.
Repeated registration reuses the existing pool. Each manager persists its own
`config.toml` and system ID beneath `PERSISTENT_DIR/runners/<pool>/<index>/`.
Restarts reuse these identities. Scaling down retains the directories so a
later scale-up can reuse them; stopped managers can remain visible as offline
entries in GitLab. Do not delete the whole runner pool to remove one old manager.
Runners use the `gitlab` service name on the shared Docker network so a GitLab
restart with a different internal
IP does not break their connection. Register updates old internal IP endpoints
in managed runners without changing their tokens or externally configured addresses.
Recovery after interrupted configuration persistence locates the managed pool by
name. Keep that entry's name unchanged if you want this recovery behavior.

**Register** starts or scales runners using the saved configuration and checks
their registration. **Unregister** unregisters the managers. With modern token
registration, the global runner entry remains in GitLab. Count **0** stops the
runner containers without deleting the pool or token. Wizard changes are only
transferred when you use Push.

This setup does not change the Harvest/Seed cycle. Bootstrapper configuration
continues to be managed through Push/Fetch and Open/Backup.

### 2.4 Local functional test

For an explicitly disposable test instance, the native runner audit creates a
private, uniquely marked smoke project and pipeline, checks the actual runner,
downloads its result and verifies authenticated Fetch. It reads the existing
ready automation credential without minting a Rails token or renewing credentials.
The audit creates a short-lived project token, revokes that exact token and requests
deletion only of its own marked project; GitLab deletion is asynchronous.

Run inside the reviewed controller after normal setup, with an immutable job image
you have selected and made available to its runner:

```bash
sudo docker exec -w /system system_bootstrapper_1 node tests/gitlab-runner/live/runner.js \
  --allow-disposable-project \
  --job-image 'alpine@sha256:REPLACE_WITH_64_HEX_DIGEST' --timeout 720
```

This opt-in operation must not target Production. A private metadata-only receipt
under the controller state records the exact owned project and cleanup status.
After an interrupted audit, inspect the reported receipt and use the same entry
with `--allow-disposable-project --cleanup-record /state/live-runner-audit-OPERATION.json`.
Cleanup never deletes a project whose identity or ownership marker changed.
The existing disposable candidate also verifies real runner/registry job execution;
this optional manual audit adds no pipeline stage.

If runner setup fails, platform startup continues so you can correct the
configuration in the Wizard. Check the Bootstrapper output, correct the settings
and try **Register** again.

## 3. Configuring applications and environments

The Wizard's **Projects** section was previously named **Proxy**. It describes an
application with its **Production**, **Beta** and **Review Apps** environments.
Use **Add Project** to create its deployment configuration. An NGINX proxy forwards
requests for configured domains to the corresponding application containers.
The proxy is one part of the application configuration.

Some images in chapter 0 still show the former **Proxy** label. The current
interface uses **Projects** in the same location.

For new projects, the **Project Key** is exactly the GitLab name and path. Only
lowercase letters a–z and digits are allowed; existing stored keys are not renamed.

Connect the Wizard to Sync and use **Fetch** first. Under **Projects → Add Project**,
choose the namespace, check availability and configure the enabled environments
with their HTTP/HTTPS settings. **Save** creates a private GitLab repository with
a README and generated CI. Setup reports progress asynchronously. Occupied
repositories are neither adopted nor overwritten; repeated Save does not create
duplicates.

### 3.1 Start an application from a template

In the creation dialog, choose an **Application template**:

| Selection | Generated starter |
| --- | --- |
| React + TypeScript + Vite | React source, Vite build, lockfile and Dockerfile |
| Angular + TypeScript | Angular source, CLI build, lockfile and Dockerfile |
| General web project | HTML, CSS and JavaScript without a framework build, with a Dockerfile |
| Empty repository | Repository and CI only; add your own source later |

The first three options include a Dockerfile. Save creates the files and matching
CI and starts the first pipeline after configuring routing. The pipeline builds
and publishes the image, checks its HTTP response and starts automatic deployments.
For a manual deployment, start the corresponding job in GitLab yourself.

Open the pipeline link and wait for the build and deployment jobs to succeed
before checking the application domain. A repository link alone does not prove
that an application is running. You can then work directly on the generated
source; the Dockerfile and pipeline remain editable too. GETTING_STARTED.md in
the new repository explains the local commands. New Angular and React projects
build with Node 24, as does the System Wizard itself.

An empty repository is not yet a running application. In that workflow, the
pipeline waits for application source with a Dockerfile. Repository metadata
survives Fetch and JSON Backup/Open. See the [project guide](PROJECT_BOOTSTRAP_GUIDE.md)
for the complete instructions, including recovery after errors.

### 3.2 The automatically registered System Wizard

Startup retains the managed Wizard project and its Production identity. Use
Fetch to read its existing repository and routing settings. The running Wizard
address and certificates remain configured under General; repeated startup does
not replace the interface or overwrite an unrelated repository.

System and Wizard now share one repository, with ordinary application source
under wizard/. Develop, review and test their changes together in the System
pipeline. The System row no longer offers separate source import, standalone
build activation or System Review deployment. Ordinary application projects
retain their independent Review, Beta and Production environments.

Choose **Configure System Beta** to select an existing private System source
project, a protected default branch, a suitable runner and an optional fixed
HTTPS Beta address with valid certificates. Preflight is read-only; confirmation
reserves settings without creating projects, starting builds or deploying.
Follow the [System Beta guide](SYSTEM_CANDIDATE_REVIEW.md) to review a Wizard
change on Beta before merge. Run the manual Deploy job in the tested MR pipeline,
then open its GitLab environment link. Beta uses the candidate's exact Wizard
image. Use the owning pipeline's Stop job to take that deployment offline.

Old JSON/ZIP configuration and fetched settings remain readable. Explicitly
migrate version 1 preview settings through Configure System Beta; a saved Review
hostname never becomes a Beta hostname automatically. Retain repository/import
history, source edits, bindings, generation floors and tombstones. Stop legacy
resources using their original owned job and helper before migration; active,
pending, retired or uncleared stopped routes block setup. Never delete receipts
to bypass these checks. Configuration backup and matching Harvest/Seed recovery
remain separate requirements.

#### Inspect the shared candidate

Open the selected System project's pipeline and wait for all required component,
image, browser and disposable platform checks. A green job alone is insufficient:
the Beta binding checks the candidate release artifact, shared commit, Wizard
source tree, exact image identities and ownership. Expired or inconsistent
artifacts prevent a new deployment. Stop uses the retained binding and helper.
Production stays selected until a separate deliberate, verified promotion.

The disposable platform test runs real shared setup, binding, Beta containers,
TLS, Stop and cleanup. Its authorization verifier uses explicit contract fixtures
because the parent candidate is still running. This is lifecycle coverage plus
positive and negative production-verifier contracts, not proof of authorization
by a completed native candidate pipeline. See the [acceptance boundary](../tests/e2e/GUIDED_PREVIEW_ACCEPTANCE.md).


### 3.3 Shared and additional runners

The runner settings have two different purposes:

| Location in the Wizard | Meaning |
| --- | --- |
| General → Gitlab Runners | Shared instance runner pool available to multiple GitLab projects |
| Projects → Additional runners (optional) | Additional runner containers for this application configuration, using a separately supplied token |

Start with **0** additional project runners. Your pipelines can use the shared
pool when instance runners are enabled for the GitLab project and the job tags
match. A value of 0 does not disable the shared runners; it simply starts no
additional containers for this application.

For additional runners, their GitLab registration and token determine which
projects can use them. Associating a runner with a Project Key alone does not
restrict it to that GitLab project. Automatic token creation in chapter 2 applies
to the shared instance pool.

## 4. Troubleshooting

| Observation | Next step |
| --- | --- |
| `localhost` does not open | Keep an Ubuntu console open and check `sudo system-bootstrapper status` and `sudo system-bootstrapper logs controller` |
| Connect reports Network Error | Check the address through Edit: `http://localhost/sync` at local first startup, then the configured Sync domain |
| Login is rejected | Retrieve the active values using the private local command in section 0.4; saved main settings override first-startup credentials |
| The form contains Example values | Connect and run Fetch first; an unconnected form is not the server configuration |
| Fetch returns 404 on a fresh instance | Reload the Wizard; both the Wizard and Sync must use versions supporting suggestions |
| Saved Example values return | Fetch prioritizes saved settings. Correct them explicitly in the Wizard; suggestions do not overwrite existing configuration |
| GitLab is not reachable yet | After Push triggers its automatic restart, wait for `healthy` using `sudo system-bootstrapper status gitlab`; check `sudo system-bootstrapper logs gitlab` if needed |
| Four configured runner containers appear as one GitLab runner | Open the runner detail page and inspect **Runner managers**; the shared pool has one entry with independent manager system IDs |
| Startup reports missing persistent storage | Check the selected mode and directory; mount an explicitly selected live volume instead of changing modes to bypass its guard |
| A pipeline waits for its runner after a GitLab restart | Register checks the pool and updates managed internal IP endpoints to the stable Docker service name |
| A pipeline cannot resolve `registry.localhost` | Run `sudo system-bootstrapper host-bootstrap prepare-local --checkout "$PWD"` again in Ubuntu; WSL may reset local hosts entries at startup |
| MongoDB fails before database initialization | Run `system-bootstrapper host-bootstrap container-preflight --checkout "$PWD"` on the daemon host; distinguish CPU, Ubuntu upstream kernel and image execution using the [host operations guide](HOST_OPERATIONS.md) |
| Container logs have no verified rotation | Inspect the exact containers with `system-bootstrapper host-bootstrap log-policy --checkout "$PWD"`; apply and verify the bounded policy through a deliberate deployment, with no assumed maximum age |
| Status shows no separate Sync Node service | Node runs inside the Controller. At first startup, `sync` is the NGINX access point |

If the CLI or platform is unavailable, use Docker directly on the daemon host.
Keep raw logs private. They can contain operator or request data.

```bash
sudo docker ps -a
sudo docker logs --tail 60 system_bootstrapper_1
```

See [Prepare-Host.md](../Prepare-Host.md) for further technical details.


## 5. Evolving a running system

For an unmodified official release, start with the [public upgrade guide](RELEASES.md#upgrade-and-rollback)
and its version-selectable Wizard Docs checklist. The committed public release
command plans and explicitly applies only declared tested transitions; Quickstart
is the fresh-install path. Source builds and forks use the accepted-successor
workflow below. Publication never upgrades a running installation.

See [architecture, origins and vision](ARCHITECTURE.md) for the generation model,
repository map, historical diagram and the boundary between today’s tools and
future autonomous renewal.
[Dependency update operations](DEPENDENCY_UPDATES.md) explain discovery, explicit
approval, grouped proposals and recovery of the dedicated bot. Follow the
[dependency security guide](DEPENDENCY_SECURITY.md) for lockfile audits and compatible fixes.

System evolution uses the development platform to change the source from which
its successor is built. Generation **A** hosts the source, requirements, merge
request, runner and image registry. Its pipeline builds and tests generation
**B**. After review and a deliberate promotion, B supplies the same machinery
for the next change. Merely restarting A or rebuilding an unchanged image does
not demonstrate an improvement.

The source is the DNA; service state is a separate input. Neither a public code
mirror nor a container image contains an installation's users, repositories,
issues, merge requests, registry blobs or encryption secrets. A successor must
preserve those inputs as well as reproduce the container definitions.

### 5.1 Prerequisites and ownership

The host promotion commands below target the Ubuntu installation with a
configured GitLab HTTPS origin. The local WSL/HTTP first-install path is separate.
Before opening the change, prepare the following:

| Input | Requirement |
| --- | --- |
| Accepted source | A clean, reviewed System revision including its Wizard source tree (or the exact Wizard gitlink for a historical release). Every initialization, recovery, verification and deployment entry point must be versioned in that checkout. |
| Existing generation | Record the GitLab version and edition, immutable service-image references and controller/Wizard source identities. Saved configuration takes precedence over first-install examples. |
| Candidate resources | A trusted runner/host with capacity for Production and a separate disposable platform, including image archives and database copies. Obtain the resource lease before starting the heavy job. The current harness allows 12 GiB candidate RAM; this is not the total host requirement. |
| Isolated state | Separate candidate containers, networks, Docker daemon and data directories. Never attach A's writable database or registry directories to B while A is running. |
| Recovery checkpoint | A completed, checksum-verified cold Harvest or an equivalently consistent supported backup, matching configuration, GitLab secrets and the exact previous images. Preserve the full Certbot account/renewal tree and any separately configured external storage. |
| Independent recovery access | SSH/console access, the accepted checkout or Git bundle, required image archives, private storage selectors and credentials remain available while the platform's own GitLab is down. |
| Promotion authority | An authorized maintenance window, a named operator/coordinator, the exact candidate evidence and a recovery decision point. A successful merge alone does not authorize arbitrary Production changes. |

Use your own domains, selected working storage and private credentials. Keep
installation-specific selectors, backups, logs and receipts outside Git. The
repository owns the logic that produces and validates them; it does not contain
an operator's passwords or data. Transfer secrets through the entry point's
private inputs, never through a public pipeline specification or job log.

The [candidate harness](../tests/e2e/README.md) uses a privileged private Docker
daemon and therefore requires trusted code. Its resource limits are ceilings,
not a reservation or a disk quota. A small host capable of serving the Wizard
and GitLab is not necessarily capable of testing a second full platform.

### 5.2 Develop B through A's merge-request workflow

1. Record the intended improvement and acceptance criteria in the installation's
   selected tracker. Create a branch from the accepted default branch.
2. Change the committed image selectors, build recipes, tools and documentation
   together. Pin the exact GitLab edition/version and image digest. Do not use a
   floating tag to select the successor. Retain the previous accepted pins.
3. Open a GitLab merge request. Test the committed revision; uncommitted local
   edits or private wrappers are not part of the candidate. A missing operation
   must be implemented and reviewed here before it is used on a live host.
4. Keep the required merge gates enabled. Documentation-only changes use the
   short documentation lane; image, CI, script and infrastructure changes use
   the complete runtime lane. Do not classify an upgrade as documentation to
   avoid migration testing.
5. Review the implementation and its evidence, merge only when the required
   current pipeline succeeds, and delete the merged working branch. The merged
   default-branch revision receives its own applicable checks before promotion.

The pipeline stages and their evidence are described in the
[test guide](../tests/README.md#full-system-and-platform-gates). Component checks
run without the host socket or network inside their child containers.
`test:candidate-image` builds the complete System image from committed inputs.
`test:platform-candidate` serializes the resource-heavy real platform checks and
must pass before runtime publishing. The pipeline's resource group complements,
but does not replace, host capacity checks and the operator's resource lease.

When public distribution is enabled, the Docker Hub publication job follows
these required checks on the protected default branch or a protected version
tag. It copies the accepted complete controller and matching Wizard rather
than rebuilding either after acceptance. Each receives a full-source-commit
tag; a protected `vX.Y.Z` tag can add a version alias. The release receipt binds
source revision/tree, layout-specific Wizard source identity, image IDs and immutable Docker Hub
references. Existing conflicting aliases are rejected, and anonymous pull
verification checks that both public images can be retrieved without publisher
credentials. See [publisher configuration](../Prepare-Host.md#publish-your-own-public-releases).

Public publication does not promote Production or back up service data. A new
operator selects that accepted source plus the two digest references and uses
`system-bootstrapper install` through the fresh-install handbook path.
Existing installations retain their saved selectors and require the appropriate
reviewed promotion/migration procedure instead.

For combined guided previews and GitLab migration, `guidedPreviewAcceptance === true`
and `gitlabUpgradeAcceptance === true` select one fixed 75-minute execution budget.
Adding a prepared `publicUpgrade` fixture selects one fixed 360-minute budget for
the additional real public CLI plan/apply, fresh matching cold Seed/configuration
backup, interrupted offline image recovery and separate controller restart with
durable recovery selectors. Without that fixture the combined scenario retains 75 minutes.
An upgrade without guided previews retains 60 minutes; ACME without an upgrade
retains 25 minutes; ordinary smoke retains 20 minutes. The original candidate,
restored candidate, ACME authority and all side owners share the original absolute
deadline. Starting a phase or replacing a host never resets it; a timeout fails
acceptance without an automatic extension.

The full platform CI job allows a 390-minute runner script, a separate ten-minute
`after_script` and a 405-minute job limit for preparation, execution, publication
and artifact collection. The shared System Beta scenario reuses the existing
candidate images and starts no additional Wizard build or System pipeline. Its
native setup, binding, Beta deployment, TLS, Stop and owned cleanup are verified;
authorization uses contract fixtures because the parent candidate has not yet
completed. This does not prove authorization by a completed native pipeline.
Ordinary application Review/Beta checks remain required. The deadline is an upper
bound, not a runtime guarantee or a measured saving. The candidate remains limited
to 12 GiB RAM and four CPUs. All nested work shares this ceiling. Completed
subprocess failures abort their step immediately. Readiness polling retries
transient startup states; confirmed container or identity failures abort
immediately. Native operation limits and bounded readiness, diagnostic and cleanup
commands remain in force. Normal full-acceptance Docker calls use the remaining
shared deadline, without competing per-command transport limits. Reports
distinguish a timed-out invocation from a process exit. The overall ceiling is an additional
safeguard, not a required wait.

Documentation-only changes retain their short
lane. No earlier passing fixture or MR run replaces the required acceptance for
the exact merged source being promoted.

### 5.3 Validate existing-state migration, not only first startup

A blank B starting successfully does not prove that A can be upgraded. Validate
the transition using representative state created at A's GitLab version, then
move only a consistent copy into the isolated candidate:

1. Establish representative users, repositories, issues, merge requests and
   discussions, encrypted settings and a registry image. Record identities and
   repository/image hashes as private test oracles.
2. Stop all writers through the supported backup procedure and verify the
   checkpoint before copying. Keep the original generation or its recoverable
   checkpoint separate from the candidate's writable data.
3. Start the candidate with the proposed GitLab image and allow required regular
   and background migrations to complete. Check GitLab's readiness and migration
   state; a running Docker container alone is insufficient.
4. Verify preserved identities, encrypted settings and registry pulls, then run
   a real runner build/push/pull pipeline. Exercise a deliberately failing job
   to prove that downstream delivery is blocked. Verify authenticated Sync
   Fetch, the exact System Cube, Wizard routing and persistent mount boundaries.
5. Exercise failure and recovery. Remove only exactly owned candidate resources;
   retain sanitized source/image/stage evidence and cleanup receipts. Candidate
   data archives and secrets must not become public CI artifacts.

The existing configuration-plus-Seed scenario provides representative state and
cold-recovery checks; see its
[verification boundary](RECOVERY_CONTRACT.md#verification-boundaries). A check
that restores to the same GitLab version is not, by itself, evidence of a
cross-version migration. Require explicit source-version and target-version
migration results for an upgrade.

### 5.4 Example: a GitLab security patch is a system evolution

The committed [security release profile](../infrastructure/gitlab/security-release.json)
declares a GitLab CE **19.5.3 → 19.6.1** transition and a GitLab Runner
**19.5.1 → 19.6.0** transition with its matching helper. The linked upstream
[patch advisory](https://docs.gitlab.com/releases/patches/patch-release-gitlab-19-6-1-released/)
and [Docker upgrade guidance](https://docs.gitlab.com/update/docker/) describe
its prerequisites. The already completed 19.5 upgrade stop permits this direct
transition; see the
[operator procedure](#migrate-gitlab-through-the-accepted-controller). Earlier
installations must complete their accepted upgrade path to 19.5.3 first. Preflight
rejects unfinished background migrations in every configured database, including
failed or paused work. Required database and post-deployment migrations must finish;
check the source/target upgrade path rather than treating any newer image as an
interchangeable patch.

The selected System/CI images and new versioned Wizard recipes also install the
committed public CA bundle. Existing reserved recipe hashes remain valid and do
not silently acquire a different trust store: upgrade such recipes explicitly.
These inputs and their tests are part of the reviewed candidate, alongside the
service versions. Runtime configuration still supplies any installation-specific
private certificate authorities separately.

Here the improvement is measurable: the accepted target image contains the
specified upstream fixes, the previous database migrates successfully, and
projects, credentials and the platform's build/delivery behavior remain usable.
A hosts the merge request and runs these tests for B; changing the image directly
on the live host first would bypass that evolution process.

A single-node GitLab has downtime during this patch's database migration. The
Wizard's two-container proxy switch does not turn a GitLab database upgrade into
a zero-downtime rollout. Do not run old and new GitLab versions against the same
live data or promise that switching NGINX back reverses a database migration.

### 5.5 Promote the accepted successor

Before stopping A, retain the accepted source and required tools outside the
GitLab service being upgraded. Preserve the exact image evidence and a verified
checkpoint on storage that remains accessible during maintenance. Preload the
required images if their registry will be unavailable during the switch. A
prepublished accepted mirror or Git bundle, including any historical pinned
submodule sources, breaks the dependency on needing GitLab to recover GitLab; a
private local script does not.

To retain source independently, run these standard Git commands from the clean
accepted checkout on your management host while its sources are available:

New releases include ordinary apps/wizard/ source in the System bundle. The conditional
Wizard bundle commands apply only to a historical commit whose tree records a
gitlink; preserve that exact second repository for its historical recovery.
Source identity is layout-specific: shared releases record sourceLayout as
system-monorepo-v2, sourceRevision as the System commit and wizardSourceTree as
the Wizard directory tree. A missing source layout retains the strict historical
gitlink interpretation. Neither configuration imports nor Seed restores rewrite
this evidence or published Git history.

```bash
umask 077
git submodule update --init --recursive
SOURCE_BUNDLE_DIR=/root/system-successor/source
install -d -m 0700 "$SOURCE_BUNDLE_DIR"
git bundle create "$SOURCE_BUNDLE_DIR/system.bundle" HEAD
git bundle verify "$SOURCE_BUNDLE_DIR/system.bundle"
if git ls-tree HEAD wizard | grep -q '^160000 '; then
  git -C wizard bundle create "$SOURCE_BUNDLE_DIR/wizard.bundle" HEAD
  git -C wizard bundle verify "$SOURCE_BUNDLE_DIR/wizard.bundle"
fi
git rev-parse HEAD
```

Keep the recorded System revision and the verified bundles outside the GitLab
service. A later replacement host can clone `system.bundle`, check out that
recorded revision and initialize the Wizard without contacting GitLab or GitHub:

```bash
git clone "$SOURCE_BUNDLE_DIR/system.bundle" /opt/system
git -C /opt/system checkout --detach "$SYSTEM_TOOLS_REVISION"
if git -C /opt/system ls-tree HEAD wizard | grep -q '^160000 '; then
  git -C /opt/system \
    -c protocol.file.allow=always \
    -c submodule.wizard.url="$SOURCE_BUNDLE_DIR/wizard.bundle" \
    submodule update --init --recursive
fi
```

Transfer the private bundles to that host first and set `SOURCE_BUNDLE_DIR` and
`SYSTEM_TOOLS_REVISION` deliberately. The file-protocol override applies only to
this invocation using the verified local bundles. The conditional commands cover historical Wizard
submodules; include equivalent recorded bundles if your fork adds more submodules.
A plain source ZIP does not contain the Git objects needed by initialization.

Production promotion uses the committed operator entry point from that accepted
checkout. It must bind its actions to the reviewed source, image pins, successful
candidate results and exact existing installation. Run it from the host or an
independent management connection, rather than relying on a CI job to survive
stopping the GitLab that coordinates it.

For the declared CE 19.5.3 → 19.6.1 transition,
[`infrastructure/gitlab/security-release.json`](../infrastructure/gitlab/security-release.json) contains the
allowed image pins. Before planning or entering downtime, pull all six image
references: `fromImage`, `toImage`, `runner.fromImage`, `runner.toImage`,
`runner.fromHelperImage` and `runner.helperImage`. These include both GitLab
versions and the previous and target Runner/Helper pairs. First deploy the
**exact tested full controller image** containing the
accepted tools, while preserving the saved 19.5.3 GitLab selection. Do not rebuild
another image from the same tag and assume it has the tested identity. The helper
requires the running controller to match the image recorded by the accepted
candidate evidence; publishing a runtime base alone does not meet this condition.

#### Stage the accepted controller from the host

Check out the accepted merged source, including any historical pinned submodules. Download these
**frozen** artifacts from its `test:platform-candidate` job:

- `test-results/successor/release.json`
- `test-results/successor/candidate-results.json`

Keep them in a private directory, for example `/root/system-successor/`, at mode
0600. Do not substitute the working `test-results/e2e/` receipt: independent cleanup
can append results there after publication, while the frozen copy's bytes are
bound to the release hash.

Provide a private token file that can read the source project's pipeline, jobs
and artifacts and pull its private registry image. Suitable `read_api` and
`read_registry` access is sufficient when the account's project permissions allow
those operations. The token value is never a command argument. The host helper
checks the configured GitLab HTTPS origin, current default-branch revision,
required successful internal jobs, exact candidate-job identity, authenticated
artifact bytes and published image/source labels. An optional GitHub mirror
failure alone is recorded separately; it does not substitute for or weaken any
internal runtime test. Other pipeline failures block promotion.

First run the source/CI input check:

```bash
sudo system-bootstrapper promote --checkout "$PWD" \
  --operation promote \
  --persistence-env /etc/system-bootstrapper/persistence.env \
  --release /root/system-successor/release.json \
  --evidence /root/system-successor/candidate-results.json \
  --gitlab-url https://gitlab.example.com \
  --token-file /root/system-successor/gitlab-api-token \
  --checkpoint-dir /mnt/bootstrapper-data/platform/recovery/controller-promotions/REPLACE_WITH_OPERATION_ID \
  --cold-maintenance --timeout 1200 --check-only
```

Replace the origin and paths with your deployment's values. After review, run
the same command **without `--check-only`** to perform the authorized controller
promotion. `--cold-maintenance` is the bridge for an older controller whose Sync
API cannot prove the project queue is idle: the committed helper stops public
traffic, freezes the old controller with restart disabled, drains its remote
work, cleanly stops the old GitLab and takes a verified cold checkpoint before
starting the accepted controller. This is a maintenance interruption. Do not
replace this proof with an operator assertion that an old API is idle.

For a controller already supporting the required idle/lease protocol, omit
`--cold-maintenance` only when the helper accepts that protocol. Normal native
startup may reconcile NGINX and the Wizard; the acceptance condition is that
GitLab remains on the recorded old image/version and no GitLab migration has
started. The controller is selected through a source/job-specific local alias
bound to the accepted image ID. Its immutable registry reference remains release
metadata; the local alias allows a later cold start from an archive before the
platform's own registry is available.

If this **controller** operation is interrupted, use its same checkpoint with
the committed status and, when appropriate, abort actions:

```bash
sudo system-bootstrapper promote --checkout "$PWD" \
  --operation status \
  --persistence-env /etc/system-bootstrapper/persistence.env \
  --checkpoint-dir /mnt/bootstrapper-data/platform/recovery/controller-promotions/REPLACE_WITH_OPERATION_ID

sudo system-bootstrapper promote --checkout "$PWD" \
  --operation abort \
  --persistence-env /etc/system-bootstrapper/persistence.env \
  --checkpoint-dir /mnt/bootstrapper-data/platform/recovery/controller-promotions/REPLACE_WITH_OPERATION_ID \
  --timeout 1200
```

Inspect status before choosing an action. Controller abort verifies its owned
operation, restores the previous controller configuration and resumes the old
controller on the **same GitLab image**. It does not rewind the database and
refuses a changed GitLab image. After GitLab migration has begun, use the separate
GitLab checkpoint recovery below. The host controller tool has no `resume` action;
database rollback requires restoration through the GitLab upgrade helper.

#### Migrate GitLab through the accepted controller

Copy the frozen `candidate-results.json` privately as
`accepted-candidate-results.json` into the persistent configuration directory,
which the controller mounts at `/state`. Create a private `upgrade-options.json`
there with the following fields, replacing the example path, operation ID and
commit with your deployment's accepted values:

```json
{
  "sourceRevision": "REPLACE_WITH_ACCEPTED_40_CHARACTER_SYSTEM_COMMIT",
  "evidence": "/state/accepted-candidate-results.json",
  "stateDir": "/state",
  "persistentDir": "/mnt/bootstrapper-data/platform",
  "checkpointDir": "/state/gitlab-upgrades/REPLACE_WITH_UNIQUE_OPERATION_ID",
  "readyTimeoutSeconds": 900
}
```

Keep both input files at mode 0600. `sourceRevision` must be the exact accepted
revision in the evidence. `persistentDir` is the **host** path used by the
installation's volume bindings; `/state` and `checkpointDir` are controller paths.
Use a new checkpoint directory, with space for a full cold GitLab copy and reserve,
for each attempt. No API token is part of this options object.

From an independent host terminal, request the read-only plan:

```bash
sudo docker exec -w /system system_bootstrapper_1 \
  system-bootstrapper gitlab-maintenance plan /state/upgrade-options.json
```

Inspect the returned plan and `planSha256`. It binds the accepted evidence,
source, current container and configuration to the exact old and new images and
the checkpoint location. Resolve failed preconditions before continuing; do not
edit the evidence to make a plan pass. After authorization for that exact plan,
use its hash as the confirmation:

```bash
PLAN_SHA256=REPLACE_WITH_REVIEWED_PLAN_SHA256
sudo docker exec -w /system system_bootstrapper_1 \
  system-bootstrapper gitlab-maintenance promote /state/upgrade-options.json "$PLAN_SHA256"
```

Run this host command outside the GitLab CI job that will lose its server.
Retain the output, including `checkpointSha256`, privately. The checkpoint and
phase receipt are written beneath the configured `checkpointDir`; a shell or
network disconnection is not evidence that promotion succeeded or failed.

The production sequence serializes against configuration writes, Harvest/restore,
certificate-state changes and other deployments. The GitLab helper drains its HTTP
entry services before the final idle-job check, so native and external runners
cannot claim new work during checkpoint creation. If an in-flight job claim is
discovered, it restores the old HTTP service and stops before the database
shutdown/checkpoint. Otherwise, it quiesces writers, captures the final compatible
checkpoint, applies the accepted image selection, migrates and verifies B. Keep
service identity and public routing explicit. Do not enable a candidate's test
credentials or private test hostnames in Production.

After startup, verify the actual GitLab version and migration state,
authentication, repository and issue access, registry authentication and pulls,
fresh runner-manager contact, authenticated configuration Fetch, Wizard routing,
mounted storage and certificate renewal. Retain the private promotion receipt
with the accepted commit, exact image IDs/digests, checkpoint identity and check
outcomes.

#### Export B's matching recovery inputs

After GitLab migration and acceptance, run the committed recovery exporter from
the same clean accepted checkout:

```bash
sudo node apps/bootstrapper/dist/modules/host/recoveryExportEntry.js --checkout "$PWD" \
  --persistence-env /etc/system-bootstrapper/persistence.env \
  --release /root/system-successor/release.json \
  --evidence /root/system-successor/candidate-results.json \
  --gitlab-url https://gitlab.example.com \
  --token-file /root/system-successor/gitlab-api-token \
  --output /root/system-successor/recovery-export.json
```

The exporter verifies the accepted CI/source evidence and running controller and
GitLab identities, writes a checksummed controller archive and updates the declared
source, aliases and public service-image selectors. It preserves previous manifest
history, versioned controller aliases and existing Wizard recovery inputs rather
than pruning them. The local controller alias is restored from its verified image
archive on the next host; no old Docker login is required to boot the registry.

Retain the export receipt and independently record its manifest checksum. Preserve
the accepted System Git objects and pinned Wizard sources outside the GitLab
service as well, especially when its optional public mirror is unavailable. Verify
the new manifest before relying on it:

```bash
sudo env PERSISTENCE_ENV_FILE=/etc/system-bootstrapper/persistence.env \
  system-bootstrapper host-bootstrap recover-volume --checkout "$PWD" --verify
```

This check validates inputs without restarting services. The next
replacement host must select B's controller and GitLab images, rather than an old
manifest describing A. Keep the pre-upgrade checkpoint until B and its matching
recovery inputs have been accepted. Only then is B ready to host the next reviewed
evolution.

### 5.6 Failure, recovery and the autonomy boundary

If migration or acceptance fails, inspect the committed helper's recorded phase:

```bash
sudo docker exec -w /system system_bootstrapper_1 \
  system-bootstrapper gitlab-maintenance status /state/upgrade-options.json
```

Before the helper records an accepted checkpoint hash, its `abort` action accepts
the reviewed plan hash and can recover a confirmed pre-migration failure. A
`checkpoint.json` file alone does not establish acceptance: its verification may
have failed before that hash was recorded. After checkpoint acceptance, use
`rollback` with the recorded hash to restore the compatible old state. Do not
choose between these actions from a disconnected terminal's exit code; inspect
the durable receipt and ensure no original operation is still running.

```bash
# Only for a confirmed failure before checkpoint acceptance:
sudo docker exec -w /system system_bootstrapper_1 \
  system-bootstrapper gitlab-maintenance abort /state/upgrade-options.json "$PLAN_SHA256"

# For a confirmed completed-checkpoint recovery:
CHECKPOINT_SHA256=REPLACE_WITH_VERIFIED_CHECKPOINT_SHA256
sudo docker exec -w /system system_bootstrapper_1 \
  system-bootstrapper gitlab-maintenance rollback /state/upgrade-options.json "$CHECKPOINT_SHA256"
```

Use only the action appropriate to the recorded phase; the commands are
alternatives, not a sequence to run unconditionally. Keep interrupted-operation
leases and incomplete-restore markers for the helper to reconcile. Do not delete
one manually to bypass a refusal.

If the controller restarted with an unfinished storage or upgrade lease and no
incomplete-restore marker, it waits in maintenance before starting writers. `docker exec` remains available
for the native status, abort or rollback commands above. It does not leave this
state automatically when recovery removes the lease. Only after the selected
recovery succeeds and its barriers are released, resume controller startup:

```bash
sudo docker restart system_bootstrapper_1
```

If GitLab is restored to the old image while an accepted controller remains
staged, develop any correction through a new merge request and its required
checks. Use the documented [staged-controller replacement](BOOTSTRAPPER.md#replacing-an-accepted-controller-before-gitlab-migration)
with the previous completed controller checkpoint and a new operation directory.
The tool authenticates the prior candidate separately while keeping the new
candidate's current-default-branch gates strict. Do not edit saved selectors or
the old recovery manifest to make the replacement pass.

If the target GitLab has started, stop its writers and preserve the failure receipt. Do not simply start the old
GitLab image on a database already migrated by B. Recovery requires the compatible
pre-upgrade state, configuration/secrets and exact old images through the
committed recovery procedure. Keep the failed
candidate data separate until diagnosis is complete; do not overwrite the only
usable checkpoint. See [Harvest/Seed recovery](RECOVERY_CONTRACT.md) for the cold
snapshot contract and incomplete-restore guard.

The platform automates the declared, tested sequence. It does not grant an agent
permission to invent new infrastructure changes, bypass review or weaken merge
gates. In this chapter, autonomous execution means carrying out the authorized
version transition and its verification using repository-owned tools. Choosing
arbitrary improvements and recursively promoting them without acceptance remains
a separate capability that must not be inferred from a successful patch upgrade.
