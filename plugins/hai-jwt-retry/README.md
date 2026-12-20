# hai-jwt-retry

Retries the current OMP turn when HAI Proxy returns a supported transient error.

## Supported errors

- Expired JWT responses, including `401 Jwt is expired`
- OpenAI Responses API errors with code `invalid_encrypted_content`

The plugin retries at `0`, `3`, and `10` seconds. A successful turn resets the retry limit. It retries three times, then gives up on the fourth failed request and reports the recovery action instead of creating a retry loop.

## Configuration

| Setting | Default | Purpose |
| --- | --- | --- |
| `enabled` | `true` | Enables automatic retries. |
| `proxyHost` | `localhost` | Restricts retries to models using this HAI Proxy host. |
| `proxyPort` | `6655` | Restricts retries to models using this HAI Proxy port. |

The endpoint check prevents matching errors from other OpenAI-compatible providers. Repeated encrypted-content failures usually require a fresh session because encrypted reasoning is tied to the upstream account or deployment that produced it.

## Development

```bash
bun test
bun run typecheck
```

## Changes in 0.2.1

- Reload settings on session_switch, cancel pending retry timers on switch and shutdown, and reset the failure counter on non-HAI errors.
