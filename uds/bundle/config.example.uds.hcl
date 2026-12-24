# Copy this file, change it, and pass it with --config. Everything here is optional except the domain.

variables = {
  # The base domain of your cluster. ASTRA is served at https://astra.<domain>.
  domain = "apps.example.mil"

  # Keycloak groups whose members may sign in at all. Leave empty to let ASTRA decide by team membership alone.
  required_groups = ["/ASTRA/Users"]

  # Keycloak groups whose members are ASTRA admins.
  admin_groups = ["/ASTRA/Admins"]

  # One entry per team. A role is report_reader, viewer, reviewer or lead.
  teams = [
    {
      name = "Payments"
      groups = [
        { group = "/Payments/Engineers", role = "reviewer" },
        { group = "/Payments/Leads", role = "lead" },
        { group = "/Payments/Management", role = "report_reader" },
      ]
    },
  ]

  # Groups that get a role on every team.
  all_teams = [
    # { group = "/Security Office", role = "viewer" },
  ]

  # Host names of the code hosts ASTRA may reach.
  code_hosts = ["gitlab.apps.example.mil"]

  # Amazon Bedrock with no stored key. Set the region to turn it on.
  # bedrock = {
  #   region   = "us-gov-west-1"
  #   fips     = true
  #   endpoint = ""
  #   role_arn = "arn:aws-us-gov:iam::111122223333:role/astra-bedrock"
  # }
}
