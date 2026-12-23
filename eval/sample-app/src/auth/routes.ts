import { Router } from 'express'
import { audit } from '../audit/auditLog.js'
import { findByUsername, setPassword } from '../users/userRepository.js'
import { clearFailures, isLocked, recordFailure } from './lockout.js'
import { hashPassword, verifyPassword } from './passwordHash.js'
import { checkPassword } from './passwordPolicy.js'

export const authRouter = Router()

authRouter.get('/login', (req, res) => {
  res.render('login', { csrfToken: req.csrfToken(), error: null })
})

authRouter.post('/login', async (req, res, next) => {
  try {
    const username = String(req.body.username ?? '')
    const password = String(req.body.password ?? '')
    const user = await findByUsername(username)

    if (await isLocked(username)) {
      await audit({ event: 'logon', username, outcome: 'failure', sourceIp: req.ip ?? null, detail: 'account locked' })
      return res.status(423).render('login', { csrfToken: req.csrfToken(), error: 'This account is locked. Contact an administrator.' })
    }

    if (!user || !verifyPassword(password, user.passwordHash)) {
      await recordFailure(username)
      await audit({ event: 'logon', username, outcome: 'failure', sourceIp: req.ip ?? null, detail: 'bad credentials' })
      return res.status(401).render('login', { csrfToken: req.csrfToken(), error: 'Sign-in failed.' })
    }

    await clearFailures(username)
    // New session identifier at sign-in.
    req.session.regenerate(async (err) => {
      if (err) return next(err)
      req.session.userId = user.id
      req.session.username = user.username
      req.session.role = user.role
      await audit({ event: 'logon', username, outcome: 'success', sourceIp: req.ip ?? null })
      res.redirect('/reports')
    })
  } catch (err) {
    next(err)
  }
})

authRouter.post('/logout', (req, res, next) => {
  const username = req.session.username ?? null
  req.session.destroy(async (err) => {
    if (err) return next(err)
    res.clearCookie('fieldops.sid', { path: '/' })
    await audit({ event: 'logoff', username, outcome: 'success', sourceIp: req.ip ?? null })
    res.redirect('/login')
  })
})

authRouter.post('/password', async (req, res, next) => {
  try {
    if (!req.session.userId) return res.redirect('/login')
    const candidate = String(req.body.newPassword ?? '')
    const result = checkPassword(candidate)
    if (!result.ok) return res.status(422).render('password', { csrfToken: req.csrfToken(), problems: result.problems })
    await setPassword(req.session.userId, hashPassword(candidate))
    await audit({ event: 'password_change', username: req.session.username ?? null, outcome: 'success', sourceIp: req.ip ?? null })
    res.redirect('/reports')
  } catch (err) {
    next(err)
  }
})
