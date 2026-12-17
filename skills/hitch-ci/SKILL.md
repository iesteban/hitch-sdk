---
name: hitch-ci
description: Deploy a Hitch app from CI with a CI token - writes the GitHub Actions workflow that runs `npx --no-install hitch deploy` with HITCH_TOKEN from a repository secret. Use when the user wants to deploy to Hitch automatically on push, from GitHub Actions or another CI.
metadata:
  hitch-sdk-version: "0.1.0-alpha.0"
---

# Deploy a Hitch app from CI

A CI token lets a pipeline run `hitch deploy` without a person signing in.

## Get a token

1. In the Hitch dashboard, open the **Account** page and create a CI token with a name and the one app it may deploy. It is one app per token: the token also rolls that app back and sets its secrets, and nothing else.
2. Copy it when it is shown: it is shown once. Tokens expire a year after creation; the Account page warns 30 days before.
3. In the GitHub repository, add it as the repository secret `HITCH_TOKEN` (Settings, Secrets and variables, Actions). Never write the token in a file, a workflow or a log.

## Write the workflow

Create `.github/workflows/deploy.yml`:

```yaml
name: Deploy to Hitch
on:
  push:
    branches: [main]
permissions:
  contents: read
jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 24
      - run: npm ci
      - run: npx --no-install hitch deploy
        env:
          HITCH_TOKEN: ${{ secrets.HITCH_TOKEN }}
```

- Run any extra build step before `npx --no-install hitch deploy`; `hitch deploy` builds the app itself.
- `--no-install` runs the `hitch` that `npm ci` installed from your lockfile and never fetches another one; keep `@hitchapps/sdk` in your dependencies.
- Leave `HITCH_API_URL` unset.
- If a deploy goes wrong, `npx --no-install hitch rollback` (with the same token) goes back to the previous deployment.
