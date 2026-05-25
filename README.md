# Code Insights AI API

Cloudflare Worker backend for Code Insights Ask AI.

The VS Code extension should call this API instead of shipping Gemini/OpenAI keys inside the extension.

## Recommended Domain

Use a generic API hostname and versioned product routes:

```text
https://api.lenex.dev/code-insights/v1/chat
https://api.lenex.dev/code-insights/v1/title
```

This is better than a product-specific hostname because future Lenex tools can live under the same API domain:

```text
/code-insights/v1/...
/aegis/v1/...
/future-product/v1/...
```

If you want stricter isolation later, you can still move this Worker to `code-insights-api.lenex.dev` without changing the internal route design.

## Endpoints

### `GET /health`

Returns a basic health check.

### `POST /code-insights/v1/chat`

Request:

```json
{
  "provider": "gemini",
  "model": "gemini-2.5-flash",
  "responseStyle": "simple",
  "chatScope": "function",
  "entry": {
    "qualifiedName": "np.random.permutation",
    "signature": "np.random.permutation(x)",
    "description": "Randomly permutes a sequence or returns a permuted range."
  },
  "messages": [
    {
      "role": "user",
      "content": "Why use this?"
    }
  ]
}
```

Response:

```json
{
  "answer": "Use it when...",
  "provider": "gemini",
  "model": "gemini-2.5-flash"
}
```

### `POST /code-insights/v1/title`

Request:

```json
{
  "firstMessage": "Why use shuffle?"
}
```

Response:

```json
{
  "title": "Shuffle Use Cases",
  "provider": "gemini",
  "model": "gemini-2.5-flash"
}
```

## Secrets

For local development, copy:

```powershell
Copy-Item .dev.vars.example .dev.vars
```

For production, set Cloudflare Worker secrets:

```powershell
wrangler secret put GEMINI_API_KEYS
wrangler secret put OPENAI_API_KEYS
wrangler secret put CODE_INSIGHTS_API_TOKEN
```

Use comma-separated fallback keys:

```text
first_key,second_key,third_key
```

If one key fails or hits a provider limit, the Worker tries the next key.

## Variables

Set non-secret values in `wrangler.toml` or the Cloudflare dashboard:

```toml
[vars]
DEFAULT_PROVIDER = "gemini"
DEFAULT_GEMINI_MODEL = "gemini-2.5-flash"
DEFAULT_OPENAI_MODEL = "gpt-4.1-mini"
ALLOWED_ORIGINS = "*"
```

For production, replace `ALLOWED_ORIGINS = "*"` with allowed origins when possible.

## Commands

```powershell
npm install
npm run dev
npm run typecheck
npm run deploy
```

## Notes

- Do not commit `.dev.vars`.
- Do not put provider keys in the VS Code extension.
- The optional `CODE_INSIGHTS_API_TOKEN` is useful as a first gate, but it is not a full anti-abuse solution if embedded in a public extension.
- Add Cloudflare WAF/rate limiting before opening this to all Marketplace users.
