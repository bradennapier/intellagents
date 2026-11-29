# Passkeys

A passkey lets you sign in with your device's screen lock (for example Touch ID), a security key or your phone, instead of the password.

## Add a passkey

1. Open the app at `http://localhost:PORT`. A passkey cannot use an IP address such as `127.0.0.1`.
2. Sign in. Then open **Settings → Passkeys**. If the app asks, sign in again: adding a key needs a sign-in from the last five minutes.
3. Select **Add a passkey** and follow your device.
4. Select **Rename** to give the key a name you recognize.

Next time, select **Sign in with a passkey** on the sign-in page. The browser remembers that you prefer the passkey and shows it first. The password keeps working.

To remove a key, select **Remove**. Your password manager can still list the old key. Delete it there too.

## Which addresses can use a key

A passkey belongs to a host name (the relying party ID), not to a port.

- `localhost` on any port uses the same keys. The main install and the demo share them.
- An install on an HTTPS name (see [sign-in providers](sign-in.md)) needs its own keys.

<details>
<summary><b>🔍 How the server checks a passkey</b></summary>

The app uses Better Auth `1.7.28` and its official passkey plugin, which uses SimpleWebAuthn.

- **Registration** needs a session from an interactive sign-in in the last five minutes. The device must verify the user. The server keeps the credential ID, the public key, the counter and device details in the private identity database (`/var/lib/intelligents` in the `app` container). The private key stays on your device.
- **Sign-in** signs a fresh challenge. The server checks the signature, the origin, the host name, the counter and the user-verification flag, then checks that the key belongs to the owner. A passkey cannot create an account.
- **Challenges** expire after five minutes and work once. A signed, HTTP-only cookie binds each challenge to the browser.
- **Requests** must be same-origin JSON POSTs. The server checks the `Origin` and `Sec-Fetch-Site` headers.
- **Rate limits** allow 20 requests per passkey operation per 60 seconds for each client address.

Checks: `pnpm -C app test server/explorer-proxy.test.ts` and `node --test --test-name-pattern='passkey' explorer/tests/verified-identity.test.mjs`. The browser case uses Chromium with a virtual authenticator. Without ChromeDriver, the runner skips it.

</details>
