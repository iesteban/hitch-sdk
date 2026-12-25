---
name: hitch-ci
description: Deploy a Hitch app from CI with a CI token - writes the GitHub Actions workflow that runs `npx --no-install hitch deploy` with HITCH_TOKEN from a repository secret. Use when the user wants to deploy to Hitch automatically on push, from GitHub Actions or another CI.
metadata:
  hitch-sdk-version: "0.1.0-alpha.3"
---

# Deploy a Hitch app from CI

> **Prerelease.** Hosting, and the dashboard where CI tokens are created, opens with production. Until then the developer can't create a token or deploy: say so plainly, and run and test the app locally with `hitch dev` instead.

A CI token lets a pipeline run `hitch deploy` without a person signing in.

## Get a token

1. Deploy the app once from a terminal (`hitch login`, then `hitch deploy`): a token can only be created for an app that already exists.
2. In the Hitch dashboard, open the **Account** page and create a CI token with a name and the one app it may deploy. It is one app per token: the token also rolls that app back and sets its secrets, and nothing else.
3. Copy it when it is shown: it is shown once. Tokens expire a year after creation; the Account page warns 30 days before.
4. In the GitHub repository, add it as the repository secret `HITCH_TOKEN` (Settings, Secrets and variables, Actions). Never write the token in a file, a workflow or a log.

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

## Gotchas

- **The app has to exist before its token.** A CI token is created for an app that is already deployed, and it never claims a new name. Deploy the first time from a terminal, then create the token.
- **"That app belongs to another account, so you can't change it."** In CI this usually doesn't mean the name is taken: the token reaches only its own app, and only deploys, rollbacks and secret commands. Check that `name` in `hitch.json` is the token's app and that the command is one of those.
- **"The Hitch API refused HITCH_TOKEN."** The token expired (a year after it was created) or was revoked. Create a new one and replace the repository secret.
- **A deleted app's tokens stay refused,** with the "another account" message, even after a new deploy reuses its name. Create a new token for the new app.
- **Never deploy from pull requests.** There are no preview deployments, so a pull request's deploy would replace the live app, and GitHub doesn't pass secrets to workflows from forks. Deploy on `push` to the main branch.
- **`npx` without `--no-install`** may download a package that isn't the one in your lockfile and hand it your token.
- **`HITCH_API_URL` set in the workflow** sends the token to another server: leave it out.
