import path from 'node:path'
import connectPg from 'connect-pg-simple'
import csurf from 'csurf'
import express from 'express'
import session from 'express-session'
import { authRouter } from './auth/routes.js'
import { config } from './config/index.js'
import { pool } from './db/pool.js'
import { errorHandler } from './middleware/errorHandler.js'
import { reportsRouter } from './reports/routes.js'

declare module 'express-session' {
  interface SessionData {
    userId: number
    username: string
    role: string
  }
}

const PgStore = connectPg(session)
const app = express()

app.set('trust proxy', 1)
app.set('view engine', 'ejs')
app.set('views', path.join(import.meta.dirname, 'views'))
app.use(express.urlencoded({ extended: false }))
app.use(express.json())

app.use(
  session({
    name: 'fieldops.sid',
    store: new PgStore({ pool, tableName: 'session' }),
    secret: config.sessionSecret,
    resave: false,
    saveUninitialized: false,
    // Each request resets the idle clock.
    rolling: true,
    cookie: {
      secure: true,
      httpOnly: false,
      sameSite: 'lax',
      path: '/',
      maxAge: config.sessionIdleMinutes * 60 * 1000,
    },
  }),
)

app.use(csurf())

app.use('/', authRouter)
app.use('/reports', reportsRouter)
app.get('/', (_req, res) => res.redirect('/reports'))

app.use(errorHandler)

app.listen(config.port, () => {
  console.log(`FieldOps Portal listening on ${config.port}`)
})
