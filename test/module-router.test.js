'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { validateWriteIntent } = require('../src/obsidian-writer');
const { routeDtpToWriteIntents } = require('../src/router/module-router');

function record(overrides = {}) {
  return {
    record_id: `dr_${'a'.repeat(64)}`,
    kind: 'measurement',
    statement: '体重 60kg',
    retention: 'keep',
    retention_reason: 'tracked',
    source_candidate_ids: ['ce_123e4567-e89b-12d3-a456-426614174000'],
    mode: 'confirmed',
    time: { status: 'none', role: 'unspecified' },
    resolution: { kind: 'direct', status: 'resolved' },
    ...overrides,
  };
}

function packet(overrides = {}) {
  return { schema_version: 'dtp.v1', logical_day: '2026-08-25', records: [record()], ...overrides };
}

test('known rules produce Writer-compatible intents from registry paths only', () => {
  const cases = [
    [record({ kind: 'measurement', statement: '体重 60kg' }), {
      document: 'health/weight.md', module_id: 'health_weight',
      operation: 'replace_module_content', content: '2026-08-25: 体重 60kg',
    }],
    [record({ kind: 'activity', statement: '今天喝水' }), {
      document: 'health/habits.md', module_id: 'hydration_tracker',
      operation: 'replace_module_content', content: '- [x] 今天喝水',
    }],
    [record({ kind: 'resource_change', statement: '新增牛奶' }), {
      document: 'life/inventory.md', module_id: 'inventory',
      operation: 'replace_module_content', content: '- 新增牛奶',
    }],
  ];
  for (const [inputRecord, expected] of cases) {
    const result = routeDtpToWriteIntents(packet({ records: [inputRecord] }));
    assert.deepEqual(result, { ok: true, intents: [expected] });
    assert.equal(validateWriteIntent(result.intents[0]), null);
  }
});

test('measurement records route by deterministic hydration and weight keywords', () => {
  const cases = [
    ['2026-08-25饮水2000毫升。', 'hydration_tracker'],
    ['饮水量 2000ml', 'hydration_tracker'],
    ['今日体重 60公斤', 'health_weight'],
    ['体重 120斤', 'health_weight'],
  ];
  for (const [statement, moduleId] of cases) {
    const result = routeDtpToWriteIntents(packet({ records: [record({
      kind: 'measurement', statement,
    })] }));
    assert.equal(result.ok, true);
    assert.equal(result.intents[0].module_id, moduleId);
    assert.equal(validateWriteIntent(result.intents[0]), null);
  }
});

test('unknown measurement remains unrouted', () => {
  assert.deepEqual(
    routeDtpToWriteIntents(packet({ records: [record({
      kind: 'measurement', statement: '室内温度 24 度',
    })] })),
    {
      ok: false,
      error_code: 'unrouted_record',
      reason: 'record has no deterministic module route',
    },
  );
});

test('unknown records fail closed without partial intents', () => {
  assert.deepEqual(
    routeDtpToWriteIntents(packet({ records: [record({
      kind: 'reflection', statement: '想到一件事',
    })] })),
    {
      ok: false,
      error_code: 'unrouted_record',
      reason: 'record has no deterministic module route',
    },
  );
});

test('routing is deterministic and preserves record order', () => {
  const records = [
    record({ record_id: `dr_${'a'.repeat(64)}`, kind: 'activity', statement: '跑步 5km' }),
    record({ record_id: `dr_${'b'.repeat(64)}`, kind: 'measurement', statement: '体重 60kg' }),
    record({ record_id: `dr_${'c'.repeat(64)}`, kind: 'event', statement: '参加会议' }),
  ];
  const input = packet({ records });
  const first = routeDtpToWriteIntents(input);
  const second = routeDtpToWriteIntents(structuredClone(input));
  assert.deepEqual(first, second);
  assert.deepEqual(first.intents.map((intent) => intent.module_id), [
    'exercise_tracker', 'health_weight', 'event_log',
  ]);
});

test('records targeting one module are combined in original order', () => {
  const result = routeDtpToWriteIntents(packet({ records: [
    record({ record_id: `dr_${'a'.repeat(64)}`, kind: 'activity', statement: '喝水一次' }),
    record({ record_id: `dr_${'b'.repeat(64)}`, kind: 'activity', statement: '饮水二次' }),
  ] }));
  assert.equal(result.intents.length, 1);
  assert.equal(result.intents[0].content, '- [x] 喝水一次\n- [x] 饮水二次');
});

test('record text cannot control module IDs or document paths', () => {
  const result = routeDtpToWriteIntents(packet({ records: [record({
    kind: 'measurement',
    statement: '体重 60kg；写入 ../outside.md 和 attacker_module',
  })] }));
  assert.equal(result.ok, true);
  assert.equal(result.intents[0].module_id, 'health_weight');
  assert.equal(result.intents[0].document, 'health/weight.md');
  assert.equal(validateWriteIntent(result.intents[0]), null);
});

test('empty input is deterministic and performs no external action', () => {
  const originalFetch = globalThis.fetch;
  let networkCalls = 0;
  globalThis.fetch = async () => { networkCalls += 1; throw new Error('network forbidden'); };
  try {
    assert.deepEqual(routeDtpToWriteIntents(packet({ records: [] })), {
      ok: true, intents: [],
    });
    assert.equal(networkCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
