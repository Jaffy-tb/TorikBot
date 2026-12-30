TorikBot for Windows
====================

Start it from the Start menu (TorikBot). It opens in its own window. When you close the window the bots
can keep playing: TorikBot's icon by the clock opens it again or quits it. When it quits, the bots leave
the server first.

First steps
1. Settings > General: enter your Minecraft server's address.
2. Bots: add a Minecraft account. For a Microsoft account TorikBot shows a code to enter on
   Microsoft's own page; TorikBot never sees your Microsoft password.

Good to know
- TorikBot opens only in its own window. It can't be opened from a browser or another computer.
- F5 reloads the window, Ctrl and + or - make everything bigger or smaller.
- Your bots, logins and settings are in %LOCALAPPDATA%\TorikBot. Updates keep that folder. Logins and
  server passwords in it are not encrypted, so don't share it.
- The first time it runs, TorikBot downloads Minecraft's item pictures from Mojang (about 30 MB).
- TorikBot looks for new versions on its website every time it starts, before the bots log in, and about once
  an hour while it runs. It installs them by itself once you haven't used its window for 5 minutes, or after half
  an hour. The bots leave for a minute or two and come back. Switch that off in Settings > General and
  it asks first. The check sends nothing about you, and an update only counts if it is signed with TorikBot's
  own key.
- When something goes wrong, TorikBot sends an error report to its website, with the address of the
  Minecraft server your bots play on. A notice says so first, and nothing is sent before you have seen it.
  You can switch off the reports, or only the address, there or on the Errors page.
  If you said no in an earlier version, it stays off.
- This version has no VPN feature, but bots can join through SOCKS5 proxies (Settings > Proxies).
  Proxy passwords are saved like the other logins. Free public proxies are off until you turn them on:
  whoever runs one can read what a bot sends on servers without Microsoft login, its password included.
- If the bot can't tell which Minecraft version your server runs, create a file named .env in
  %LOCALAPPDATA%\TorikBot with a line such as MC_VERSION=1.21.8 and start TorikBot again.
- The log is in %LOCALAPPDATA%\TorikBot\logs.

Many servers don't allow bots. Check your server's rules first.

TorikBot is free software under the GNU GPL version 3 (LICENSE.txt), with no warranty. The source code
is at https://www.toriknet.workers.dev. Other software in it: THIRD_PARTY_NOTICES.txt.
Not an official Minecraft product. Not approved by or associated with Mojang or Microsoft.
