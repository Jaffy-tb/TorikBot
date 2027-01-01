# TorikBot

Minecraft (Java Edition) bots with a dashboard (a window on Windows, Mac and Linux, a web page on a server): storage sorting, crafting, smelting, gathering, farming,
trading and more, each as a plugin you can switch on or off.

New here? [Quick tips](QUICK-TIPS.md) explains what each plugin does and how to use it.

## Windows

Download `TorikBot-Setup-<version>.exe` from the releases, run it, and start TorikBot from the Start menu. It
installs for your user only and needs no administrator rights. TorikBot runs in its own window there, not in a
browser. The Windows version has no VPN feature, but bots can join through SOCKS5 proxies (Settings → Proxies).

The installer isn't signed yet, so Windows may show "Windows protected your PC" with an unknown publisher. That
means Windows doesn't know the file, not that it found something in it. Download it only from this project's own
releases page and compare its SHA-256 with the one listed there (`Get-FileHash TorikBot-Setup-<version>.exe` in
PowerShell). If they match, choose More info, then Run anyway. If your antivirus names a threat, don't run it:
report it here instead.

## Mac

You need macOS 13 or later. Download the zip for your Mac's chip (Apple menu → About This Mac) from the releases:
`TorikBot-Mac-Apple-<version>.zip` for an Apple chip (M1 or later), `TorikBot-Mac-Intel-<version>.zip` for Intel. Drag
TorikBot to your Applications folder and open it.

The app isn't registered with Apple, so macOS says it could not verify it. Compare the zip's SHA-256 (`shasum -a 256`)
with the one on the releases page. If they match, click Done, open System Settings → Privacy & Security, scroll down
and click Open Anyway. macOS asks this only once. TorikBot updates itself after that.

Your bots and settings are in `~/Library/Application Support/TorikBot`; updating or deleting the app keeps them. The bots
stop while the Mac sleeps. Like the Windows version, it has SOCKS5 proxies instead of the VPN feature.

## Linux (Debian, Ubuntu and systems based on them)

Download `torikbot_<version>_amd64.deb` from the releases and install it:

```bash
sudo apt install ./torikbot_<version>_amd64.deb
```

Start TorikBot from your apps menu, or with `torikbot`. It opens in its own window, as on Windows. On a computer
without a screen, `torikbot --server` runs it with a web dashboard on `http://localhost:3000`; `torikbot --help` and
`/usr/share/doc/torikbot/README` say how to keep it running and how to reach it from another computer. It needs a
64-bit Intel or AMD processor and Ubuntu 20.04, Debian 11 or newer. Like the Windows version, it has SOCKS5 proxies
instead of the VPN feature.

Your bots and settings are in `~/.local/share/TorikBot`. Updating or removing the package (`sudo apt remove torikbot`)
keeps them. Compare the file's SHA-256 (`sha256sum`) with the one on the releases page before you install it.

## Docker

```bash
cp env.example .env        # choose a dashboard password in it
docker compose up -d --build
```

The dashboard is on port 3000. Set the server address in Settings → General and add accounts on the Bots page.
Behind a proxy, let it pass the `Host` header on: the dashboard refuses what other websites send it.
VPNs: `vpn/README.md`.

## From source

Node.js 22: `npm install`, then `npm start`. Tests: `npm test`. How plugins work: `PLUGINS.md`.

## Building the Windows installer

`node packaging/windows/build.js` on Windows, or on Linux with Wine. It downloads the official Node.js program,
Electron (for the window), the better-sqlite3 Windows build and Inno Setup, each checked against a fixed checksum, and writes the installer to `dist/`.

To let installed copies update themselves to it, sign it with `node packaging/windows/sign-update.js <installer, .deb or Mac zip> --key <pem>`.
They accept only updates signed with a key listed in `packaging/windows/window/edition.json`; use your own key and
`update-source.js` for your own edition.

## Building the Linux package

`node packaging/linux/build.js` on Linux with `dpkg-deb`, `unzip`, `xz` and `npm`. It downloads the official Node.js
program, Electron and the better-sqlite3 Linux build, each checked against a fixed checksum, and writes the `.deb` to
`dist/`. The window is the same code as on Windows (`packaging/windows/window`); `packaging/linux/window` holds what
differs.

## Building the Mac app

`node packaging/mac/build.js` on Linux (x64) with `unzip`, `zip`, `xz` and `npm`; no Mac is needed. It writes a zip for
each kind of chip to `dist/`, signed "ad hoc": undamaged, but without a name Apple knows. The window is the same code as on
Windows; `packaging/mac/window` holds what differs.

## Error reports

When something goes wrong, TorikBot sends a report to its website (toriknet.workers.dev), so the bug can be fixed.
It holds the error text, where in the code it happened, version numbers, a random id for your install and the address
of the Minecraft server your bots play on. Bot names, coordinates and logins are taken out first, and so are the names
of players TorikBot has seen online. Addresses in a home network are never sent.

The dashboard shows a notice about it first, and nothing is sent before someone has seen it. You can switch off the
reports, or only the server's address, in that notice or on the Errors page, where you can also see what would be sent.
`TORIKBOT_REPORTS=off` in the `.env` file switches the reports off as well. If you said no in an earlier version, it
stays off.

## License

GPL-3.0 (`LICENSE`). Other people's software: `THIRD_PARTY_NOTICES.md`. Many servers don't allow bots, so check your server's rules.
TorikBot is not an official Minecraft product and is not approved by or associated with Mojang or Microsoft.
