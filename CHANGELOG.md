# Changelog

## [0.2.0]

- **Pair a phone**: scan a QR code and open your Pi in the phone's browser, with no app and nothing to install. The
  phone opens the link page, a static website that runs iroh in the browser (`web-client/`).
- `PI_IROH_PAGE` names another link page, or `off` for none.

## [0.1.1]

- Works with Pi Roam 1.10 and in the desktop app, whose Node can't load iroh: iroh now runs in a process of its own,
  under a Node installed on the machine.
- Turning the link off and on keeps its UDP port, so devices come back without a relay too.

## [0.1.0]

- First version: the link's switch, one-time pairing codes, paired devices, and the `pi-iroh` connector.
