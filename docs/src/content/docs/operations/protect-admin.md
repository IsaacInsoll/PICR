---
title: Protect the admin area
description: Put a password, login gateway, or IP allowlist in front of PICR's admin area with your reverse proxy, while galleries stay public.
---

From PICR 1.8.2, everything an administrator uses lives under `/admin`: the web interface, sign-in, and the admin API. Galleries, share links, and image and download links live elsewhere. One reverse-proxy rule can therefore add a second layer in front of the admin area, such as a password prompt, a login gateway, or an IP allowlist, without your clients ever seeing it.

PICR's own sign-in, including [two-factor authentication](/PICR/operations/account-security/), still applies behind the proxy. The proxy is an extra layer, not a replacement.

## What to protect

Protect exactly these two paths:

- `/admin`
- `/admin/` and everything below it

If PICR runs under a path prefix (a `BASE_URL` such as `https://example.com/picr/`), include it: `/picr/admin` and `/picr/admin/`.

Avoid a bare prefix such as `/admin*`: it also matches unrelated paths such as `/administrator`. Some proxies (an nginx `location /admin` block, Caddy's case-insensitive `path` matcher) cover a little more than the two paths. That is harmless: they protect extra paths PICR does not use.

Leave everything else public, in particular:

- `/s/…`: galleries and share links
- `/graphql`: the gallery API
- `/image/…` and `/zip/…`: image and download links
- `/api/media-changed`: [PICR Ping](/PICR/operations/picr-ping/) change hints

The address `/` redirects to `/admin`, so opening your server's root address goes through the proxy rule.

:::caution[Image and download links are not made private]
The proxy protects the admin area only. Image and download links stay reachable by anyone who has them, exactly as before. Do not rely on the admin rule to hide media.
:::

## Make PICR reachable only through the proxy

A proxy rule protects nothing if PICR's own port is reachable from elsewhere. Do one of the following:

- **The proxy runs on the same host:** publish PICR's port on the loopback address only.

  ```yaml title="compose.yml"
  services:
    picr:
      ports:
        - '127.0.0.1:6900:6900'
  ```

- **The proxy, or a tunnel such as `cloudflared`, runs in Docker:** put it and PICR on a shared Docker network and remove PICR's `ports` entry entirely.

PICR refuses unusual spellings of the admin paths (`/ADMIN`, `/%61dmin`, `//admin` and so on) on its own, so a request that slips past a proxy rule through odd spelling does not reach admin code.

## Choose a method

| Method                                 | Web interface | Mobile app    |
| -------------------------------------- | ------------- | ------------- |
| IP allowlist, or a VPN to your network | Works         | Works         |
| Password prompt (HTTP Basic Auth)      | Works         | Does not work |
| Login gateway (Authelia and similar)   | Works         | Does not work |

The [mobile app](/PICR/integrations/mobile-app/) cannot answer a proxy's password prompt or gateway login, so it needs the IP allowlist or VPN approach. Sign-in for the app opens in your browser, which can pass the proxy, but the app's own requests afterwards cannot.

Do not log request headers at the proxy. PICR's admin token travels in the `PICR-Authorization` header, and your proxy's Basic Auth credentials in `Authorization`.

## Tested recipes

The recipes below were tested against the code released in PICR 1.8.2, with these versions: Caddy 2.11, nginx 1.30, Traefik 3.8, Nginx Proxy Manager 2.17, and Authelia 4.39 behind Caddy. Each test signed in through the proxy, renewed the session, browsed the admin area, and confirmed that gallery visitors saw no prompt. Requests that carried valid PICR credentials but no proxy credentials, or came from a refused address, were rejected in every spelling tried.

Other proxies, and services such as Cloudflare Access, apply the same rule: protect `/admin` and `/admin/`, leave the rest public. Those were not tested.

Replace `picr:6900` with your PICR address, and add your usual TLS and forwarding settings.

### Caddy

Generate the password hash with `caddy hash-password`.

```caddy title="Caddyfile — password prompt"
picr.example.com {
	@admin path /admin /admin/*
	basic_auth @admin {
		photographer <hash from caddy hash-password>
	}
	reverse_proxy picr:6900
}
```

```caddy title="Caddyfile — IP allowlist"
picr.example.com {
	@blocked {
		path /admin /admin/*
		not remote_ip 192.168.1.0/24
	}
	respond @blocked "Forbidden" 403
	reverse_proxy picr:6900
}
```

### nginx

Create the password file with `htpasswd` (from `apache2-utils` or `httpd-tools`).

```nginx title="nginx — password prompt"
location /admin {
    auth_basic "PICR admin";
    auth_basic_user_file /etc/nginx/picr.htpasswd;
    proxy_pass http://picr:6900;
}
location / {
    proxy_pass http://picr:6900;
}
```

For an IP allowlist, replace the two `auth_basic` lines with `allow 192.168.1.0/24;` and `deny all;`. Under a path prefix, the admin block becomes `location /picr/admin`.

### Traefik

```yaml title="Traefik dynamic configuration"
http:
  middlewares:
    picr-admin-auth:
      basicAuth:
        users: ['photographer:<hash from htpasswd -nB>']
  routers:
    picr-admin:
      rule: 'Host(`picr.example.com`) && (Path(`/admin`) || PathPrefix(`/admin/`))'
      middlewares: [picr-admin-auth]
      service: picr
    picr:
      rule: 'Host(`picr.example.com`)'
      priority: 1
      service: picr
  services:
    picr:
      loadBalancer:
        servers: [{ url: 'http://picr:6900' }]
```

For an IP allowlist, use an `ipAllowList` middleware with `sourceRange: ['192.168.1.0/24']` instead of `basicAuth`.

### Nginx Proxy Manager

Do not attach an access list to the whole proxy host: that would also put the prompt in front of your galleries. Protect only the admin location:

1. For a password prompt, create an **Access List** (for example "PICR admin") with a user, and note its number: the first list is `1`.
2. Edit your PICR proxy host and open **Custom locations**. Add the location `/admin`, forwarding to the same PICR host and port as the main host.
3. Open the gear icon on that location and add the rule as advanced configuration.

   For a password prompt, using the access list from step 1:

   ```nginx
   auth_basic "PICR admin";
   auth_basic_user_file /data/access/1;
   ```

   For an IP allowlist:

   ```nginx
   allow 192.168.1.0/24;
   deny all;
   ```

4. Leave the host's own **Access List** set to **Publicly Accessible**.

### Authelia behind Caddy

Forward only the admin paths to Authelia. Because Caddy sends nothing else to it, Authelia's rule can cover the whole PICR domain.

```caddy title="Caddyfile"
picr.example.com {
	@admin path /admin /admin/*
	forward_auth @admin authelia:9091 {
		uri /api/authz/forward-auth
		copy_headers Remote-User Remote-Groups Remote-Email Remote-Name
	}
	reverse_proxy picr:6900
}
```

```yaml title="Authelia configuration (excerpt)"
access_control:
  default_policy: 'deny'
  rules:
    - domain: 'picr.example.com'
      policy: 'one_factor'
```

When the gateway's session ends while a PICR admin page is open, PICR keeps its own session and reports that it cannot reach the server. Reload the page to sign in to the gateway again; you return to the same page, still signed in to PICR.

## Check your setup

From a browser that is not signed in to the proxy, or from a refused address:

1. Open your server's root address. You should get the proxy's prompt or refusal, not PICR's login form.
2. Open a share link. The gallery should appear with no prompt.

If a gallery prompts for a password, the rule covers more than `/admin`, or the access rule is attached to the whole host.
