# Configuration files for the Compose deployment

This directory is mounted read-only at `/config` in the `app` container.

To define teams and group mappings as a file, put `astra.access.yaml` here and set
`ASTRA_ACCESS_FILE=/config/astra.access.yaml` in `.env`. The format is in `docs/configuration.md`.
Files here other than this one are ignored by git.
