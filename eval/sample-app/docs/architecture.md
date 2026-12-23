# Architecture

FieldOps Portal is a single Node.js service behind the organization's TLS-terminating load balancer.

## Interfaces

- Browser users over HTTPS. Pages are rendered on the server with EJS.
- A small JSON API under `/api` used by the same pages.
- PostgreSQL over TLS for application data and the session store.
- Outbound SMTP to the organization's mail relay for report notifications.

The portal exposes no SOAP or other XML web services, does not consume any, and does not accept or
parse XML input. It does not use WS-Security. Sign-in is by username and password held in the
portal's own database; there is no SAML, no federation, and no certificate-based sign-in.

## Sessions

Server-side sessions are stored in PostgreSQL. The browser holds only an opaque session cookie.

## Roles

`user` can file and search reports. `admin` can also manage accounts and unlock locked accounts.
