# docs.specdriven.app

The user docs in [`docs/site/`](../../docs/site/index.html), served by
Cloudflare as static files: no Worker script and no build step.
`docs/site/_headers` sets the response headers and `docs/site/404.html`
answers unknown addresses.

Look at it in Cloudflare's runtime, with no account:

```sh
bunx wrangler dev -c cloudflare/docs-site/wrangler.jsonc
```

Publish it, signed in to the Cloudflare account that holds the
`specdriven.app` zone:

```sh
bunx wrangler login
bunx wrangler deploy -c cloudflare/docs-site/wrangler.jsonc
```

The first deploy also creates the DNS record and the certificate for
`docs.specdriven.app`. A merge to `main` does not publish by itself.
