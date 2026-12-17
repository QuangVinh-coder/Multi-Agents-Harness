# ao remote

Turn remote access on or off for this machine, generate one-time pairing codes,
and manage paired devices.

## Syntax

```
ao remote [--show-password]
ao remote on [--lan | --lan-only]
ao remote off
ao remote pair
ao remote devices
ao remote devices revoke <ID> | --all
```

## Commands

| Command | What it does |
|---|---|
| `remote` | Show whether remote access is on, this machine's host ID and addresses, and whether the tunnel address is fixed. `--show-password` also prints the pairing password. |
| `remote on` | Serve this machine through a quick Cloudflare tunnel. `--lan` also opens it on the local network; `--lan-only` opens only the local network. Prints a one-time pairing code. Safe to run again. |
| `remote off` | Turn off remote access. Sessions keep running. |
| `remote pair` | Print the address and a one-time pairing code. One device can use the code, within 10 minutes; it gets its own token. |
| `remote devices` | List what can reach this machine: devices with their own token and phones still on the pairing password. |
| `remote devices revoke` | Revoke one device by its ID, or with `--all` every device and the pairing password. |

Older releases name these `ao remote-host status`, `enable`, `disable`, `pair`,
and `devices`. Newer releases still accept `ao remote-host` for now and print
the new name.

## Rules

- Never write anywhere the `Pairing code:` line from `remote on`, `pair` or the
  installer, or a `Password:` line from an older release. Give a pairing code
  only to the user who asked to pair a device. `status` does not print the
  password; do not pass `--show-password`.

## Set up a remote machine over LAN or tunnel

1. Start remote access on the machine:
   - `ao remote on` for a Cloudflare tunnel
   - `ao remote on --lan` for both tunnel and local network
   - `ao remote on --lan-only` for local network / VPN only (no tunnel)
2. Run `ao remote pair` whenever you need a fresh one-time pairing code.
3. Add the machine in **Settings → Remote hosts → Add host** (or in Connect Mobile)
   using the printed `Address:` and pairing code.
