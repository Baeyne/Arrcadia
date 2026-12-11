# Arrcadia

A home media dashboard with a small, authenticated backend for storing service
credentials. The library, request, and download panels still use sample data;
the Connections page can save encrypted credentials and test service access.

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
5. On first visit, create an Arrcadia admin password of at least 14 characters.
   Then open **Settings → Connections**, enter each service's URL and
   credentials, save, and use **Test**.

Service URLs must be reachable **from the Arrcadia container**. For services
running in a different Docker network, use a reachable server/LAN address or
connect the container to the relevant Docker network. Avoid placing API keys
in service URLs.

qBittorrent uses its Web UI username and password rather than an API key.
Crafty uses an API token; the other services use API keys.

See TrueNAS's [Installing Custom Apps](https://apps.truenas.com/managing-apps/installing-custom-apps/)
guide for the Custom App YAML screen and host-path storage configuration.

## Security model

- The single admin password is stored as a salted scrypt hash. Login is
  rate-limited; sessions use an HttpOnly, Secure, SameSite=Strict cookie and
  expire after eight hours.
- Service credentials are encrypted with AES-256-GCM before being written to
  the app data directory. The encryption key is mounted from a separate
  read-only host file and is never returned to the browser.
- The backend only serves the dashboard's three static files. It does not
  return stored secrets to the browser, and redirects are not followed when
  testing service connections.
- Restrict TrueNAS administrative access and the dataset ACLs. Encryption at
  rest does not protect a compromised server or someone who can read both the
  app data and master key.

## Other Docker hosts

For regular Docker Compose hosts, generate a private `.env` key with
`.\setup.ps1` on Windows or `openssl rand -hex 32` on Linux, then run
`docker compose up -d --build`. The Compose file binds port 8787 to localhost.
Keep `.env` private and use an HTTPS reverse proxy or Tailscale Serve.

## Current limits

Connection tests are implemented for the six configured services. The other
dashboard views and Fix/delete/request actions are still previews and do not
yet control the services.
