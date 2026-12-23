# Iroh link

Opens your running Pi Roam from your other devices over a peer-to-peer [iroh](https://github.com/n0-computer/iroh)
connection, without Radius. For the Pi's owner alone: a paired device comes in as you, with everything your agents can
do on the Pi's machine.

```text
browser → http://127.0.0.1:8798 (pi-iroh, the other device) ⇢ iroh ⇢ this plugin → Pi on 127.0.0.1
```

The **host** is the machine your Pi runs on. A **client** is any other computer you want to open it from.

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

## Troubleshooting

| What you see | What to do |
| --- | --- |
| "The Pi refused the code" | It was used, replaced or is over 10 minutes old: press **Pair a device** again. |
| "The Pi did not answer in time" | Check that Pi is running, its machine is awake and the link is on. |
| "The Pi no longer knows this device" | It was removed on the host: pair it again. |
| "install Node 26 on this machine…" | The host found no Node that loads iroh. Install it (Homebrew's is found by itself), or start Pi with `PI_IROH_NODE` set to its full path. |
| `EADDRINUSE` | Another program has the port: pair again with `--port <n>`. |

## Security

- The device's iroh key is what lets it in. It is kept in `~/.config/pi-iroh/state.json`, readable by its user alone.
  Whoever has that file has your Pi: remove the device in Pi's Settings when it is lost.
- While `pi-iroh connect` runs, **any user or program on that device** can open its address and sign in as you. Don't
  run it on a shared computer.
- Requests are marked as relayed before they reach Pi (`host/marks.mjs`, `relay.ts`), so Pi never takes them for local ones, and a sign-in
  made through the link works only for its device.
- Removing a device closes its connections and ends its sign-ins at once. Only an owner may turn the link on, pair or
  remove; agents can't hold it.
- Traffic is encrypted between the two devices. n0's public servers help them find each other and carry the encrypted
  traffic when no direct path opens: they see which keys talk, when and from which addresses, not what is said.

## Relays

`PI_IROH_RELAYS`, set for Pi's server and for `pi-iroh` alike: unset, n0's public relays; URLs separated by commas, your
own ([iroh-relay](https://github.com/n0-computer/iroh/tree/main/iroh-relay)); `off`, none, for devices that reach each
other directly.

With `off`, a device knows only the address it was paired at: pair it again if the Pi's machine gets another. The Pi
keeps its UDP port.

## Limits

Not here: other people, phones, port forwards, and invite or copied links (Radius's). One Pi per paired device's user;
`PI_IROH_STATE` names another state file for a second one. Pi Roam is in alpha: every relay contract of its this plugin
uses is in `relay.ts`.

## Develop

`npm run check`, `npm test` (real iroh endpoints without relays, on this machine alone) and `npm run test:page`.
