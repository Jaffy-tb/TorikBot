# VPNs for TorikBot (Gluetun), step by step

## The easy way: Settings → VPN (Windscribe, no files)

1. **One-time:** make sure `docker-compose.yml` has `- ./vpn:/app/vpn` under `volumes:` (included since core rc.23), then run `docker compose up -d` once.
2. **One-time (optional, recommended):** `sudo ./vpn/install-auto-apply.sh`. It adds a small systemd watcher on the server, so the dashboard's **Apply now** button starts and stops VPN containers by itself. TorikBot never gets Docker access. Without it, run `./vpn/apply.sh` after changes.
3. In the dashboard open **Settings → VPN**. Paste your Windscribe **OpenVPN** username and password once (windscribe.com → Config Generators → OpenVPN → Get Credentials; they are not your normal sign-in). They stay on the server.
4. Pick a location (and city), press **Add VPN**, then **Apply now**. Each VPN is a folder `vpn/ws-<city>/` with a `vpn.env` that uses Gluetun's built-in Windscribe support, so nothing is downloaded.

Different cities give different IPs. The rest of this guide is for adding profile files by hand (any provider).

The server only lets a few accounts connect from one IP. A VPN gives a bot a different IP, so each VPN you add lets more bots connect.

**How it works:** every VPN runs in its own small Docker container called **Gluetun**. A bot that is set to use a VPN sends its Minecraft connection through that container, so the server sees the VPN's IP. You don't need to learn Gluetun: you drop in a profile file and run one script.

```
torikbot ──► gluetun-windscribe-nl ──► VPN (Netherlands IP) ──► Minecraft server
         ──► gluetun-windscribe-us ──► VPN (US IP)          ──► Minecraft server
         ──► (no VPN) ───────────────► your server's own IP ──► Minecraft server
```

You need one VPN profile per IP you want. Two profiles for the same city often share an IP, so pick different locations.

---

## 1. Get a VPN profile file

Any VPN that gives you a **WireGuard** (`.conf`) or **OpenVPN** (`.ovpn`) file works.

**Windscribe:**
1. Log in at windscribe.com and open **Config Generators** in your account. This may need a Pro plan.
2. Pick **WireGuard** (recommended, faster) or **OpenVPN**.
3. Choose a location and generate the config. Download the file.
4. For **OpenVPN** only: the generator also shows a **username and password**. These are special OpenVPN credentials, not your Windscribe login. Copy them, you'll need them in step 2.

Do this once for each location or IP you want.

## 2. Put each profile in its own folder

On your Ubuntu server, inside the TorikBot folder (the one with `docker-compose.yml`), make one folder per VPN under `vpn/`. The folder name becomes the VPN's name in the dashboard. Use lowercase letters, numbers and dashes, like `windscribe-nl`.

**WireGuard:**
```
vpn/windscribe-nl/wg0.conf        (any name ending in .conf)
```

**OpenVPN:**
```
vpn/windscribe-us/config.ovpn     (any name ending in .ovpn)
vpn/windscribe-us/vpn.env         (the login, two lines)
```
with `vpn.env` containing:
```
OPENVPN_USER=the-username-from-the-generator
OPENVPN_PASSWORD=the-password-from-the-generator
```

From your own computer, an easy way to copy files to the server is:
```bash
scp wg0.conf you@your-server:~/torikbot-split/vpn/windscribe-nl/
```
(make the folder first with `mkdir -p ~/torikbot-split/vpn/windscribe-nl` on the server)

Folders whose name starts with `_` are examples and are ignored.

## 3. Run the setup script and start everything

```bash
cd ~/torikbot-split          # wherever you unzipped TorikBot
chmod +x vpn/setup.sh        # only needed the first time
./vpn/apply.sh               # = ./vpn/setup.sh, then docker compose up -d --remove-orphans
```

The script lists the VPNs it found, writes `docker-compose.vpn.yml`, and adds one line to your `.env` so plain `docker compose` commands include the VPNs. **Run it again whenever you add, change or remove a VPN folder**, then run `docker compose up -d --remove-orphans` again.

Run `docker compose` from the TorikBot folder, the one with `docker-compose.yml`, not from inside `vpn/`. That's the only place where it reads `.env` and finds the VPN file. The script prints the exact command, including the `cd`, when it finishes.

**Server addresses:** Gluetun only accepts an IP address as the VPN server, but Windscribe and many other providers write a hostname into their profiles (like `Endpoint = xxx-000-wg.whiskergalaxy.com:443`). The script looks up the IP and gives Gluetun a corrected copy in `vpn/<name>/.resolved/`. The same copy also drops IPv6 addresses, which Gluetun rejects here (Windscribe adds one to `Address`). Your original file is never changed. Providers sometimes move a hostname to a new IP, so if a VPN that used to work stops connecting, run the script and `docker compose up -d` again.

## 4. Check the VPNs and pick one per bot

1. Open the dashboard and go to **Bots**.
2. Under **VPNs**, click **Check IPs**. Each working VPN shows its exit IP. They should all be different from each other and from your server's own IP.
3. On each bot, choose a VPN from the dropdown. It applies the next time that bot connects (stop it and start it again).
4. A bot card warns you when it shares an IP with other bots, so you can stay under the server's limit.

## Microsoft sign-in for new accounts

When a new Microsoft account connects for the first time, its bot card shows a link and a code. Open the link, enter the code, and sign in with that account. TorikBot remembers it after that. (Sign-in goes over your server's normal connection. Only the Minecraft connection uses the VPN.)

---

## Troubleshooting

| What you see | What to do |
| --- | --- |
| **"VPN … is not running"** | The container isn't up. Run `./vpn/setup.sh` and `docker compose up -d --remove-orphans`, then `docker ps` to check that `torikbot-vpn-<name>` is running. |
| **"…is starting or its proxy is off"** | Gluetun takes 10 to 30 seconds to connect. Wait, then click **Check IPs**. If it doesn't clear up, check the log (next row). |
| **"…could not reach …" or no IP** | The VPN itself isn't connecting. Run `docker logs torikbot-vpn-<name> --tail 50`. Common causes: an expired or revoked profile (generate a new one), or a wrong OpenVPN username or password in `vpn.env`. |
| **Log says `WIREGUARD_ENDPOINT_IP: ParseAddr(...)` or "MUST be an IP address"** | The profile has a hostname and Gluetun is still using the old setup. Run `./vpn/setup.sh` again, which writes the corrected copy, then `cd` to the TorikBot folder and run `docker compose up -d --remove-orphans`. |
| **Log says "interface address is IPv6 but IPv6 is not supported"** | Run `./vpn/setup.sh` again: its corrected copy drops IPv6 entries from `Address`, `AllowedIPs` and `DNS`. Then `cd` to the TorikBot folder and run `docker compose up -d --remove-orphans`. A profile with only IPv6 addresses is skipped, so generate an IPv4 one. |
| **The server kicks the bot for using a VPN** | Some servers block known VPN IPs. Try another location or another provider. |
| **The script says "Skipping vpn/…"** | Rename the folder to lowercase letters, numbers and dashes, and make sure it has a `.conf`, `.ovpn` or `vpn.env` inside. |

To remove a VPN, delete its folder and run the two commands from step 3. Bots that used it stop connecting until you pick another VPN or "None".

## Advanced: Gluetun's built-in providers

Gluetun also has built-in support for many providers, Windscribe included. With that you don't need a profile file at all: make a folder with only a `vpn.env` holding Gluetun settings (see `vpn/_example-windscribe-builtin/` and the Gluetun wiki). Any extra Gluetun option can also go in a folder's `vpn.env`.

## Keep these files private

Profiles and `vpn.env` files contain your VPN keys and passwords. They stay in `vpn/` on your server. TorikBot leaves them out of its Docker image, so don't share that folder or zip it up with the project.
