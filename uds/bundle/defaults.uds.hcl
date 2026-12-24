# Defaults for every variable the values files use. A deployer overrides them in a config file
# (see config.example.uds.hcl) or with --set.

variables = {
  domain          = "uds.dev"
  required_groups = []
  admin_groups    = ["/UDS Core/Admin"]
  teams           = []
  all_teams       = []
  code_hosts      = []
  bedrock = {
    region   = ""
    fips     = false
    endpoint = ""
    role_arn = ""
  }
}
