# Arrcadia

A home media dashboard with an authenticated backend for encrypted service
credentials and live data from Sonarr, Radarr, Seerr, SABnzbd, and
qBittorrent, plus MainStorage capacity from TrueNAS.

## TrueNAS SCALE 25.04.2.6 Custom App

TrueNAS Custom App YAML deploys an image; it does not build this workspace's
Dockerfile on the NAS. Build and publish the image first, then deploy it with
[`truenas/custom-app.yaml`](./truenas/custom-app.yaml).

### Build the image locally on TrueNAS

TrueNAS Custom App YAML deploys an image; it does not build this workspace's
Dockerfile. Keep the source on your NAS and build there with TrueNAS's existing
container engine. Do not publish the source or image to a registry.

Copy `Dockerfile`, `server.js`, `index.html`, `app.js`, and `styles.css` into
`/mnt/MainStorage/ShareDrive/Arrcadia/build`, then run this in the TrueNAS Shell:

```sh
docker build -t arrcadia:local /mnt/MainStorage/ShareDrive/Arrcadia/build
```

For later updates, copy the changed application files into the build directory,
rebuild `arrcadia:local`, then restart or upgrade the Custom App so it recreates
the container from the new image. The data and master-key mounts remain intact.
The dashboard version appears at the bottom of the sidebar. For each pushed
release, increment the `v` query parameter on both frontend assets in
`index.html`; the JavaScript uses its own URL to display the version and the
versioned URLs prevent browsers from reusing stale cached assets.
The Downloads screen polls SABnzbd and qBittorrent every two seconds while it is
open, and pauses polling when the screen is closed or the browser tab is hidden.

### Prepare TrueNAS storage

Create `/mnt/MainStorage/ShareDrive/Arrcadia/data` and a `master_key` file in
`/mnt/MainStorage/ShareDrive/Arrcadia`. From the TrueNAS Shell, for example:

```sh
mkdir -p /mnt/MainStorage/ShareDrive/Arrcadia/data
umask 077
openssl rand -hex 32 > /mnt/MainStorage/ShareDrive/Arrcadia/master_key
```

Run the key-generation command yourself; the key is 32 random bytes encoded as
64 hex characters. Back up `data` and `master_key` together; losing the key
makes saved credentials unrecoverable.

The image runs as UID/GID `1000:1000`. Use the TrueNAS dataset ACL editor to
grant UID 1000 read/write access to the `data` directory and read access to
`master_key` (including directory traversal). The key is mounted read-only.

### Install the Custom App

1. In TrueNAS, go to **Apps → Discover Apps → Custom App → Install via YAML**.
2. Ensure the `arrcadia:local` image has been built and the storage paths above
   exist, then paste [`truenas/custom-app.yaml`](./truenas/custom-app.yaml)
   into **Custom Config**.
3. Install the app. It listens on host TCP port `30090`.
4. Configure Tailscale Serve on a Tailscale node that can reach the TrueNAS
   host. Point Serve at `http://<TRUENAS_LAN_IP>:30090`; for example:

   ```sh
   tailscale serve --bg http://192.168.1.20:30090
   ```

   Open the HTTPS URL shown by `tailscale serve status`. Do not port-forward
   30090 to the internet. Use the Tailscale HTTPS URL rather than plain HTTP so
   the secure login cookie works. The container listens on 8787 internally;
   TrueNAS exposes it on host port 30090.
5. On first visit, create the Admin username and a password of at least 14
   characters. Then open **Settings → Connections**, enter each service's URL
   and credentials, save, and use **Test**. Set Sonarr/Radarr Moderator limits
   in **Settings → Library defaults**. Admins can add dashboard accounts in
   **Settings → Users & access**.

Existing single-password installs are migrated on first sign-in: use the
username `admin` and your existing password. No account data or service
connections need to be reset.

Service URLs must be reachable **from the Arrcadia container**. For services
running in a different Docker network, use a reachable server/LAN address or
connect the container to the relevant Docker network. Avoid placing API keys
in service URLs.

qBittorrent uses its Web UI username and password rather than an API key. To
update one saved credential, enter only the changed value and leave the other
field blank.
For TrueNAS, enter the server URL, username, and a read-only API key with the
`POOL_READ` role. Arrcadia connects to TrueNAS's `/api/current` WebSocket API
and queries pool-level `allocated` and `free` values for `MainStorage` only.
The API key is encrypted at rest with the other service credentials.

See TrueNAS's [Installing Custom Apps](https://apps.truenas.com/managing-apps/installing-custom-apps/)
guide for the Custom App YAML screen and host-path storage configuration.

## Security model

- User passwords are stored as salted scrypt hashes. Login is rate-limited;
  sessions use an HttpOnly, Secure, SameSite=Strict cookie and expire after
  eight hours. Admins manage accounts and roles in **Settings → Users & access**.
- Admins have full access, including service connections and requester names;
  only Admins can remove Seerr requests. Moderators can approve or decline
  pending Seerr requests and add or remove media in Sonarr/Radarr. Admins set
  the Root Folder and Quality Profile
  defaults that constrain Moderator additions; Moderators cannot add media
  until those defaults are configured. Viewers have read-only dashboard access.
  Requester identities and service connection details are not sent to
  Moderator or Viewer sessions.
- Removing a Radarr movie permanently deletes its files and removes the movie
  from Radarr. Sonarr file management lets Admins and Moderators delete files
  for a whole series, a season, or an episode while keeping the series
  monitored. The season-and-episode list shows air dates and media-file
  details; users can separately ask Sonarr to search again at each scope.
  Arrcadia asks for confirmation before deleting files.
- Service credentials are encrypted with AES-256-GCM before being written to
  the app data directory. The encryption key is mounted from a separate
  read-only host file and is never returned to the browser.
- The backend fetches service data and returns normalized dashboard records;
  stored credentials are never returned to the browser. Redirects are not
  followed for service-data requests or connection tests.
- Restrict TrueNAS administrative access and the dataset ACLs. Encryption at
  rest does not protect a compromised server or someone who can read both the
  app data and master key.

## Other Docker hosts

For regular Docker Compose hosts, generate a private `.env` key with
`.\setup.ps1` on Windows or `openssl rand -hex 32` on Linux, then run
`docker compose up -d --build`. The Compose file binds port 8787 to localhost.
Keep `.env` private and use an HTTPS reverse proxy or Tailscale Serve.

## Live data and current limits

The dashboard fetches library items from Sonarr and Radarr, requests from Seerr,
download queues and completion data from SABnzbd and qBittorrent, MainStorage
capacity from TrueNAS, and availability from all six configured services. Data
refreshes at sign-in, every minute while the page is open, or when you use
**Refresh**. A failed service is reported separately so other connected
services can still display their data.
The Calendar view loads Sonarr episodes for the displayed month and refreshes
when you change months or choose **Refresh**.

The dashboard does not control download clients. Seerr request and Sonarr/Radarr
library actions are available only to Admins and Moderators.
