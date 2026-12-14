/**
 * 版本调查的默认通道：当前版本本身是预发布时，默认就把预发布算进候选。
 * 显式传 includePrerelease 时以显式值为准（两个方向都要能覆盖默认）。
 */
import { describe, expect, test, vi } from 'vitest'
import type { RegistryInfo } from '../src/server/host'
import { surveyOf } from '../src/server/survey'

const RC_CURRENT = '0.2.2-rc.5'
const ALPHA_NEWER = '0.2.3-alpha.2'
const STABLE_OLD = '0.2.1'

function info(): RegistryInfo {
  return {
    versions: [STABLE_OLD, RC_CURRENT, ALPHA_NEWER],
    channels: { latest: STABLE_OLD, next: RC_CURRENT, alpha: ALPHA_NEWER },
    publishedAt: {},
  }
}

function deps() {
  return {
    readTargetManifest: vi.fn(async () => ({})),
    nodeVersion: () => '26.15.0',
  }
}

describe('surveyOf 默认通道', () => {
  test('当前是 rc：不传 includePrerelease 也看得到更新的 alpha', async () => {
    const survey = await surveyOf(RC_CURRENT, info(), undefined, deps())
    expect(survey.includePrerelease).toBe(true)
    expect(survey.target).toBe(ALPHA_NEWER)
  })

  test('当前是 alpha：默认同样跟随预发布通道', async () => {
    const survey = await surveyOf(ALPHA_NEWER, info(), undefined, deps())
    expect(survey.includePrerelease).toBe(true)
    // 没有比它更新的 → 留在当前
    expect(survey.target).toBe(ALPHA_NEWER)
  })

  test('当前是稳定版：默认仍只看稳定通道', async () => {
    const survey = await surveyOf(STABLE_OLD, info(), undefined, deps())
    expect(survey.includePrerelease).toBe(false)
    // 比它新的全是预发布 → 目标留在当前
    expect(survey.target).toBe(STABLE_OLD)
  })

  test('显式 false 能压过「当前是预发布」的默认', async () => {
    const survey = await surveyOf(RC_CURRENT, info(), false, deps())
    expect(survey.includePrerelease).toBe(false)
    expect(survey.target).toBe(RC_CURRENT)
  })

  test('显式 true 能让稳定版当前也看到预发布', async () => {
    const survey = await surveyOf(STABLE_OLD, info(), true, deps())
    expect(survey.includePrerelease).toBe(true)
    expect(survey.target).toBe(ALPHA_NEWER)
  })

  test('读不懂的当前版本按稳定通道处理，不抛', async () => {
    const survey = await surveyOf('not-a-version', info(), undefined, deps())
    expect(survey.includePrerelease).toBe(false)
  })
})
