# Changelog

## [0.6.0]

- **Other people's devices**: with **Let people connect their own devices** on (off by default), anyone with access to
  the Pi can pair their own phone or computer in **Your settings → My devices**. It comes in as them, with their roles.
  Owners see and remove everyone's.
- Notifications still go to the owner's devices alone.
- Paired devices stay paired. Neither `pi-iroh` nor the link page needs an update.

## [0.5.0]

- Another plugin's notification can say what a tap opens: `path` in version 2 of `Announcements`. Without one a tap opens
  Pi; on a phone it opened "There is nothing at this address". Plugins using version 1 work as before.
- Needs `pi-iroh` updated on a computer, and for a phone the link page published again.

## [0.4.0]

- Other plugins' server code can send a notification of their own to the paired devices: `Announcements` in
  `contract.server.ts`. It shows also while Pi is on that device's screen.
- Needs `pi-iroh` updated on a computer, and for a phone the link page published again: an older one shows the title with
  the text of a finished session.

## [0.3.1]

- Tapping a notification on a computer opens its session in the Pi tab already open, not in a new one. Needs both the
  plugin and `pi-iroh` updated.

## [0.3.0]

- **Notifications**: a paired device hears when a session finishes its turn, fails or asks something, also with the page
  closed. Turn on **Notify paired devices** in the link's settings, then **Notifications on this device** on each one.
- Needs `pi-iroh` updated on a computer, and for a phone the link page published again.
- The link page has a web manifest, so an iPhone can open it from the home screen.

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
