# Nearfield-circuit

A public page for adding the Near Field Circuit coin on a Universal Profile as a recovery controller.

Live page: https://ferroresonance.github.io/Nearfield-circuit/

## What it does

- Reads the Near Field Circuit token held by `0xa5118f0524c14EF9BFB7CeEC73D5CBDC2838DFe0`.
- The token contract already stores the coin's chip address, `0x8958Af8E9F9721C52323882d6d18f13098E905e5`.
- Connects that profile and adds the chip address as a recovery controller.
- After the coin is a controller, an Android phone in Chrome can hold the coin to the page and sign a relay call.
- The signed call names a replacement controller. A separate LUKSO wallet with a little LYX submits it, because the chip cannot pay the fee.

The page does not ask for a seed phrase. It does not change the profile owner, and it does not grant delegate call.

The source for the page is in `src/`. `app.js` is the built file the live page loads.
