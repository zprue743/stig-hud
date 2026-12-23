function required(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`Missing environment variable ${name}`)
  return value
}

export const config = {
  port: Number(process.env.PORT ?? 8080),
  databaseUrl: required('DATABASE_URL'),
  sessionSecret: required('SESSION_SECRET'),
  // Idle time after which a session ends, in minutes.
  sessionIdleMinutes: 15,
  reportToolPath: process.env.REPORT_TOOL_PATH ?? '/opt/fieldops/bin/render-report',
}
