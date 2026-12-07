# SourceDevs MCP Server

Standalone MCP server for [SourceDevs](https://sourcedevs.ai), using stdio. Requires Node.js 22 or newer.

From this checkout, run `npm ci`. Configure your MCP client to launch `node` directly (stdio is reserved for MCP). Replace the example path with the absolute path to your checkout:

```json
{
  "mcpServers": {
    "sourcedevs": {
      "command": "node",
      "args": ["/absolute/path/to/sourcedevs-mcp/src/index.js"],
      "env": { "SOURCEDEVS_API_URL": "https://api.sourcedevs.ai" }
    }
  }
}
```

- `SOURCEDEVS_API_URL` is the backend origin, including scheme and port if needed. Omit `/api/v1`. Use HTTPS for remote backends and only configure an origin you trust.
- `SOURCEDEVS_TOKEN` is optional. To enable signed-in tools, supply the raw current dashboard session token via the client's private environment or secret configuration. Do not add `Bearer `, commit the token, or share it in a prompt. Restart the MCP connection after changing it. Signing out in the browser does not necessarily revoke a copied credential.
- Existing setups using `AI_HIRING_API_URL` and `AI_HIRING_TOKEN` still work when `SOURCEDEVS_API_URL` is unset. When migrating, rename both variables together; the server does not mix old and new credentials.
- The token is sent only to allowlisted authenticated endpoints. The adapter never follows redirects. Treat authenticated tool results as private: your MCP client and its model may receive them.

## Tools

- `public_*`: developer and company text lookups, public profiles, developer skills, company stack, and top packages/developers. Text lookups are distinct from the billed dashboard search.
- `developer_*`: your developer statistics, preferences, repositories, skills, and existing search history and results.
- `company_*`: your company statistics, profile, stack, repositories and maintainer IDs, billing/allowance summary, and existing search history and results.

With a credential configured, both sets of dashboard tools are listed. The backend checks account role for new dashboard searches and controls access to individual records. Profile, repository, and search-history lookups use IDs returned by the API or shown in the dashboard, not full URLs. The server does not expose a raw-code search mode, export results, or initiate payments.

### Start a Signed-In Search

These tools start searches and save them to dashboard history. All five are marked non-read-only. Configure your MCP client to require approval for every call to these tools rather than auto-approving them. Before each call, show the exact search inputs to the user and obtain their explicit approval, then pass `approved: true`. The adapter requires this flag but cannot verify who provided it; the MCP client's confirmation prompt is the enforcement point for human approval.

| Tool | Search Inputs |
| --- | --- |
| `developer_search_text` | `query`: text describing the companies to find |
| `developer_search_repository` | `repoId`: ID from `developer_repositories` |
| `company_search_text` | `query`: text describing the developers to find |
| `company_search_repository` | `repoId`: ID from `company_repositories` |
| `company_search_replacement` | `repoId`: ID from `company_repositories`; `contributorId`: maintainer ID from `company_repository_maintainers` for that repository |

- A new company search consumes one search credit from the company allowance. Check `company_billing_summary` and disclose the cost before asking for approval. Also pass a new UUID as `requestId` for each new company search. The adapter sends it as the `Idempotency-Key` header, not as part of the search body.
- The adapter does not retry searches automatically. On a timeout or disconnect, the search may already have been saved and the credit used. If the user approves retrying a company search, reuse the **same UUID and identical search arguments**. Never use a new UUID merely to retry. For developer searches, check `developer_search_history` before asking the user to rerun, since those calls have no idempotency key.
- Use a backend version that supports role checks for dashboard searches and `POST /api/v1/company/search/idempotent`. Company searches do not fall back to the legacy company search endpoint. No new environment variables are needed; restart the MCP client after updating the adapter to refresh its tools.

Run `npm test` for the stdio integration tests against a local mock backend. No real credential or backend is required for tests.
