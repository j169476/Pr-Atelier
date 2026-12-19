export function fault(code, message, completed) {
  return Object.assign(new Error(message), { code, completed })
}

export function ensure(condition, code, message) {
  if (!condition) throw fault(code, message)
}

export function failure(e) {
  return { status: 'error', code: e.code || 'FAILED', message: e.message, completed: e.completed }
}
