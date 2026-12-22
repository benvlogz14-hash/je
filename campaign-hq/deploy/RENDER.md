# Campaign HQ on Render (no terminal)

Everything here is done in a web browser. About 30 minutes, most of it waiting.

**Cost:** about $7.25 a month (Starter $7, plus a 1 GB disk at $0.25). Check render.com/pricing first.

1. Sign up at **render.com** with the GitHub account that owns the repository, and add a card.
2. Press **New**, then **Blueprint**, and pick the `je` repository. Choose the branch that has `render.yaml` in it.
3. Render lists one service called `campaign-hq` with a disk. Press **Apply** (or **Deploy Blueprint**).
4. Wait for **Live**. The first build takes 10 to 25 minutes.
5. Straight away, open the service, then **Logs**, and find the line with **Setup code**. Open the address in that line
   and make the owner account. Nobody can do it without the code.
6. Open **Environment**, show `HQ_SECRET_KEY`, and save it in a password manager. Without it a backup cannot read the
   saved keys.
7. In Campaign HQ, fill in the campaign basics, then Settings, Connections, **Start here**.

**Updating:** open the service and press **Manual Deploy**, then **Deploy latest commit**. The data stays on the disk.

**Your own address:** service, **Settings**, **Custom Domains**. Then add an environment variable `HQ_PUBLIC_URL` with
that address (starting with https://) so ActBlue, Google and Meta are given the right one.

**Backups:** once a week, Settings, Data, **Download a backup**. Keep it private: it holds donor names.

Not tried from the build session: no Render account was available. The container itself is the same one as for Fly.io.
