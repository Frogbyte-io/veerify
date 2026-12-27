# Veerify on a TRMNL display

A TRMNL private plugin that shows your tasks and inbox on an e-ink screen, and a small publisher that feeds it.

```
Veerify API ──GET, your personal key──▶ publish.mjs ──POST counts and titles──▶ TRMNL webhook ──▶ screen
                                        (every 10 min)
```

![The quadrant on a TRMNL X with made-up data](docs/quadrant-x.png)

- **Overdue** and **Due today**: open tasks assigned to you, personal ones included, in every workspace.
- **To reply**: open or pending conversations where the customer wrote last or nobody has replied yet (the Overview's
  rule), in every inbox you can work in. **Unassigned** counts open or pending ones without an assignee.
- **Next for me**: due within a week first, then started, then by priority. Waiting and blocked tasks appear only when due.

It says "All clear" when you have no open tasks and nobody is waiting or unassigned. A part Veerify could not answer
shows dashes and "No data" with the reason. The time in the bar is the last update: if it is old, the publisher stopped.

The quadrant is made for the TRMNL X; every other layout works too, and on an 800×480 device the quadrant shows the due
count alone.

## Why it pushes

TRMNL could poll Veerify, which is on the Internet, but it would have to store a personal API key, and those have no
scopes: a key can do everything its owner can, writing included. So the key stays on your own machine, and only the
finished summary leaves it. If Veerify gets read-only scoped keys, polling a summary endpoint becomes the simpler choice.

## Data sent to TRMNL

Counts, the age of the longest wait, the chart and up to six task titles (under 2 KB in normal use). Never customer
names, addresses, subjects or messages. A task made from an Inbox conversation shows its key only, because its title may be the
email's subject. `VEERIFY_TRMNL_TITLES=0` sends keys for all tasks. `node publish.mjs --dry-run` prints exactly what
would be sent.

## Setup

1. **Plugin.** In TRMNL, create a private plugin with the Webhook strategy and upload `plugin/src` to it (`trmnlp push`,
   or `POST /api/plugin_settings/{id}/archive`). Copy its Webhook URL from the settings page.
2. **Key.** In Veerify, create a key for this display under Settings → API keys. Revoke it there to cut the display off.
3. **Publisher.** On an always-on Linux host with Node 22 or later:

```sh
sudo install -d -m 700 /etc/veerify-trmnl
sudo install -m 600 /dev/stdin /etc/veerify-trmnl/key       # paste the key, Enter, Ctrl-D
sudo install -m 600 /dev/stdin /etc/veerify-trmnl/webhook   # paste the URL, Enter, Ctrl-D
sudo install -m 644 systemd/env.example /etc/veerify-trmnl/env
sudo install -d /opt/veerify-trmnl
sudo install -m 644 publish.mjs collect.mjs summary.mjs README.md /opt/veerify-trmnl/
sudo install -m 644 systemd/veerify-trmnl.service systemd/veerify-trmnl.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl start veerify-trmnl.service && journalctl -u veerify-trmnl -n 5   # one run now
sudo systemctl enable --now veerify-trmnl.timer
```

| Variable                                       | Default                  | Meaning                                 |
| ---------------------------------------------- | ------------------------ | --------------------------------------- |
| `VEERIFY_API_KEY_FILE` / `VEERIFY_API_KEY`     | systemd credential       | Personal API key (`vfy_usr_…`)          |
| `TRMNL_WEBHOOK_URL_FILE` / `TRMNL_WEBHOOK_URL` | systemd credential       | The plugin's webhook URL, also a secret |
| `VEERIFY_URL`                                  | `https://app.veerify.io` | Veerify server                          |
| `VEERIFY_TRMNL_TIME_ZONE`                      | host zone                | Decides what "today" is                 |
| `VEERIFY_TRMNL_TITLES`                         | `1`                      | `0` sends task keys instead of titles   |
| `VEERIFY_TRMNL_MAX_BYTES`                      | `5000`                   | Payload limit (`10000` with TRMNL+)     |

## Changing the screen

```sh
node sample.mjs          # made-up data in plugin/.trmnlp.yml; also: clear, partial, unreachable, no-inbox, waiting
docker run --rm -u $(id -u):$(id -g) -e HOME=/tmp -v "$PWD/plugin:/plugin" trmnl/trmnlp build --png --width 1872 --height 1404
docker run --rm -u $(id -u):$(id -g) -e HOME=/tmp -v "$PWD/plugin:/plugin" trmnl/trmnlp lint
```

Tests: `tests/trmnl-square.test.ts`. TRMNL's own quadrant is slightly shorter than trmnlp's, so also check a render from
its preview API (`POST /api/plugin_settings/{id}/screenshots`) after a layout change.
