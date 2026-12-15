# Cloud server on a Hostinger VPS (Railway kept as the backup)

Prepared 14 Dec 2026. The VPS runs the same cloud server as Railway, from `compose.yaml` in this
folder: MySQL, the API (`GH_ROLE=cloud`, built from `controller/Dockerfile`, which also builds the
web app) and Caddy, which gets the HTTPS certificate by itself.

```
                    every minute, the same data to both
   Raspberry Pi  ───────────────────────────────────────►  Hostinger VPS   (main)
   (greenhouse)  ───────────────────────────────────────►  Railway         (backup)

   Phone / browser:  tries the Pi first, then Hostinger, then Railway
```

* The Pi stays the only place that controls anything. The cloud servers are copies for viewing
  away from the greenhouse network (controls stay greyed out there while `remote_commands` is false).
* Each server keeps its own place in the upload, so Hostinger gets the **whole history** on its
  first connection, and Railway carries on where it was. If Hostinger is down, Railway still gets
  every reading, and the app opens Railway instead.
* Only a **VPS** can run this. Hostinger's web hosting and cloud hosting plans cannot run the
  Python server or MySQL as needed here.

## 1. Which plan

Hostinger Philippines' VPS page (copy retrieved 13 Dec 2026). The page shows only the 24-month
term, paid in advance, and says prices are **without VAT**. Check the total at checkout.

| Plan | vCPU | RAM | Disk (NVMe) | Bandwidth | Price on a 24-month term | Renews at |
|---|---|---|---|---|---|---|
| **KVM 1** (enough) | 1 | 4 GB | 50 GB | 4 TB | ₱409 a month (₱9,816 for 24 months) | ₱679 a month |
| KVM 2 | 2 | 8 GB | 100 GB | 8 TB | ₱529 a month (₱12,696 for 24 months) | ₱819 a month |

**KVM 1 is enough:** MySQL and the API together use about 0.5 GB of memory on Railway. Every plan
also lists a free domain for the first year, free weekly backups and a 30-day money-back guarantee.
The purchase is not yet in the budget workbook: record it there when it is bought.

## 2. Buy and set up the server (about 15 minutes)

1. Buy **KVM 1**. When it asks for the server setup:
   * **Location: Malaysia**, the nearest to the Philippines. Singapore is not on Hostinger's VPS list.
   * **Operating system: plain Ubuntu 24.04 LTS.** Do not choose the "Docker and Traefik"
     template: Traefik takes ports 80 and 443, which Caddy needs.
   * **Root password:** make a long one and keep it in a password manager. Never put it in a
     document, a chat, a commit or a photo.
2. In hPanel → **VPS** → your server → **Overview**, note the **IP address** and the
   **hostname** (it looks like `srv123456.hstgr.cloud`).
3. **Firewall** (hPanel → VPS → **Security → Firewall**): create a group named `greenhouse` and add
   three **Accept** rules from anywhere: **SSH (22)**, **HTTP (80)**, **HTTPS (443)**. Apply it.
   Hostinger's firewall blocks everything that has no rule, before it reaches the server.
   MySQL (3306) is never opened.

## 3. Choose the address

HTTPS needs a name, not just the IP address. Pick one:

**A. A domain (recommended).** Use the free domain that comes with the plan, or one the team owns.
In hPanel → **Domains** → the domain → **DNS / Nameservers**, add a record:

| Type | Name | Points to | TTL |
|---|---|---|---|
| A | `greenhouse` | the VPS IP address | default |

The address is then `greenhouse.<your domain>`. Check from the laptop (PowerShell) that it gives
the VPS IP address before going on (a new record can take up to an hour):

```
nslookup greenhouse.<your domain>
```

**B. Hostinger's server name** (`srv123456.hstgr.cloud`). It already points at the server, so
nothing has to be added. If Caddy cannot get a certificate for it (step 5), use A.

Whatever you choose is called `<address>` below.

## 4. Install Docker and the repository

From the laptop, in PowerShell (it asks for the root password; nothing shows while typing):

```
ssh root@<VPS IP address>
```

Then on the VPS:

```
apt update && apt -y upgrade
curl -fsSL https://get.docker.com | sh
docker compose version
```

`docker compose version` must print a version (2.x or later).

**Get the repository.** If the GitHub repository is **public**:

```
git clone https://github.com/jpcyoyoyo/404-capstone-system.git /opt/greenhouse
```

If it is **private**, give the VPS a read-only key for it:

```
ssh-keygen -t ed25519 -f ~/.ssh/greenhouse_deploy -N ""
cat ~/.ssh/greenhouse_deploy.pub
```

On GitHub: the repository → **Settings → Deploy keys → Add deploy key**. Title `hostinger`, paste
the line that `cat` printed, and leave **Allow write access** off. Then on the VPS:

```
GIT_SSH_COMMAND="ssh -i ~/.ssh/greenhouse_deploy -o StrictHostKeyChecking=accept-new" \
  git clone git@github.com:jpcyoyoyo/404-capstone-system.git /opt/greenhouse
git -C /opt/greenhouse config core.sshCommand "ssh -i ~/.ssh/greenhouse_deploy"
```

## 5. Settings and start

```
cd /opt/greenhouse/deploy/cloud
cp cloud.env.example cloud.env
chmod 600 cloud.env
openssl rand -hex 24      # run twice: one for MYSQL_ROOT_PASSWORD, one for MYSQL_PASSWORD
openssl rand -hex 32      # GH_SYNC_TOKEN for this server
nano cloud.env
```

Fill in `cloud.env` (you type the secrets; they never go in a chat, document or photo):

| Line | Value |
|---|---|
| `GH_DOMAIN` | `<address>` without `https://` |
| `MYSQL_ROOT_PASSWORD` | the first `openssl rand -hex 24` |
| `MYSQL_PASSWORD` and the password inside `GH_DATABASE_URL` | the second one, the same in both places |
| `GH_JWT_SECRET` | **the same as the Pi's and Railway's**. On the Pi: `sudo grep '^GH_JWT_SECRET=' /etc/greenhouse/greenhouse.env`. The same accounts and sign-ins then work on the Pi, Hostinger and Railway |
| `GH_SYNC_TOKEN` | the `openssl rand -hex 32` value. Keep the terminal open for step 6 |
| `GH_VAPID_PRIVATE_KEY` | the **same key as on Railway** (Railway → API service → Variables), or remove the line and make a new key on the server later (step 7, *Notifications*) |

Save (Ctrl+O, Enter, Ctrl+X), then start it:

```
docker compose up -d --build
docker compose ps
docker compose logs caddy --tail 30
```

The first build takes several minutes: it builds the web app and the Python server. When it
finishes, `ps` shows `mysql` healthy and `api` and `caddy` running, and Caddy's log has a line
saying the certificate was obtained for `<address>`.

**Check** from the laptop:

```
curl.exe https://<address>/health
```

Pass when it answers `"ok": true` and `"role": "cloud"`.

## 6. Point the Pi at Hostinger and keep Railway as the backup

Do this after the commit with this guide is on the Pi (`git pull`, `sudo bash ./deploy/pi-setup.sh`):

```
sudo ghctl cloud status                      # Railway is the main server today
sudo ghctl cloud keep-as-backup              # Railway moves to the backup place (token kept)
sudo ghctl cloud setup https://<address>     # asks for Hostinger's GH_SYNC_TOKEN
sudo ghctl cloud status
```

`setup` tests the address and the token before saving. Pass when `status` shows:

* **cloud server: connected**, address `https://<address>`, with the rows of the last upload
  growing while the whole history goes up (several minutes the first time);
* **backup server: connected**, the Railway address.

Then open `https://<address>` in a browser, sign in with a Pi account, and check that the header
says **Remote** and the readings match the Pi's.

**If Railway no longer runs** (its free trial ended on 14 Dec 2026, the day this server was set
up: `cloud status` showed `server returned 404`), skip `keep-as-backup` and run only
`setup https://<address>`. The old upload marks go to Railway's place and the new server still gets
the whole history; `cloud status` then shows **backup server: none**. Before the fix of 14 Dec
2026, both `keep-as-backup` and `setup` stopped here with MySQL error 1406 *Data too long for
column 'key'* (Railway's address was too long for an upload mark); pull that fix first.

## 7. Phones

* **App address:** App Settings → **Connection** → cloud address `https://<address>` (the built-in
  address since 14 Dec 2026, so a new APK needs nothing typed). A backup server is tried only if
  `BACKUP_CLOUD_URL` is set (empty since Railway's trial ended).
* **Notifications: the key (once, on the VPS).** Skip this if `cloud.env` already has Railway's key.
  The key is made on the server and written straight into `cloud.env`, so it never shows on the
  screen:

  ```
  cd /opt/greenhouse/deploy/cloud
  grep -c '^GH_VAPID_PRIVATE_KEY=.\{40,\}' cloud.env       # 1 = a key is already set: stop here
  sed -i '/^GH_VAPID_PRIVATE_KEY=/d' cloud.env              # remove an empty or placeholder line
  docker compose exec -T api greenhouse push keys | grep '^GH_VAPID_PRIVATE_KEY=' >> cloud.env
  grep -c '^GH_VAPID_PRIVATE_KEY=.\{40,\}' cloud.env       # must print 1
  docker compose up -d --force-recreate api
  docker compose logs api --tail 30 | grep -i push          # "push notifications on (public key …)"
  ```

  The contact the push services see is `https://<address>` (from `GH_DOMAIN`). Keep this key for
  good: every phone's subscription is tied to it, and a new key means every phone turns
  notifications on again. It is a secret, like the rest of `cloud.env`.
* **Notifications: each phone.** Notifications belong to the address they were turned on at.
  Open `https://<address>` in Chrome (Android) or Safari (iPhone/iPad, iOS 16.4 or later), install
  it (Android: menu → **Install app**; iPhone: Share → **Add to Home Screen**), open it from the
  home screen, sign in, then **App Settings → Notifications**: turn on **Notifications on this
  device**, allow when asked, choose **All alerts** or **Urgent only**, and tap **Send a test**.
  The Android APK and the Pi's own http address cannot receive them (App Settings says so). If a
  phone had them on at the Railway address, that subscription is simply gone with Railway.

## 8. Keeping it running

* **Update** after each push (Railway updates by itself):

  ```
  cd /opt/greenhouse && git pull && cd deploy/cloud && docker compose up -d --build
  ```

* **Security updates:** `apt update && apt -y upgrade` once a month (Ubuntu also installs security
  fixes by itself). After a kernel update, `reboot`: the containers start again on their own.
* **Backups:** Hostinger keeps weekly backups. Every row also stays on the Pi. If the server's
  database is ever lost or emptied, `sudo ghctl cloud resend` on the Pi sends it the whole history
  again (`--backup` for Railway). The server keeps no duplicates.
* **Disk:** `df -h /` now and then. Old images can be cleared with `docker image prune -f`.

## 9. When something goes wrong

| Symptom | Likely cause | What to do |
|---|---|---|
| `ssh` times out | Firewall group has no SSH rule, or it is not applied | Step 2.3; changes apply within about two minutes |
| Caddy's log: could not get a certificate | The name does not point at the VPS yet, ports 80/443 are not open, or (option B) the hostname could not be certified | `nslookup <address>` must give the VPS IP; check the firewall rules; else use option A |
| `/health` works, `cloud setup` says the token is refused | `GH_SYNC_TOKEN` in `cloud.env` differs from what was typed on the Pi | Run `sudo ghctl cloud setup https://<address>` again with the token from `cloud.env` |
| Sign-in on Hostinger fails with a Pi account | `GH_JWT_SECRET` differs from the Pi's, or the first upload has not reached the accounts yet | Copy the secret again, `docker compose up -d`; wait for `cloud status` to show an upload |
| `cloud status`: backup server NOT REACHABLE | Railway stopped (credit, or the service was deleted) | No alert is raised for the backup. Restart it on Railway, or `sudo ghctl cloud remove-backup` |
| The same alert arrives twice on a phone | Notifications are on at both addresses | Turn them off at the Railway address (step 7) |
| `docker compose up` stops with *no space left on device* | Old images fill the disk | `docker image prune -f`, then try again |

## 10. After it works

Tell Claude the address. Claude then changes the app's built-in cloud address (`DEFAULT_CLOUD_URL`
in `app/src/contexts/ConnectionContext.tsx`) to it, so a new APK uses Hostinger without
typing. **Done 14 Dec 2026:** `https://smartgreenhouse-tomasoppus.tech`; an app that had saved the
Railway address moves to it by itself (`RETIRED_CLOUD_URLS` in `cloudAddress.ts`), and
`BACKUP_CLOUD_URL` is empty because Railway's trial ended. Railway stays as `BACKUP_CLOUD_URL` in `app/src/contexts/cloudAddress.ts` while it runs. It
keeps costing about US$5–7 a month (RAILWAY.md). To drop it later: `sudo ghctl cloud remove-backup`
on the Pi, delete the services on Railway, and set `BACKUP_CLOUD_URL` to `''`.
