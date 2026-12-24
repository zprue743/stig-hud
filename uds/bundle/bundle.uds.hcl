# ASTRA with the database it needs, as one UDS bundle (Next mode).
# The same bundle is what a deployer installs and what the tests run against.

uds {
  bundle_api_version = "uds.dev/v1alpha1"
}

metadata {
  name        = "astra"
  description = "ASTRA and a Postgres database, for a cluster running UDS Core"
  version     = "dev"
}

# The public Postgres operator package. It makes the database and the user ASTRA signs in with.
package "postgres-operator" {
  source       = "oci://ghcr.io/uds-packages/postgres-operator:2.0.3-uds.6-upstream"
  values_files = ["values/postgres-operator.yaml"]

  signature_verification {
    keyless {
      certificate_identity    = "https://github.com/uds-packages/postgres-operator/.github/workflows/release.yaml@refs/heads/main"
      certificate_oidc_issuer = "https://token.actions.githubusercontent.com"
    }
  }
}

# This package, from the file `uds run create-dev-package` writes beside this folder.
package "astra" {
  source       = "../zarf-package-astra-${sys.arch}-dev.tar.zst"
  depends_on   = [package.postgres-operator]
  values_files = ["values/astra.yaml"]

  # A local build is not signed. A published package gets its own verification block.
  signature_verification {
    verify = false
  }
}
