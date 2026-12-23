import { exec } from 'node:child_process'
import { Router } from 'express'
import { config } from '../config/index.js'
import { createReport, getReport, searchReports } from './reportRepository.js'

export const reportsRouter = Router()

reportsRouter.use((req, res, next) => {
  if (!req.session.userId) return res.redirect('/login')
  next()
})

reportsRouter.get('/', async (req, res, next) => {
  try {
    const query = String(req.query.q ?? '')
    const region = String(req.query.region ?? 'north')
    const results = await searchReports(query, region)
    res.render('search', { query, region, results, csrfToken: req.csrfToken() })
  } catch (err) {
    next(err)
  }
})

reportsRouter.post('/', async (req, res, next) => {
  try {
    const id = await createReport(String(req.body.title), String(req.body.region), String(req.body.body), req.session.userId!)
    res.redirect(`/reports/${id}`)
  } catch (err) {
    next(err)
  }
})

reportsRouter.get('/:id', async (req, res, next) => {
  try {
    const report = await getReport(Number(req.params.id))
    if (!report) return res.status(404).render('notfound')
    res.render('report', { report, csrfToken: req.csrfToken() })
  } catch (err) {
    next(err)
  }
})

// Renders a report to PDF with the external tool and streams it back.
reportsRouter.get('/:id/export', (req, res, next) => {
  const fileName = String(req.query.name ?? `report-${req.params.id}`)
  exec(`${config.reportToolPath} --id ${req.params.id} --out /tmp/${fileName}.pdf`, (err) => {
    if (err) return next(err)
    res.download(`/tmp/${fileName}.pdf`)
  })
})
