# Campaign HQ on Fly.io (recommended)

Fly.io runs Campaign HQ for you on a small always-on computer, with a secure https address and a disk for the data.
You do this once, on your own computer, in about 30 minutes. Claude can do it with you step by step.

**What it costs:** about $4 to $6 a month (a small machine with 512 MB of memory, about $3; a 1 GB disk, about
$0.15; daily snapshots of that disk, a few cents). Fly bills by the hour to a card. Prices change: check
fly.io/docs/about/pricing before you start.

**Before you start:** a card for Fly, the campaign's password manager (for one secret key), and a copy of this
repository on your computer (download it from GitHub as a zip, or clone it). Use a fresh copy: a folder you have
built in before has a large `target` folder that would be uploaded for nothing.

## Steps

1. **Install Fly's tool.** On Windows open PowerShell and paste `iwr https://fly.io/install.ps1 -useb | iex`
   (on a Mac, in Terminal: `curl -L https://fly.io/install.sh | sh`). Close and reopen the window afterwards.
2. **Make a Fly account:** `fly auth signup` (or `fly auth login` if you have one). Add a card under Billing.
3. **Open the campaign-hq folder** in that window: `cd` to the folder that has `Cargo.toml` in it.
4. **Copy the settings file:** copy `deploy/fly.toml.example` to `fly.toml` in this folder. Open it and change the
   app name (for example `jane-doe-hq`) in the two places marked CHANGE, and the region if you like.
5. **Make the app:** `fly apps create jane-doe-hq` (your name from step 4).
6. **Make the disk:** `fly volumes create hq_data --size 1 --region iad` (your region from step 4). Say yes if it
   warns that one disk means one machine: that is what we want.
7. **Make the secret key** that locks the saved ActBlue, Meta, Google and Claude passwords, and keep a copy:
   - In PowerShell:
     `$b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); [Convert]::ToBase64String($b)`
     (on a Mac: `openssl rand -base64 32`).
   - Save the 44 characters it prints in the password manager as "Campaign HQ secret key".
   - Give it to Fly: `fly secrets set HQ_SECRET_KEY=<the 44 characters>`.
   - Do this before the first start. Changing it later makes the saved passwords unreadable (you would enter them
     again on Settings, Connections).
8. **Start it:** `fly deploy`. The first time takes 10 to 20 minutes while Fly builds the program. When it finishes
   it prints your address.
9. **Make the owner account straight away:** run `fly logs` and find the line that says "Open ... to create the
   first account. Setup code: ...". Open that address (it already carries the code) and create the first account.
   Nobody can do it without that code, but do it right after step 8 anyway.
10. **Check it is a single machine:** `fly scale count 1` (it says nothing needs changing if it already is).

## Your own address (optional, recommended)

1. Pick an address on a domain the campaign owns, for example `hq.janedoeforsenate.org`.
2. Run `fly certs add hq.janedoeforsenate.org`. It prints the DNS record to add.
3. Add that record where the domain is managed (for example a CNAME from `hq` to `jane-doe-hq.fly.dev`).
4. Wait until `fly certs show hq.janedoeforsenate.org` says the certificate is issued (usually minutes).
5. In `fly.toml` change `HQ_PUBLIC_URL` to `https://hq.janedoeforsenate.org`, then run `fly deploy` again.
6. Open Settings, Connections in Campaign HQ: the ActBlue, Meta and Google cards show the new webhook and sign-in
   addresses. Update them in those services (each card says where).

## Backups

1. Fly takes a snapshot of the disk every day and keeps 14 (`fly volumes snapshots list` shows them).
2. Once a week, an owner opens Settings, Data and clicks **Download a backup**. Keep the file somewhere private: it
   holds donor names and addresses.
3. To go further, run Litestream as in `deploy/VPS.md` (step 9) to copy every change to object storage within seconds.

## Updating to a new version

1. Download the new version of the repository (or `git pull`).
2. In the campaign-hq folder run `fly deploy`. The data stays on the disk; Campaign HQ is back in about a minute.

## If something goes wrong

- `fly logs` shows what Campaign HQ is saying. `fly status` shows whether it is running.
- "Could not listen on port": `internal_port` in `fly.toml` must be 4300.
- Webhooks fail: `HQ_PUBLIC_URL` must be the exact address you open, starting with https://.
- Starting again from nothing: `fly apps destroy jane-doe-hq` removes the app and its disk. Download a backup first.
