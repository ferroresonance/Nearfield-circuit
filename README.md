# Nearfield-circuit

A public page for adding Nearfield Circuit Genesis as a controller on a Universal Profile.

Live page: https://ferroresonance.github.io/Nearfield-circuit/

## What it does

- Reads the Near Field Circuit token held by `0xa5118f0524c14EF9BFB7CeEC73D5CBDC2838DFe0`.
- The token contract already stores the chip address, `0x8958Af8E9F9721C52323882d6d18f13098E905e5`.
- Can create a second key in slot 3 of the chip and save a password there. The chip then refuses to sign with that key unless the password is sent to it.
- Connects that profile through the Universal Profile window. On a phone, choose Mobile Application so the UP app opens. The browser extension is the other choice. The slot 3 address is then added as a controller. The factory key in slot 1 is left off the profile, because that key signs for anyone who taps the object.
- That controller can add other controllers, edit their permissions, change profile data, call contracts, and send LYX.
- The chip signs those instructions. The connected Universal Profile pays the LYX fee, because the chip cannot send a transaction.
- On an Android phone, Chrome or Brave can hold Nearfield Circuit Genesis to the page so the chip can sign.

The page does not ask for a seed phrase. It does not change the profile owner, and it does not grant delegate call.

The source for the page is in `src/`. `app.js` is the built file the live page loads.
