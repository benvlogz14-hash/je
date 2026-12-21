# Campaign HQ on a computer at home or in the office (Cloudflare Tunnel)

This runs Campaign HQ on a Windows PC you already have, and Cloudflare Tunnel gives it a secure https address that
ActBlue, Meta, Google and the team can reach, without opening anything on your router. It costs nothing beyond the
electricity and a domain, but the PC must stay on and awake all the time: when it sleeps, the team cannot sign in,
gifts and messages wait, and the automations stop. For a real campaign, hosting (deploy/FLY.md) is safer.

**What it costs:** $0 a month for the tunnel (Cloudflare's free plan). A domain is about $10 to $15 a year if the
campaign does not already have one.

**Before you start:** a domain, a free Cloudflare account, and the Windows download of Campaign HQ (from the GitHub
repository: Actions, the newest "Campaign HQ" run, the artifact named `campaign-hq-windows-x86_64`).

## Steps

1. **Put Campaign HQ in a folder that stays put,** for example `C:\Campaign HQ`: unzip the download there. The folder
   has `campaign-hq.exe` and `Start Campaign HQ.bat`.
2. **Start it once:** double-click `Start Campaign HQ.bat`. A black window opens (leave it open: closing it stops
   Campaign HQ) and the browser opens Campaign HQ. Create the owner account: the setup code it asks for is in the
   black window, on the line that says "Setup code". The data is kept in the `data` folder
   beside it.
3. **Add the domain to Cloudflare** (skip if it is already there): Cloudflare dashboard, Add a domain, the Free plan,
   then change the domain's nameservers where you bought it to the two Cloudflare shows. It can take a few hours.
4. **Make the tunnel:** Cloudflare dashboard, Zero Trust, Networks, Tunnels, **Create a tunnel**, pick Cloudflared,
   name it `campaign-hq`.
5. **Install the connector on this PC:** pick Windows, download and run the installer it links to, then open
   Command Prompt as administrator and paste the `cloudflared.exe service install ...` line Cloudflare shows. The
   tunnel then starts with Windows by itself.
6. **Give it an address:** in the tunnel's Public hostname step: subdomain `hq`, your domain, type `HTTP`, URL
   `localhost:4300`. Save.
7. **Tell Campaign HQ its address:** in the Campaign HQ folder make a text file called `public-address.txt` holding
   one line, your address, for example `https://hq.janedoeforsenate.org`. Close the black window and double-click
   `Start Campaign HQ.bat` again.
8. **Keep the PC awake:** Windows Settings, System, Power, set Sleep to Never when plugged in. Turn off automatic
   restarts for updates during campaign hours (Windows Update, Advanced options, Active hours).
9. **Start Campaign HQ with Windows:** press Windows+R, type `shell:startup`, Enter, and put a shortcut to
   `Start Campaign HQ.bat` in the folder that opens.
10. **Back up every week:** an owner opens Settings, Data and clicks **Download a backup**. Also copy the whole `data`
    folder to a USB drive or a private cloud folder now and then, with Campaign HQ stopped: it holds the secret key
    that unlocks the saved passwords. Keep both private: they hold donor names and addresses.

## If something goes wrong

- The address does not open: check the PC is on, the black window is open, and the tunnel shows "Healthy" in Zero
  Trust, Networks, Tunnels.
- "Could not listen on port 4300": Campaign HQ is already running (look for another black window), or another
  program uses that port.
- Moving to hosting later: download a backup, then follow deploy/FLY.md. Ask Claude to move the data across.
