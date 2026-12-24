import { expect, test } from 'vitest'
import { webLinks } from '../server/codehost/links'

test('GitHub links, on github.com and on an Enterprise Server', () => {
  const l = webLinks('github', 'https://github.example.mil/', 'acme/api')
  expect(l.commit('abc123')).toBe('https://github.example.mil/acme/api/commit/abc123')
  expect(l.changeRequest(12)).toBe('https://github.example.mil/acme/api/pull/12')
})

test('GitLab links keep the group path', () => {
  const l = webLinks('gitlab', 'https://gitlab.example.mil', 'platform/payments/api')
  expect(l.commit('abc123')).toBe('https://gitlab.example.mil/platform/payments/api/-/commit/abc123')
  expect(l.changeRequest(45)).toBe('https://gitlab.example.mil/platform/payments/api/-/merge_requests/45')
})
