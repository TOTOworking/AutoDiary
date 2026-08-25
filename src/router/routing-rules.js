'use strict';

const HYDRATION = /(喝水|饮水量?|补水|毫升|(?:^|[^A-Za-z])ml(?:$|[^A-Za-z])|hydration|water)/i;
const WEIGHT = /(体重|公斤|千克|kg|斤)/i;
const EXERCISE = /(运动|锻炼|跑步|步行|游泳|健身|exercise|workout|running)/i;

function routeRecord(record) {
  if (record.kind === 'measurement' && HYDRATION.test(record.statement)) {
    return 'hydration_tracker';
  }
  if (record.kind === 'measurement' && WEIGHT.test(record.statement)) {
    return 'health_weight';
  }
  if (record.kind === 'activity' && HYDRATION.test(record.statement)) {
    return 'hydration_tracker';
  }
  if (record.kind === 'activity' && EXERCISE.test(record.statement)) {
    return 'exercise_tracker';
  }
  if (record.kind === 'resource_change') return 'inventory';
  if (record.kind === 'state') return 'current_status';
  if (record.kind === 'event') return 'event_log';
  return null;
}

module.exports = { routeRecord };
