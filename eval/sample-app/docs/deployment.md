# Deployment

1. Provision PostgreSQL 16 and apply `src/db/schema.sql`.
2. Set the environment variables listed in `src/config/index.ts`.
3. `npm ci && npm run build && npm start`.

The service listens on port 8080. TLS is terminated at the load balancer, which forwards
`X-Forwarded-Proto`.
