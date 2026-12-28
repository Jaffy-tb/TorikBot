# TorikBot

Minecraft (Java Edition) bots with a dashboard (a window on Windows, a web page on a server): storage sorting, crafting, smelting, gathering, farming,
trading and more, each as a plugin you can switch on or off.

## Windows

Download `TorikBot-Setup-<version>.exe` from the releases, run it, and start TorikBot from the Start menu. It
installs for your user only and needs no administrator rights. TorikBot runs in its own window there, not in a
browser. The Windows version has no VPN feature.

The installer isn't signed yet, so Windows may show "Windows protected your PC" with an unknown publisher. That
means Windows doesn't know the file, not that it found something in it. Download it only from this project's own
releases page and compare its SHA-256 with the one listed there (`Get-FileHash TorikBot-Setup-<version>.exe` in
PowerShell). If they match, choose More info, then Run anyway. If your antivirus names a threat, don't run it:
report it here instead.

## Docker

```bash
cp env.example .env        # choose a dashboard password in it
docker compose up -d --build
```

The dashboard is on port 3000. Set the server address in Settings → General and add accounts on the Bots page.
VPNs: `vpn/README.md`.

## From source

Node.js 22: `npm install`, then `npm start`. Tests: `npm test`. How plugins work: `PLUGINS.md`.

## Building the Windows installer

`node packaging/windows/build.js` on Windows, or on Linux with Wine. It downloads the official Node.js program,
Electron (for the window), the better-sqlite3 Windows build and Inno Setup, each checked against a fixed checksum, and writes the installer to `dist/`.

To let installed copies update themselves to it, sign it with `node packaging/windows/sign-update.js <installer> --key <pem>`.
They accept only updates signed with a key listed in `packaging/windows/window/edition.json`; use your own key and
`update-source.js` for your own edition.

## License

GPL-3.0 (`LICENSE`). Other people's software: `THIRD_PARTY_NOTICES.md`. Many servers don't allow bots, so check your server's rules.
TorikBot is not an official Minecraft product and is not approved by or associated with Mojang or Microsoft.
