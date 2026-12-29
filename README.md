# Iroh link

Opens your running Pi Roam from your other devices over a peer-to-peer [iroh](https://github.com/n0-computer/iroh)
connection, without Radius. A device you pair as the Pi's owner comes in as you, with everything your agents can do on
the Pi's machine. Other people with access can [pair their own](#other-people-their-own-devices), which come in as them.

```text
browser → http://127.0.0.1:8798 (pi-iroh, the other computer) ⇢ iroh ⇢ this plugin → Pi on 127.0.0.1
phone's browser → https://pi-iroh-link.github.io (iroh in the page) ⇢ relay ⇢ this plugin → Pi on 127.0.0.1
```

The **host** is the machine your Pi runs on. A **client** is any other computer you want to open it from. A phone
needs only its browser.

## Host: the machine running Pi

You need Pi Roam 1.10 or newer (the desktop app or npm's), Node 26.15.1 or newer with npm, and access to this
repository. The app has a Node of its own, but macOS lets that one load no iroh: the plugin runs iroh in a small process
under the Node you installed.

1. Get the plugin and its one dependency:

   ```sh
   gh repo clone argenkiwi/pi-iroh-link
   cd pi-iroh-link
   npm install --omit=dev --omit=peer
   ```

2. Add it to your running Pi, from that folder:

   ```sh
   pi-roam plugin install "$PWD"
   ```

   Without the `pi-roam` command (the desktop app), use **Add plugin** on Pi's Plugins page and give it the folder's
   full path.

3. In Pi, open **Global Settings → Iroh link** and turn on **Allow paired devices to connect**.
4. Press **Pair a device**. Pi shows a `pi-iroh pair …` command to run on the client: it works once, within 10 minutes.

Pi must be running, and the machine awake, for clients to connect. To take a client's access away, press the ✕ beside it
under **Paired devices**.

To update: `git pull`, `npm install --omit=dev --omit=peer`, then **Apply** on the Plugins page.

## Phone: scan and open

1. In Pi, open **Global Settings → Iroh link**, turn the link on and press **Pair a phone**.
2. Scan the QR code with the phone's camera within 10 minutes. It works once.
3. Pi opens in the browser. Bookmark the page or add it to the home screen: from then on it opens your Pi by itself.

The first load takes about a minute over n0's public relays, which limit each connection, and again after an update of
Pi; later ones take a few seconds. A relay of your own is faster ([Relays](#relays)).

Tested with Chrome on Android. iPhone is not tested yet. Use a normal window: a private one forgets the pairing.

## Other people: their own devices

Someone who already has access to your Pi, say a member of your household who accepted an invite at home, can open it
from elsewhere too:

1. As an owner, once: **Global Settings → Iroh link → Let people connect their own devices**.
2. They open Pi on their phone at home, go to **Your settings → My devices**, press **Connect a device** and then
   **Connect this device**. Pi opens over the link in a new tab, signed in as them. That page is the one to bookmark.

They can scan the QR code with another phone instead, or run the command on a computer with `pi-iroh`. Each person sees
and removes their own devices, at most five; owners see and remove everyone's. Turning the switch off disconnects them
all, and they stay paired: once it is on again, reloading the page connects.

An invite can't be accepted over the link: that needs an address of the Pi's the person can reach.

## Client: the computer you connect from

You need Node 26.15.1 or newer with npm, a browser, and access to this repository. Pi Roam itself isn't needed.

1. Get the connector and make `pi-iroh` a command:

   ```sh
   gh repo clone argenkiwi/pi-iroh-link
   cd pi-iroh-link
   npm install --omit=dev --omit=peer
   npm link --omit=dev --omit=peer
   ```

   To skip `npm link`, write `node connector/pi-iroh.mjs` wherever these steps say `pi-iroh`.

2. Pair, once, with the command the host showed:

   ```sh
   pi-iroh pair <code>
   ```

3. Connect, each time you want to use it, and leave it running:

   ```sh
   pi-iroh connect
   ```

4. Open the address it prints (`http://127.0.0.1:8798/…`) in your browser: it signs you in. Ctrl+C disconnects.

It reconnects by itself after sleep or a change of network. `pi-iroh pair <code> --port <n>` picks another local port,
kept from then on, and `--name <name>` what the host calls this computer.

## Notifications

A paired device can tell you when a session finishes its turn, fails or asks you something. Tapping it opens the session.

1. In Pi, as an owner: **Global Settings → Iroh link → Notify paired devices**.
2. On each device, open Pi over the link, go to the same place, turn on **Notifications on this device** and allow them.

Only the owner's devices get them, those paired in **Global Settings**: they name every session on the Pi.

They are sent by Web Push, so a phone gets them with the page closed, and a computer while its browser runs. None shows
while Pi is on that device's screen. An approval that pauses a running tool sends none: it waits in the Inbox.

Another plugin can send one too, through `Announcements` (`contract.server.ts`): the switches above hold for those as
well, but they show also while Pi is on screen. A tap opens the `path` it names, or Pi.

iPhone (not tested yet): add the page to the home screen first. The app there has storage of its own, so it must be
paired itself.

## Troubleshooting

| What you see | What to do |
| --- | --- |
| "The Pi refused the code" | It was used, replaced or is over 10 minutes old: press **Pair a device** again. |
| "The Pi did not answer in time" | Check that Pi is running, its machine is awake and the link is on. |
| "The Pi no longer knows this device" | It was removed on the host: pair it again. |
| "install Node 26 on this machine…" | The host found no Node that loads iroh. Install it (Homebrew's is found by itself), or start Pi with `PI_IROH_NODE` set to its full path. |
| "Pi refused the code" (phone) | Press **Pair a phone** again and scan the new code. |
| "Can't reach … yet" (phone) | Check that Pi is running, its machine is awake and the link is on. It keeps trying. |
| "Pi is open in another tab" (phone) | One tab at a time holds the connection: use that one, or press **Use it here**. |
| No **Pair a phone** button | `PI_IROH_PAGE` or `PI_IROH_RELAYS` is `off`. |
| "This device can't get them yet" | Update `pi-iroh` there and connect again; for a phone, publish the link page again. |
| `EADDRINUSE` | Another program has the port: pair again with `--port <n>`. |

## Security

- The device's iroh key is what lets it in. It is kept in `~/.config/pi-iroh/state.json`, readable by its user alone.
  Whoever has that file has your Pi: remove the device in Pi's Settings when it is lost.
- While `pi-iroh connect` runs, **any user or program on that device** can open its address and sign in as you. Don't
  run it on a shared computer.
- A phone's key is kept in its browser, for the link page's address. Whoever has the unlocked phone has your Pi: remove
  the phone in Pi's Settings when it is lost.
- The link page never sees your Pi's traffic on a server: iroh runs in the phone. But **whoever can change the page's
  files can reach your Pi through a paired phone**. Its address must serve nothing else, and few people should be able to
  publish there. To trust no one else's copy, publish your own (below).
- The pairing code comes after the `#` of the address, which browsers don't send to the website.
- Requests are marked as relayed before they reach Pi (`host/marks.mjs`, `relay.ts`), so Pi never takes them for local ones, and a sign-in
  made through the link works only for its device.
- Removing a device closes its connections and ends its sign-ins at once. Only an owner may turn the link on, or pair a
  device that comes in as the owner; agents can't hold it.
- Another person's device has that person's roles and no more. Removing the person from Pi unpairs their devices.
  **End sign-ins** alone doesn't keep a paired device out: it signs in again. Remove the device.
- A device paired again for someone else keeps nothing of the one before: their sign-ins on it end.
- Traffic is encrypted between the two devices. n0's public servers help them find each other and carry the encrypted
  traffic when no direct path opens: they see which keys talk, when and from which addresses, not what is said.

- Notifications go through the browser maker's push service (Google, Mozilla, Apple or Microsoft), encrypted for that
  browser: it sees when they are sent and how large they are, not what they say. The session's name shows on the lock
  screen.

## Relays

`PI_IROH_RELAYS`, set for Pi's server and for `pi-iroh` alike: unset, n0's public relays; URLs separated by commas, your
own ([iroh-relay](https://github.com/n0-computer/iroh/tree/main/iroh-relay)); `off`, none, for devices that reach each
other directly.

A phone always goes through a relay, as browsers can't connect directly: with `off` there is no **Pair a phone**. Its QR
code carries the setting, so pair phones again after changing it. For a phone, a relay of your own must have https.

With `off`, a device knows only the address it was paired at: pair it again if the Pi's machine gets another. The Pi
keeps its UDP port.

## Limits

Not here: port forwards, and invite or copied links (Radius's). One Pi per paired device's user: a browser that pairs
with a second Pi forgets the first;
`PI_IROH_STATE` names another state file for a second one. Pi Roam is in alpha: every relay contract of its this plugin
uses is in `relay.ts`.

## Publish your own link page

The page is static: any https host will do, at the root of an address of its own that serves nothing else.

1. Build iroh for the browser with `web-client/build.sh`. It needs Rust with the `wasm32-unknown-unknown` target and
   `wasm-pack`, and on macOS `zig`.
2. Publish the contents of `web-client/site`. On GitHub Pages add an empty `.nojekyll`: `__link/` is left out without it.
3. Start Pi with `PI_IROH_PAGE` set to its address, and pair phones again.

`PI_IROH_PAGE=off` turns phones off. The page and the plugin speak one protocol (`wire.mjs`): publish both together when
it changes.

## Develop

`npm run check`, `npm test` (real iroh endpoints without relays, on this machine alone) and `npm run test:page`.

## Licence

[MIT](LICENSE)
