@TITLE@ for Mac
===============

For macOS 13 or later. There are two downloads: Apple for Macs with an Apple chip (M1 or later), Intel for
older ones. Apple menu > About This Mac says which chip yours has.

Opening it the first time
1. Drag @TITLE@ to your Applications folder and open it there.
2. macOS says that Apple could not verify @TITLE@, because it isn't registered with Apple. Click Done.
3. Open System Settings > Privacy & Security, scroll down and click Open Anyway beside @TITLE@, then confirm
   with your password. macOS asks this only once.

When you close the window the bots can keep playing: @TITLE@'s icon in the menu bar or in the Dock opens it
again. Quit it from the menu bar; the bots leave the server first.

First steps
1. Settings > General: enter your Minecraft server's address. If the server is in your own network, macOS asks
   whether @TITLE@ may find devices there: allow it.
2. Bots: add a Minecraft account. For a Microsoft account @TITLE@ shows a code to enter on Microsoft's own
   page; @TITLE@ never sees your Microsoft password.

Good to know
- The bots stop while your Mac sleeps. To let them play on, turn that off in System Settings > Energy (on a
  MacBook: Battery > Options) while it's plugged in.
- Cmd+R reloads the window, Cmd and + or - make everything bigger or smaller.
- Your bots, logins and settings are in Library/Application Support/@DATA@ in your home folder (in Finder: Go >
  Go to Folder). Updates and deleting the app keep that folder; delete it yourself if you want it gone. Logins
  and server passwords in it are not encrypted, so don't share it.
- The first time it runs, @TITLE@ downloads Minecraft's item pictures from Mojang (about 30 MB).
- @TITLE@ looks for new versions on its website every time it starts, before the bots log in, and about once an
  hour while it runs. It installs them by itself once you haven't used its window for 5 minutes, or after half an
  hour. The bots leave for a minute or two and come back. Switch that off in the @TITLE@ menu and it asks first.
  The check sends nothing about you, and an update only counts if it is signed with @TITLE@'s own key.
- When something goes wrong, @TITLE@ sends an error report to its website, with the address of the Minecraft
  server your bots play on. A notice says so first, and nothing is sent before you have seen it. You can switch
  off the reports, or only the address, there or on the Errors page.
- This version has no VPN feature, but bots can join through SOCKS5 proxies (Settings > Proxies). Proxy passwords
  are saved like the other logins. Free public proxies are off until you turn them on: whoever runs one can read
  what a bot sends on servers without Microsoft login, its password included.
- If the bot can't tell which Minecraft version your server runs, create a file named .env in the folder above
  with a line such as MC_VERSION=1.21.8 and start @TITLE@ again.
- The log is in the logs folder there.

Many servers don't allow bots. Check your server's rules first.

@TITLE@ is free software under the GNU GPL version 3, with no warranty. The source code is at
https://www.toriknet.workers.dev. The licenses are inside the app: right-click it > Show Package Contents >
Contents/Resources/torikbot.
Not an official Minecraft product. Not approved by or associated with Mojang or Microsoft.
