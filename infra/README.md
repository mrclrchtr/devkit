# Infrastructure

Terraform owns the GitHub repository `mrclrchtr/devkit`: its settings, Dependabot
alerts, the `main` ruleset, and the `claimed` issue label. One root in
`env/prod`, one module per provider in `modules/`.

## Layout

- `env/prod/terraform.tf`: HCP Terraform workspace `devkit` (organization
  `mrclrchtr-de`, project `devkit`, Local execution) and the pinned provider version.
  Modules declare only a minimum provider version, so the lock file follows this file.
- `env/prod/config.tf`: repository name, description, homepage, and topics.
- `env/prod/main.tf`: connects the `github` module.
- `modules/github/`: the repository (created by Terraform, public, rebase-only
  merges, secret scanning with push protection, archived instead of deleted),
  Dependabot alerts, the `main` ruleset, and the `claimed` issue label.
- `env/prod/tests/`: native `.tftest.hcl` tests with a mocked provider; no
  credentials or state.

The `main` ruleset blocks deletion and force pushes, requires linear
history, and requires the CI check `verify` (`.github/workflows/ci.yml`) on
pull requests. The Admin role bypasses it, because the maintainer pushes `main`
directly after `devkit land`.

Outside Terraform: npm publishing and its trusted-publisher setup, the HCP
project and workspace, and the other issue labels (GitHub defaults).

## Checks

```sh
bun run terraform:check   # fmt, validate, test; no credentials
bun run terraform:lock    # after a provider version change
```

## Plan and apply

The operator supplies `GITHUB_TOKEN` with repository administration rights for
`mrclrchtr`, for example from the GitHub CLI:

```sh
cd infra/env/prod
terraform init
mkdir -p .plans
GITHUB_TOKEN=$(gh auth token) terraform plan -out=.plans/change.tfplan
# Review the plan.
GITHUB_TOKEN=$(gh auth token) terraform apply .plans/change.tfplan
rm .plans/change.tfplan
```

Keep plans under the ignored `.plans/` and delete them after use. Never use
`terraform destroy` or `-target` shortcuts; `prevent_destroy` protects the
repository.
