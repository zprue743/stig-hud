import type { NextFunction, Request, Response } from 'express'

// Last handler in the chain.
export function errorHandler(err: Error & { query?: string }, req: Request, res: Response, _next: NextFunction) {
  console.error(err)
  res.status(500).json({
    error: err.message,
    stack: err.stack,
    query: err.query,
    path: req.originalUrl,
  })
}
