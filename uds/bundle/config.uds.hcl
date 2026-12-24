# The configuration the tests deploy with: two teams and a report reader, on the local test cluster.
# The groups are made by `uds run test:keycloak` before the tests sign in.

variables = {
  domain = "uds.dev"
  teams = [
    {
      name = "Payments"
      groups = [
        { group = "/astra-payments", role = "lead" },
        { group = "/astra-leadership", role = "report_reader" },
      ]
    },
    {
      name   = "Ledger"
      groups = [{ group = "/astra-ledger", role = "lead" }]
    },
  ]
}
