'use strict';

const { MODULE_REGISTRY, createModuleRegistry } = require('./module-registry');
const { validateRouterInput } = require('./router-contract');
const { routeRecord } = require('./routing-rules');

function failure(error_code, reason) {
  return { ok: false, error_code, reason };
}

function renderContent(type, logicalDay, statement) {
  if (type === 'check_tracker') return `- [x] ${statement}`;
  if (type === 'value_tracker' || type === 'event_log') {
    return `${logicalDay}: ${statement}`;
  }
  if (type === 'inventory') return `- ${statement}`;
  if (type === 'status' || type === 'bounded_text') return statement;
  return null;
}

function createModuleRouter(registry = MODULE_REGISTRY) {
  let trustedRegistry;
  try {
    trustedRegistry = registry === MODULE_REGISTRY
      ? registry : createModuleRegistry(registry);
  } catch {
    throw Object.freeze({
      code: 'invalid_module_registry',
      message: 'module router registry is invalid',
    });
  }
  return Object.freeze({
    route(input) {
      const validation = validateRouterInput(input);
      if (!validation.ok) return validation;
      const intentsByModule = new Map();
      for (const record of input.records) {
        const moduleId = routeRecord(record);
        const module = moduleId === null ? null : trustedRegistry[moduleId];
        if (!module) {
          return failure('unrouted_record', 'record has no deterministic module route');
        }
        const content = renderContent(module.type, input.logical_day, record.statement);
        if (content === null) {
          return failure('invalid_module_registry', 'module type cannot produce a Write Intent');
        }
        const existing = intentsByModule.get(module.module_id);
        if (existing) {
          existing.content = `${existing.content}\n${content}`;
        } else {
          intentsByModule.set(module.module_id, {
            document: module.document,
            module_id: module.module_id,
            operation: 'replace_module_content',
            content,
          });
        }
      }
      return { ok: true, intents: [...intentsByModule.values()] };
    },
  });
}

const defaultRouter = createModuleRouter();

function routeDtpToWriteIntents(input) {
  return defaultRouter.route(input);
}

module.exports = {
  createModuleRouter,
  routeDtpToWriteIntents,
};
