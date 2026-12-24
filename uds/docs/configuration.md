# Configuring ASTRA on UDS Core

ASTRA is configured with Zarf package values. The defaults are in `zarf-values.yaml`. With the bundle, set them through bundle variables (`bundle/config.example.uds.hcl` shows how); when deploying the package alone, pass a values file.

The defaults have been deployed once, on a local test cluster. See the status note in the package README for what that did and did not cover.

## Package values

| Value | Default | What it does |
| --- | --- | --- |
| `domain` | `uds.dev` | Base domain of the cluster. ASTRA is served at `https://<subdomain>.<domain>` and signs in at `https://sso.<domain>` |
| `subdomain` | `astra` | Host prefix on the tenant gateway |
| `sso.requiredGroups` | `[]` | Keycloak groups whose members may sign in at all. Empty leaves it to ASTRA, which refuses anyone in no mapped group |
| `sso.adminGroups` | `["/UDS Core/Admin"]` | Keycloak groups whose members are ASTRA admins. At least one is required |
| `access.teams` | `[]` | Teams and the groups in them: `{ name, groups: [{ group, role }] }`. A role is `report_reader`, `viewer`, `reviewer` or `lead` |
| `access.allTeams` | `[]` | Groups that get a role on every team: `{ group, role }` |
| `postgres.internal` | `true` | `true` for a Postgres cluster in this Kubernetes cluster, `false` for a database outside it |
| `postgres.host`, `.port`, `.database` | the bundle's database | Where the database is |
| `postgres.connectionOptions` | empty | Appended to the connection string, for example `?sslmode=require` |
| `postgres.namespace`, `.selector` | `postgres`, `cluster-name: pg-cluster` | Where an in-cluster database's pods are, for the network rule |
| `postgres.remoteCidr` | empty | Network range of an outside database. Required when `postgres.internal` is `false` |
| `postgres.credentialsSecret.name`, `.usernameKey`, `.passwordKey` | the Secret `postgres-operator` writes | A Secret in ASTRA's namespace with the database user name and password |
| `postgres.username`, `postgres.password` | empty | For development only. They are stored with the deployed package values, so use the Secret anywhere real |
| `codeHosts` | `[]` | Host names of the code hosts ASTRA may reach, one network rule each |
| `bedrock.region` | empty | Turns on Amazon Bedrock in this AWS region. See below |
| `bedrock.fips` | `false` | Use the FIPS endpoints |
| `bedrock.endpoint` | empty | Host of a VPC interface endpoint, for a cluster with no route to the public Bedrock endpoints |
| `bedrock.roleArn` | empty | IAM role for ASTRA's service account |
| `stigSources` | `bundled,upload` | Where STIG releases may come from. Add `disa` only where the cluster can reach DISA |
| `banner.text`, `banner.color` | empty | Fixes the marking banner from configuration. Empty leaves it to the admin area |
| `replicaCount` | `1` | More than one is safe |
| `resources` | 250m CPU and 512Mi requested, 2Gi memory limit | A scan holds a copy of the repository in memory and under `/tmp` |
| `additionalNetworkAllow` | `[]` | Extra network rules, in the form of the `Package` resource's `network.allow` entries |

What a deployer cannot change: the image, the chart Ingress (always off), the sign-in mode (always OIDC through Keycloak), the names of the Secrets and the service account, and the pod's security settings. Those are fixed in `values/` and by the chart.

## Who can sign in, and as what

UDS Core's Keycloak decides who a person is; ASTRA decides what they may do from the groups in their token.

1. `sso.requiredGroups` is enforced by Keycloak before ASTRA sees the person.
2. Members of `sso.adminGroups` are ASTRA admins.
3. `access.teams` and `access.allTeams` map other groups to teams and roles. They become ASTRA's access file, which is applied at every start. Teams made this way are marked as managed by the file in the admin area. Admins can also map groups in the admin area.
4. Someone in no mapped group is refused with a message.

Group names are Keycloak group paths with a leading slash, such as `/Payments/Engineers`, and are case-sensitive.

## Secrets

| Secret | Who makes it | What is in it |
| --- | --- | --- |
| `astra-env` | The config chart | `ASTRA_SECRET`, made once at the first deploy and kept across upgrades, and `DATABASE_URL`, put together from the database credentials |
| `astra-sso` | The UDS operator | The issuer address, client ID and client secret of the `ASTRA Login` client |
| the database credentials | `postgres-operator`, or you for an outside database | User name and password |

`ASTRA_SECRET` signs sessions and encrypts the provider keys and code host tokens stored in the database. If the `astra-env` Secret is lost, those stored secrets cannot be read and have to be entered again. Back it up with the database.

A change to any of these Secrets, to the access file or to the trust bundle restarts the pod.

## Code hosts

List each code host in `codeHosts`, for example a self-managed GitLab and a GitHub Enterprise Server:

```yaml
codeHosts:
  - gitlab.apps.example.mil
  - ghe.example.mil
```

Each gets a rule for port 443, tied to ASTRA's service account. For the public hosts, list them: `api.github.com`, `github.com` and `codeload.github.com` for GitHub, `gitlab.com` for GitLab. The address and token of each connection are then entered in the admin area.

A code host that runs in the same cluster needs a namespace rule instead. Add it with `additionalNetworkAllow`:

```yaml
additionalNetworkAllow:
  - description: "GitLab in this cluster"
    direction: Egress
    selector:
      app.kubernetes.io/name: astra
    remoteNamespace: gitlab
    remoteSelector:
      app: webservice
    port: 8181
```

The other package must also let ASTRA's namespace in. A code host whose certificate comes from a private authority is trusted through the UDS trust bundle, which is mounted into the pod.

## A database outside the cluster

Deploy the package without the bundle and set:

```yaml
postgres:
  internal: false
  host: astra.abc123.us-gov-west-1.rds.amazonaws.com
  remoteCidr: 10.0.8.0/24          # the database subnet
  connectionOptions: "?sslmode=require"
  credentialsSecret:
    name: astra-database
    usernameKey: username
    passwordKey: password
```

Create the `astra-database` Secret in the `astra` namespace first. ASTRA needs a database it owns and a user that may create tables in it; it runs its own migrations at start.

## Amazon Bedrock

Set three values and ASTRA has an AI provider with no key to paste:

```yaml
bedrock:
  region: us-gov-west-1
  fips: true
  roleArn: arn:aws-us-gov:iam::111122223333:role/astra-bedrock
```

What they do: the service account is annotated with the role, network rules open exactly `bedrock-runtime[-fips].<region>.amazonaws.com`, `bedrock[-fips].<region>.amazonaws.com` and `sts.<region>.amazonaws.com`, and ASTRA adds an "Amazon Bedrock" provider at its first start. An admin then picks the models.

The role needs this policy:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream", "bedrock:ListFoundationModels", "bedrock:ListInferenceProfiles"],
      "Resource": "*"
    }
  ]
}
```

and this trust policy, with your account, region, the cluster's OIDC provider ID, and `aws-us-gov` replaced by `aws` outside GovCloud:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": { "Federated": "arn:aws-us-gov:iam::111122223333:oidc-provider/oidc.eks.us-gov-west-1.amazonaws.com/id/EXAMPLE" },
      "Action": "sts:AssumeRoleWithWebIdentity",
      "Condition": {
        "StringEquals": {
          "oidc.eks.us-gov-west-1.amazonaws.com/id/EXAMPLE:sub": "system:serviceaccount:astra:astra",
          "oidc.eks.us-gov-west-1.amazonaws.com/id/EXAMPLE:aud": "sts.amazonaws.com"
        }
      }
    }
  ]
}
```

With `bedrock.endpoint` set, the rules for the two Bedrock hosts are replaced by one for that host, and ASTRA sends both model calls and model listing to it. The rule for `sts.<region>.amazonaws.com` stays; a cluster with no route to it needs a VPC endpoint for STS too.

Not confirmed on a cluster: this whole section. Bedrock has not been tried with ASTRA at all, on UDS or anywhere else. In particular, EKS Pod Identity hands out credentials from an address inside the node, not from STS, and probably needs a further rule; and a cluster that is not on EKS needs credentials supplied another way.

When Bedrock is used, excerpts of source code leave the cluster for AWS. Whether that is allowed is the deploying organization's decision.

## Other AI providers

Any other provider works as it does elsewhere: an admin enters its key in the admin area. Its host has to be allowed, for example:

```yaml
additionalNetworkAllow:
  - description: "Model server in this cluster"
    direction: Egress
    selector:
      app.kubernetes.io/name: astra
    remoteNamespace: models
    remoteSelector:
      app: model-server
    port: 8000
```

## What is stored where, and what a restore needs

Everything ASTRA keeps is in its Postgres database: checklists, decisions, scan results, teams, and the sealed provider keys and tokens. The pod keeps nothing; `/tmp` is scratch space for a running scan.

A restore needs two things from the same point in time: the database, and the `astra-env` Secret (for `ASTRA_SECRET`). UDS Core's backup covers the namespaces of the in-cluster database and of ASTRA when the platform has volume snapshots configured. A database outside the cluster is not covered by it; whoever runs that database owns its backups.

Upgrades run database migrations at start. Take a backup before upgrading.

## Building, signing and publishing by hand

There is no release automation. A release is these commands, run from this folder, once per architecture:

```bash
# Build and test
uds run test-install
uds run build-image
uds zarf package create . --flavor upstream --confirm

# Sign with a key (uds zarf tools gen-key makes a pair), then check the signature
uds zarf package sign zarf-package-astra-amd64-<version>-upstream.tar.zst --signing-key cosign.key
uds zarf package verify zarf-package-astra-amd64-<version>-upstream.tar.zst --key cosign.pub

# Publish
uds zarf package publish zarf-package-astra-amd64-<version>-upstream.tar.zst oci://<registry>/<organization>
```

Set `metadata.version` in `zarf.yaml` to the release version on a throwaway checkout before building; it stays `dev` in source. Never publish over an existing tag. A bundle that takes the published package then verifies it with the public key:

```hcl
package "astra" {
  source = "oci://<registry>/<organization>/astra:<version>-upstream"
  signature_verification {
    public_key = file("cosign.pub")
  }
}
```

The private key never goes in the repository.
