const assert = require('node:assert/strict')
const { createRequire } = require('node:module')
const { resolve } = require('node:path')

const workspace = resolve(process.argv[2] || '.')
const projectRequire = createRequire(
  resolve(workspace, process.argv[3] || 'packages/core/package.json'),
)
const schedulerRequire = createRequire(
  projectRequire.resolve('serverless-offline-scheduler'),
)
const nodeScheduleRequire = createRequire(
  schedulerRequire.resolve('node-schedule'),
)
const { parseExpression } = nodeScheduleRequire('cron-parser')
const schedule = parseExpression('0 9 * * *', {
  currentDate: '2026-01-01T00:01:00.000Z',
  tz: 'Asia/Tokyo',
})
assert.equal(schedule.next().toISOString(), '2026-01-02T00:00:00.000Z')
