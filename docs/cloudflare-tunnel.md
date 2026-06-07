# External Access via Cloudflare Tunnel (optional)

Deckhand is **localhost-bound and tunnel-agnostic in code**: its host ports
publish to `127.0.0.1` only, and it opens **no inbound port** on your machine.
Reaching it from outside your host is a transport concern handled *around*
Deckhand, not inside it. Cloudflare Tunnel + Access is the documented primary
path; [Tailscale](https://tailscale.com/) is a supported alternative.

This path is **optional** — skip it for a purely local/LAN-tunneled setup.

## Why a tunnel (not a port-forward)

A Cloudflare Tunnel makes only **outbound** connections from your host to
Cloudflare's edge. You never open an inbound firewall port, never expose a
public IP, and never route control traffic through any Deckhand-operated
service. Cloudflare **Access** then puts an identity gate in front of the
hostname.

## Prerequisites

- A domain on Cloudflare (free plan is fine).
- `cloudflared` installed on the Deckhand host, or run it as an extra container.

## Steps

1. **Authenticate** `cloudflared` to your Cloudflare account:

   ```bash
   cloudflared tunnel login
   ```

2. **Create a tunnel** and note its ID:

   ```bash
   cloudflared tunnel create deckhand
   ```

3. **Route a hostname** to the tunnel:

   ```bash
   cloudflared tunnel route dns deckhand deckhand.example.com
   ```

4. **Point the tunnel at the Control Plane.** It listens on `127.0.0.1:${PORT}`
   (default `3000`). If you set a non-default `PORT` in `.env`, use that value in
   the `service:` line below. Minimal `~/.cloudflared/config.yml`:

   ```yaml
   tunnel: <TUNNEL_ID>
   credentials-file: /home/youruser/.cloudflared/<TUNNEL_ID>.json
   ingress:
     - hostname: deckhand.example.com
       service: http://127.0.0.1:3000   # match your PORT if you changed it
     - service: http_status:404
   ```

5. **Run the tunnel:**

   ```bash
   cloudflared tunnel run deckhand
   ```

   (Install it as a service with `cloudflared service install` for persistence.)

6. **Gate it with Cloudflare Access.** In the Cloudflare Zero Trust dashboard,
   add a **self-hosted Access application** for `deckhand.example.com` and a
   policy restricting it to your identity (e.g. your email). This enforces
   authentication at the edge.

## Security notes

- Access at the edge is **in addition to**, not a replacement for, Deckhand's own
  app-level operator authentication (a later story). Keep both.
- The tunnel only needs to reach `127.0.0.1:${PORT}`; do not bind the Control
  Plane to `0.0.0.0` on the host, and do not publish its port beyond
  `127.0.0.1`.
- Nothing here routes through a Deckhand-operated service — Cloudflare is your
  account, your tunnel, your policy.
