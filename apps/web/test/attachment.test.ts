import { expect, test } from 'vitest'
import { attachment } from '../server/utils/attachment'

test('a plain name is given as it is, and any other name also in the encoded form', () => {
  expect(attachment('report.pdf')).toBe('attachment; filename="report.pdf"')
  const v = attachment('Prüfbericht 日本 "v2".pdf')
  expect(v).toBe(`attachment; filename="Pr_fbericht __ _v2_.pdf"; filename*=UTF-8''Pr%C3%BCfbericht%20%E6%97%A5%E6%9C%AC%20%22v2%22.pdf`)
  expect(() => new Headers({ 'content-disposition': attachment('a\r\nset-cookie: x \ud800.txt') })).not.toThrow()
})
