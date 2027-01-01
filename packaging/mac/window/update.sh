#!/bin/sh
# Replaces the app with the one in a downloaded update (mac.js; updates.js has checked the zip's signature).
#   update.sh <update.zip> </Applications/TorikBot.app> <TorikBot> <file for the reason when it fails>
# Ends with 0 only when the new app is in place. Otherwise the old one is where it was.
zip=$1 app=$2 name=$3 reason=$4 work=
fail() {
  printf '%s\n' "$1" > "$reason"
  [ -n "$work" ] && rm -rf "$work"
  exit 1
}
folder=$(dirname "$app")
case "$app" in
  */AppTranslocation/* | /Volumes/*) fail "$name can only update itself in your Applications folder. Quit it, drag it there and open it again" ;;
  *.app) ;;
  *) fail "The app was not found" ;;
esac
[ -w "$folder" ] && [ -w "$app" ] || fail "Your account may not change $app. Download the new version from the website instead"
work=$(mktemp -d "$folder/.$name-update.XXXXXX") || fail "There is no room for the update in $folder"   # the same disk, so moving is instant
/usr/bin/ditto -xk "$zip" "$work" || fail "The update could not be unpacked. Is the disk full?"
[ -d "$work/$name.app" ] || fail "The update holds no app"
/usr/bin/codesign --verify --deep --strict "$work/$name.app" || fail "The app in the update is damaged"
mv "$app" "$work/old.app" || fail "macOS did not let $name replace itself. Allow it in System Settings > Privacy & Security > App Management, or download the new version from the website"
if ! mv "$work/$name.app" "$app"; then
  mv "$work/old.app" "$app" || { old=$work/old.app work=; fail "The new version could not be put in place. Your $name is now at $old: move it back to $folder"; }   # never delete the only copy
  fail "The new version could not be put in place"
fi
rm -rf "$work"
exit 0
