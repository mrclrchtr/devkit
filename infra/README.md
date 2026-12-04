# Infrastructure

Terraform owns the GitHub repository `mrclrchtr/devkit`: its settings, Dependabot
alerts, the `main` ruleset and the rulesets for `v*` and `pkl-v*` tags, the release app's Actions
variable and secret, and the `claimed` issue label. One root in
`env/prod`, one module per provider in `modules/`.

## Layout

- `env/prod/terraform.tf`: HCP Terraform workspace `devkit` (organization
  `mrclrchtr-de`, project `devkit`, Local execution) and the pinned provider version.
  Modules declare only a minimum provider version, so the lock file follows this file.
- `env/prod/config.tf`: repository name, description, homepage, topics, and
  the app ID of the release app.
- `env/prod/variables.tf`: the release app's client ID and private key, which
  the operator supplies.
- `env/prod/main.tf`: connects the `github` module.
- `modules/github/`: the repository (created by Terraform, public, rebase-only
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
repository. Provider 6.13 stores the private key in the Terraform state and in
a saved plan file, so delete plans right after use.

Outside Terraform: npm publishing and its trusted-publisher setup, the HCP
project and workspace, the installation of `mrclrchtr-bot`, and the other
issue labels (GitHub defaults).

## Checks

```sh
bun run terraform:check   # fmt, validate, test; no credentials
bun run terraform:lock    # after a provider version change
```

## Plan and apply

The operator supplies `GITHUB_TOKEN` with repository administration rights for
`mrclrchtr`, for example from the GitHub CLI, and the release app's client ID
and private key from 1Password:

```sh
cd infra/env/prod
terraform init
mkdir -p .plans
export GITHUB_TOKEN=$(gh auth token)
export TF_VAR_release_app_client_id=$(op read "op://Private/mrclrchtr-Bot/Client ID")
export TF_VAR_release_app_private_key=$(op read "op://Private/mrclrchtr-Bot/secret key")
terraform plan -out=.plans/change.tfplan
# Review the plan.
terraform apply .plans/change.tfplan
rm .plans/change.tfplan
```

Keep plans under the ignored `.plans/` and delete them after use. Never use
`terraform destroy` or `-target` shortcuts; `prevent_destroy` protects the
repository.
