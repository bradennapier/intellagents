# Sign-in providers

A local install uses one password and optional passkeys. You need nothing on this page for that.

This page is for an install that you serve on an HTTPS address, for example through `tailscale serve` or a reverse proxy, and that you want to open with Google, Tailscale or another OpenID Connect (OIDC) provider. The app then uses the providers instead of the local password.

With providers, `ownerEmails` names the owner accounts. Only an owner account can change **Settings → Hook analysis**, and only an analysis that an owner starts sends the script text. An owner account can also update the install from the app. With no `ownerEmails`, or an empty list, the install has no owner account, and nobody can update it from the app.

## Turn on providers

1. Register the app with your provider. Use the authorization code flow with PKCE, a client secret, and the scopes `openid`, `email` and `profile`.
2. Register the callback address `https://YOUR-HOST/auth/callback/PROVIDER-ID` for each site. A Tailscale provider uses `https://YOUR-HOST/auth/callback`.
3. Write a private JSON file (mode 0600) and mount it read-only in the `app` container:

   ```json
   {
     "allowedEmails": ["you@example.com"],
     "ownerEmails": ["you@example.com"],
     "additionalProviders": [
       {
         "id": "google",
         "issuer": "https://accounts.google.com",
         "client_id": "CLIENT-ID",
         "client_secret": "CLIENT-SECRET"
       }
     ]
   }
   ```

4. Set these variables on the `app` service in `compose.yaml`:
   - `EXPLORER_OIDC_CLIENT_FILE`: the path of the file inside the container.
   - `EXPLORER_ORIGINS`: the exact HTTPS addresses of the app, comma-separated, the main one first.
   - `EXPLORER_OIDC_ISSUER`: only for Tailscale. Then put its `client_id` and `client_secret` at the top level of the file.
5. Restart the app: `./intellagents up`. Open `/auth/login` and sign in.

<details>
<summary><b>📋 Provider notes</b></summary>

- **Google.** Use a Google OAuth web client. `allowedEmails` is required. The app requires Google to confirm the email in the signed token. [Google OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect)
- **Google through Cloudflare Access.** Create an Access SaaS application of type OIDC, with only your Google login method and an Allow policy for your address. Use its issuer, client ID and secret in the `google` entry. [Cloudflare Access OIDC](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/saas-apps/generic-oidc-saas/)
- **Tailscale.** Run a Tailscale identity provider and set `EXPLORER_OIDC_ISSUER` to its address. Sign in from a device that belongs to a personal Tailscale account. [tsidp](https://github.com/tailscale/tsidp)
- **Other OIDC providers.** Add one entry to `additionalProviders` for each, with a unique `id`. The provider must support signed ID tokens, PKCE and a nonce. [Better Auth generic OAuth](https://better-auth.com/docs/plugins/generic-oauth)
- **Google One Tap.** Set `googleOneTapClientId` to the public client ID and register each exact origin under **Authorized JavaScript origins**. Set `googleOnly` to `true` to use only direct Google sign-in.

</details>

<details>
<summary><b>🔐 What the server checks</b></summary>

- The token signature, issuer, audience, expiry and nonce, and the email against `allowedEmails` (ignoring letter case), before it creates an account or a session.
- The saved identity against the current settings on each request. Removing an address or a provider blocks access after a restart.
- `ownerEmails` (optional) on each request, ignoring letter case. An account is an owner when the email that its sign-in verified is on the list: the email in the signed token, the address of email setup, or the Google One Tap address. The display name never counts.
  - The rule trusts the email in the signed token of each provider, as `allowedEmails` does. Add only providers that you trust to assert the owner addresses.
  - When `allowedEmails` exists, put each owner address on it too. Else that account cannot sign in.
  - A login name that is not an email address, for example `name@github` from Tailscale, cannot be an owner.
  - An entry that is not an exact email address stops the server at start.
- Each HTTPS site has its own eight-hour session. Reading a session does not extend it.
- Back up `intelligents-auth.sqlite` and `intelligents-auth.key` together. Both are in the `app-state` volume.

</details>
