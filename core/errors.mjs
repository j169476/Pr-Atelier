export function fault(code, message, completed) {
  return Object.assign(new Error(message), { code, completed })
}

export function ensure(condition, code, message, detail) {
  if (!condition) throw Object.assign(fault(code, message), { detail })
}

export function failure(e) {
  return { status: 'error', code: e.code || 'FAILED', message: e.message, completed: e.completed,
    ...(e.detail && { detail:e.detail }) }
}
