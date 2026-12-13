# Infrastructure

OpenTofu owns the GitHub repository `mrclrchtr/devkit`: its settings, Dependabot
alerts, the `main` ruleset and the rulesets for `v*` and `pkl-v*` tags, the release app's Actions
variable and secret, and the `claimed` issue label. One root in
`env/prod`, one module per provider in `modules/`.

## Layout

- `env/prod/terraform.tf`: Cloudflare R2 backend, encryption and pinned GitHub provider.
  Modules declare only a minimum provider version.
- `env/prod/imports.tf`: the eight existing GitHub resources adopted from
  HCP Terraform by import. The old workspace (`mrclrchtr-de/devkit`) is
  historical only. Never apply or destroy from it.
- `env/prod/config.tf`: repository name, description, homepage, topics, and
  the app ID of the release app.
- `env/prod/variables.tf`: the release app's client ID and private key, which
  the operator supplies.
- `env/prod/main.tf`: connects the `github` module.
- `modules/github/`: the repository (created by Terraform and imported into OpenTofu, public, rebase-only
  merges, secret scanning with push protection, archived instead of deleted),
  Dependabot alerts, the rulesets, the release app's Actions variable and
  secret, and the `claimed` issue label.
- `env/prod/tests/`: native `.tftest.hcl` tests with a mocked provider; no
  credentials or state.

The `main` ruleset blocks deletion and force pushes, requires linear
history, and requires the CI check `verify` (`.github/workflows/ci.yml`) on
pull requests. The Admin role bypasses it, because the maintainer pushes `main`
directly after `devkit land`.

Two rulesets protect the release tags, `v*` of the npm Release Unit and
`pkl-v*` of the pkl Release Unit. `release tag creation` blocks creating them;
only the GitHub App `mrclrchtr-bot` bypasses it, because the `release` job
of `.github/workflows/ci.yml` creates the tag with a token of this app
(`MRCLRCHTR_BOT_CLIENT_ID`, `MRCLRCHTR_BOT_PRIVATE_KEY`). The built-in GitHub Actions app cannot bypass a
ruleset in a repository owned by a user. `release tags immutable` blocks moving
and deleting them, with no bypass. The app must be installed on the
repository. Provider 6.13 stores the private key in the OpenTofu state and in
a saved plan file, so delete plans right after use.

Outside OpenTofu: npm publishing and its trusted-publisher setup, the R2
bucket and credentials, 1Password items, the installation of `mrclrchtr-bot`, and the other
issue labels (GitHub defaults).

## Checks

```sh
bun run terraform:check   # fmt, validate, test; no credentials
bun run terraform:lock    # after a provider version change
```

## Plan and apply

OpenTofu uses S3 locking for `devkit/prod.tfstate` in the Cloudflare R2
bucket `mrclrchtr-tofu-state`. The S3 credentials are shared with SuPi and
can read, write and delete objects throughout the bucket. Devkit uses its
own passphrase for mandatory AES-GCM encryption of state and saved plans.
Losing the passphrase makes the state unreadable. Never print plan JSON
or enable shell tracing.

From the repository root, start a temporary Bash shell with 1Password CLI
and GitHub CLI signed in. The GitHub token needs repository administration,
label, Actions variable, secret and vulnerability alert access. Keep live
backend data separate from credential-free checks.

```bash
set -euo pipefail
export AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY TF_VAR_state_passphrase GITHUB_TOKEN TF_VAR_release_app_client_id TF_VAR_release_app_private_key
AWS_ACCESS_KEY_ID="$(op read 'op://Private/SuPi OpenTofu S3/username')"
AWS_SECRET_ACCESS_KEY="$(op read 'op://Private/SuPi OpenTofu S3/password')"
TF_VAR_state_passphrase="$(op read 'op://Private/Devkit OpenTofu passphrase/password')"
GITHUB_TOKEN="$(gh auth token)"
TF_VAR_release_app_client_id="$(op read 'op://Private/mrclrchtr-Bot/Client ID')"
TF_VAR_release_app_private_key="$(op read 'op://Private/mrclrchtr-Bot/secret key')"
export TF_DATA_DIR="$PWD/infra/env/prod/.terraform/live"
mkdir -p infra/env/prod/.plans
mise exec -- tofu -chdir=infra/env/prod init -lockfile=readonly
mise exec -- tofu -chdir=infra/env/prod plan -out=.plans/change.tfplan
```

Review the plan. Stop on unexpected changes and delete rejected plans.
After approval, in the same shell:

```bash
mise exec -- tofu -chdir=infra/env/prod apply .plans/change.tfplan
rm infra/env/prod/.plans/change.tfplan
mise exec -- tofu -chdir=infra/env/prod plan
```

Expect no changes. Exit the temporary shell. Never use `tofu destroy` or
`-target` shortcuts; `prevent_destroy` protects the repository.
