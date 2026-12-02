# Nearfield-circuit

A public page for adding Nearfield Circuit Genesis as a controller on a Universal Profile.

Live page: https://ferroresonance.github.io/Nearfield-circuit/

## What it does

- Connects a Universal Profile and reads the Near Field Circuit tokens that profile holds. Each token stores its own chip address.
- The page uses that chip and that profile. It does not keep one person's chip on screen for everyone else.
- Can create a second key in slot 3 of the chip and save a password there. The chip then refuses to sign with that key unless the password is sent to it.
- Connects that profile through the Universal Profile window. On a phone, choose Mobile Application so the UP app opens. The browser extension is the other choice. The slot 3 address is then added as a controller. The factory key in slot 1 is left off the profile, because that key signs for anyone who taps the object.
- The page asks which controls to grant: add a controller, edit permissions, change profile data, call contracts, send LYX, and sign instructions for a browser wallet. Send LYX starts selected. The others can be added later with the same button. The password key cannot change the profile owner.
- The password key can send LYX from the profile. Type the recipient and the amount. Allow that address once through the Universal Profile app. The phone controller can place a little LYX on the password key for the fee. The chip signs the payment, and the page broadcasts it.
- On an Android phone, Chrome or Brave can hold Nearfield Circuit Genesis to the page so the chip can sign.

The page does not ask for a seed phrase. It does not change the profile owner, and it does not grant delegate call.

The source for the page is in `src/`. `app.js` is the built file the live page loads.
