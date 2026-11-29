# Agent access

Sign in and open **Settings → Agent tokens**. Enter a name that identifies the agent, then select **Create token**.
Use **Copy token** or **Show once** to put the token in your agent’s secret store.
After you dismiss this step, Explorer cannot show the token again.

Each token can list and run the site's saved telemetry queries. These queries can return shared data, including session transcripts, hook commands and the stored text of hook scripts.
Your account owns the token. It does not limit results to your own sessions.
Tokens expire after 30 days. Select **Revoke** next to a token to stop future requests immediately.

## HTTP API

Set `IDB_URL` to your install, for example `http://localhost:7317` (the `IDB_PORT` in `.env`). Supply `IDB_AGENT_TOKEN` from your secret store.
These shell examples send the token in the HTTP header. Keep it out of URLs and command history.

```sh
idb_request() {
  printf 'Authorization: Bearer %s\n' "$IDB_AGENT_TOKEN" |
    curl --silent --show-error --fail --header @- "$@"
}

idb_request "$IDB_URL/api/queries"

idb_request "$IDB_URL/api/query" --header 'Content-Type: application/json' \
  --data '{"name":"overview_totals","params":{"group":"host"}}'
```

The catalog lists each query's name, parameters and defaults. The query response contains `columns` and `rows`.

## Model Context Protocol (MCP)

Configure your MCP client to use Streamable HTTP at `$IDB_URL/api/ai/mcp`.
Set its `Authorization` header to `Bearer ` followed by the token from your secret store.
Call `list_queries` with `{}`. Call `run_saved_query` with the same JSON object as the HTTP query above.

## WebMCP in your browser

Open intellagents and sign in. In a browser with WebMCP enabled, your agent can use `list_queries` and `run_saved_query` in that tab.
The browser sends your existing session with each request. Sign in with your password or a passkey.
You do not need to copy a token. Signing out ends access. If the account changes in another tab, reload before running another query.
If the browser does not offer WebMCP, configure the MCP connection described above. [Chrome WebMCP guide](https://developer.chrome.com/docs/ai/webmcp)

## Token security and storage

Only a verified browser session can manage tokens for its account. Explorer checks the browser origin.
It generates each secret from 32 random bytes. It stores only its SHA-256 hash, token ID, owner, name and timestamps.
The database is `agent-tokens.sqlite` in the `app-state` Docker volume (`ASK_CONNECTOR_DIR`). `./intellagents uninstall` keeps it unless you add `--delete-data`.

Explorer checks the token, its expiry and the owner's current access on every request.
A revoked or expired token, or an owner who lost access, receives HTTP 401 even if a valid session cookie accompanies it.
A valid token receives HTTP 403 on routes outside its scope. These include account settings, connected services, free-form SQL and changes to data.
Existing HTTP Basic clients keep their current routes and MCP tools.

### Settings API

| Browser request                                                 | Result                                                                                                  |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `GET /api/account/agent-tokens`                                 | Returns your token IDs, names, creation times and expiry times in `items`. Times are Unix milliseconds. |
| `POST /api/account/agent-tokens` with `{"name":"Usage report"}` | Returns HTTP 201 with the secret in `token` and its metadata in `item`.                                 |
| `DELETE /api/account/agent-tokens/{id}`                         | Revokes your token. An unknown ID or another owner's ID returns HTTP 404.                               |

Changes require the exact sign-in origin in the `Origin` header. A same-origin browser GET can use `Sec-Fetch-Site: same-origin` instead.
