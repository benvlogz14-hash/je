# Campaign HQ on your own small server (the fallback)

Use this if Fly.io does not suit you. You rent a small Linux server, and Campaign HQ runs on it as a service with
Caddy in front for the https address and Litestream copying the database to object storage. It takes about an hour
the first time. Claude can do it with you over SSH.

**What it costs:** about $4 to $7 a month for the server (Hetzner Cloud's smallest shared plan, or a $6 DigitalOcean
Droplet with 1 GB of memory), plus a domain the campaign already owns. The backup storage is free at this size on
Cloudflare R2 (the first 10 GB a month) and costs cents on Backblaze B2. Prices change: check the providers' pricing
pages before you start.

**Before you start:** a domain where you can add a DNS record, the campaign's password manager, and the Linux
download of Campaign HQ (from the GitHub repository: Actions, the newest "Campaign HQ" run, the artifact named
`campaign-hq-linux-x86_64`). Unzip it on your computer: inside is the program `campaign-hq`.

## Steps

1. **Rent the server.** Hetzner Cloud or DigitalOcean: Ubuntu 24.04, the smallest shared plan with 1 to 2 GB of
   memory, in the region nearest the campaign. Add your SSH key when it asks (it explains how). Note its IP address.
2. **Point your address at it.** Where the domain is managed, add an `A` record: name `hq`, value the server's IP
   address. Your address is then `https://hq.<your domain>`.
3. **Copy the files over.** On your computer, open PowerShell (or Terminal on a Mac) in the campaign-hq folder and run
   (with your server's IP address):
   `scp -r campaign-hq deploy/vps root@203.0.113.10:/root/`
   (put the unzipped `campaign-hq` program in the campaign-hq folder first, or give its full path).
4. **Sign in to the server:** `ssh root@203.0.113.10`. Everything below runs there.
5. **Install the program and make its own user and data folder:**
   ```
   install -m 0755 /root/campaign-hq /usr/local/bin/campaign-hq
   useradd --system --home-dir /var/lib/campaign-hq --create-home --shell /usr/sbin/nologin campaignhq
   chmod 700 /var/lib/campaign-hq
   ```
6. **Write the settings:**
   - Make the secret key: `openssl rand -base64 32`. Save the 44 characters in the password manager as
     "Campaign HQ secret key".
   - `install -m 600 /root/vps/campaign-hq.env.example /etc/campaign-hq.env`, then `nano /etc/campaign-hq.env`: set
     `HQ_PUBLIC_URL` to your address (for example `https://hq.janedoeforsenate.org`) and paste the key after
     `HQ_SECRET_KEY=`. Save with Ctrl+O, Enter, Ctrl+X.
7. **Start Campaign HQ as a service:**
   ```
   cp /root/vps/campaign-hq.service /etc/systemd/system/
   systemctl daemon-reload
   systemctl enable --now campaign-hq
   systemctl status campaign-hq
   ```
   It should say "active (running)". `journalctl -u campaign-hq -f` shows what it is saying (Ctrl+C to stop watching).
8. **Add the https address with Caddy:**
   ```
   apt update && apt install -y caddy
   cp /root/vps/Caddyfile /etc/caddy/Caddyfile
   nano /etc/caddy/Caddyfile        # change hq.example.org to your address
   systemctl reload caddy
   ufw allow OpenSSH && ufw allow 80 && ufw allow 443 && ufw --force enable
   ```
   Run `journalctl -u campaign-hq | grep "Setup code"` to see the setup code, open your address in a browser and
   **create the owner account straight away** with it. Nobody can create the owner without that code.
9. **Turn on backups with Litestream:**
   - Make a bucket (Cloudflare R2: R2, Create bucket, for example `campaign-hq-backup`; then Manage API tokens,
     Create token with Object Read and Write on that bucket. Note the access key id, the secret and your account id).
   - Download the newest Litestream `.deb` for amd64 from github.com/benbjohnson/litestream/releases onto the
     server (`wget <the link>`), then `dpkg -i litestream-*.deb`.
   - Install the settings and fill in the lines marked CHANGE:
     ```
     install -m 640 -g campaignhq /root/vps/litestream.yml /etc/litestream.yml
     nano /etc/litestream.yml
     ```
   - Run it as the same user as Campaign HQ, so both can use the database files:
     ```
     mkdir -p /etc/systemd/system/litestream.service.d
     printf '[Service]\nUser=campaignhq\nGroup=campaignhq\n' > /etc/systemd/system/litestream.service.d/user.conf
     systemctl daemon-reload
     systemctl enable --now litestream
     journalctl -u litestream -n 20
     ```
     Within a minute the bucket has a `campaign-hq.db` folder.
   - Litestream copies the database only. The secret key is in the password manager (step 6). Uploaded files live in
     `/var/lib/campaign-hq/files`; an owner can also download everything from Settings, Data, **Download a backup**
     once a week.
10. **Turn on the provider's own backups** if you like (Hetzner and DigitalOcean charge 20% of the server price for a
    weekly copy of the whole server).

## Updating to a new version

1. Download the new Linux artifact, unzip it, and copy it over: `scp campaign-hq root@203.0.113.10:/root/`.
2. On the server: `install -m 0755 /root/campaign-hq /usr/local/bin/campaign-hq && systemctl restart campaign-hq`.

## Bringing the data back from the backup

1. `systemctl stop campaign-hq litestream`
2. `mv /var/lib/campaign-hq/campaign-hq.db /root/old.db` (and the `-wal` and `-shm` files beside it, if any).
3. `sudo -u campaignhq litestream restore -config /etc/litestream.yml /var/lib/campaign-hq/campaign-hq.db`
4. `systemctl start litestream campaign-hq`. The same `HQ_SECRET_KEY` must be in `/etc/campaign-hq.env`.

## If something goes wrong

- `journalctl -u campaign-hq -n 50` shows its last messages; `systemctl restart campaign-hq` starts it again.
- The browser says the site cannot be reached: check the DNS record (step 2) and `systemctl status caddy`.
- Webhooks fail: `HQ_PUBLIC_URL` must be the exact address you open, starting with https://.
